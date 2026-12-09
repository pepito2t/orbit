//! `orbit-server`: configuration from the environment only (secrets never in the image).

use std::time::Duration;

use anyhow::Context;
use orbit_server::{migrate, router, AppState, Config};
use sqlx::postgres::PgPoolOptions;

fn env(name: &str) -> anyhow::Result<String> {
    std::env::var(name).with_context(|| format!("{name} is not set"))
}

/// `ORBIT_ALLOWED_GITHUB_IDS`: comma-separated numeric GitHub user ids, or `*` for any GitHub
/// account (`None`). Required: an unset variable must never open sign-up by accident.
fn allowed_github_ids(value: Option<&str>) -> anyhow::Result<Option<Vec<i64>>> {
    let value =
        value.context("ORBIT_ALLOWED_GITHUB_IDS is not set (GitHub user ids, or * for anyone)")?;
    if value.trim() == "*" {
        return Ok(None);
    }
    let ids = value
        .split(',')
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| {
            id.parse::<i64>()
                .with_context(|| format!("ORBIT_ALLOWED_GITHUB_IDS: {id} is not a GitHub user id"))
        })
        .collect::<anyhow::Result<Vec<i64>>>()?;
    anyhow::ensure!(!ids.is_empty(), "ORBIT_ALLOWED_GITHUB_IDS is empty");
    Ok(Some(ids))
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let jwt_secret = env("JWT_SECRET")?;
    anyhow::ensure!(
        jwt_secret.len() >= 32,
        "JWT_SECRET must be at least 32 characters"
    );
    let allowed_github_ids =
        allowed_github_ids(std::env::var("ORBIT_ALLOWED_GITHUB_IDS").ok().as_deref())?;
    if allowed_github_ids.is_none() {
        tracing::warn!("ORBIT_ALLOWED_GITHUB_IDS is *: any GitHub account can sign up");
    }
    let config = Config {
        jwt_secret: jwt_secret.into_bytes(),
        github_client_id: env("GITHUB_CLIENT_ID")?,
        github_client_secret: env("GITHUB_CLIENT_SECRET")?,
        github_api: std::env::var("GITHUB_API").unwrap_or_else(|_| "https://api.github.com".into()),
        access_ttl: Duration::from_secs(10 * 60),
        refresh_ttl: Duration::from_secs(60 * 24 * 3600),
        allowed_github_ids,
    };
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .connect(&env("DATABASE_URL")?)
        .await
        .context("cannot reach Postgres")?;
    migrate(&pool).await.context("migrations failed")?;
    let state = AppState {
        pool,
        config: std::sync::Arc::new(config),
        http: reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()?,
    };
    let bind = std::env::var("BIND").unwrap_or_else(|_| "0.0.0.0:8080".into());
    let listener = tokio::net::TcpListener::bind(&bind).await?;
    tracing::info!(%bind, "orbit-server listening");
    axum::serve(
        listener,
        router(state, true).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        if let Err(error) = tokio::signal::ctrl_c().await {
            tracing::error!(%error, "cannot listen for shutdown");
        }
    })
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sign_up_is_open_only_when_asked_for() {
        assert!(allowed_github_ids(None).is_err());
        assert_eq!(allowed_github_ids(Some("*")).unwrap(), None);
        assert_eq!(
            allowed_github_ids(Some(" 12, 34 ")).unwrap(),
            Some(vec![12, 34])
        );
        assert!(allowed_github_ids(Some("")).is_err());
        assert!(allowed_github_ids(Some("12,me")).is_err());
    }
}
