//! `orbit-server`: configuration from the environment only (secrets never in the image).

use std::time::Duration;

use anyhow::Context;
use orbit_server::{migrate, router, AppState, Config};
use sqlx::postgres::PgPoolOptions;

fn env(name: &str) -> anyhow::Result<String> {
    std::env::var(name).with_context(|| format!("{name} is not set"))
}

/// `ORBIT_ALLOWED_GITHUB_IDS`: comma-separated numeric GitHub user ids.
fn github_ids(list: &str) -> anyhow::Result<Vec<i64>> {
    let ids = list
        .split(',')
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| {
            id.parse::<i64>()
                .with_context(|| format!("ORBIT_ALLOWED_GITHUB_IDS: {id} is not a GitHub user id"))
        })
        .collect::<anyhow::Result<Vec<i64>>>()?;
    anyhow::ensure!(!ids.is_empty(), "ORBIT_ALLOWED_GITHUB_IDS is empty");
    Ok(ids)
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
    let allowed_github_ids = match std::env::var("ORBIT_ALLOWED_GITHUB_IDS") {
        Ok(list) => Some(github_ids(&list)?),
        Err(_) => {
            tracing::warn!("ORBIT_ALLOWED_GITHUB_IDS is not set: any GitHub account can sign up");
            None
        }
    };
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
