//! Orbit sync server. Devices sign in with GitHub, then push and pull records; the server
//! only stores, orders and authorises (ADR 0014).

mod auth;
mod error;
mod records;

use std::sync::Arc;
use std::time::Duration;

use axum::extract::DefaultBodyLimit;
use axum::http::{header, HeaderValue};
use axum::routing::{get, post};
use axum::Router;
use sqlx::PgPool;
use tower_governor::governor::GovernorConfigBuilder;
use tower_governor::key_extractor::SmartIpKeyExtractor;
use tower_governor::GovernorLayer;
use tower_http::set_header::SetResponseHeaderLayer;

pub use error::ApiError;

/// Biggest request: a batch of changes, docs included.
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

/// No `Debug`: holds secrets.
#[derive(Clone)]
pub struct Config {
    pub jwt_secret: Vec<u8>,
    pub github_client_id: String,
    pub github_client_secret: String,
    /// `https://api.github.com`; a fake one in tests.
    pub github_api: String,
    pub access_ttl: Duration,
    pub refresh_ttl: Duration,
    /// GitHub user ids allowed to sign in; `None`: any GitHub account.
    pub allowed_github_ids: Option<Vec<i64>>,
}

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<Config>,
    pub http: reqwest::Client,
}

pub async fn migrate(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    sqlx::migrate!().run(pool).await
}

/// Headers sent on every answer (the API serves JSON only, never pages).
fn security_headers(router: Router) -> Router {
    let headers = [
        (
            header::STRICT_TRANSPORT_SECURITY,
            "max-age=63072000; includeSubDomains",
        ),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::X_FRAME_OPTIONS, "DENY"),
        (header::REFERRER_POLICY, "no-referrer"),
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; frame-ancestors 'none'",
        ),
    ];
    headers.into_iter().fold(router, |router, (name, value)| {
        router.layer(SetResponseHeaderLayer::overriding(
            name,
            HeaderValue::from_static(value),
        ))
    })
}

/// `rate_limit`: off in tests, where every request comes from 127.0.0.1.
pub fn router(state: AppState, rate_limit: bool) -> Router {
    let auth = Router::new()
        .route("/auth/github", post(auth::sign_in))
        .route("/auth/refresh", post(auth::refresh))
        .route("/auth/logout", post(auth::logout));
    let api = Router::new()
        .route("/me", get(auth::me))
        .route("/sync/push", post(records::push))
        .route("/sync/pull", get(records::pull));
    let (auth, api) = if rate_limit {
        // Behind Traefik: the client address comes from X-Forwarded-For.
        let strict = GovernorConfigBuilder::default()
            .key_extractor(SmartIpKeyExtractor)
            .per_second(6)
            .burst_size(10)
            .finish();
        let normal = GovernorConfigBuilder::default()
            .key_extractor(SmartIpKeyExtractor)
            .per_millisecond(100)
            .burst_size(60)
            .finish();
        match (strict, normal) {
            (Some(strict), Some(normal)) => (
                auth.layer(GovernorLayer::new(Arc::new(strict))),
                api.layer(GovernorLayer::new(Arc::new(normal))),
            ),
            _ => (auth, api),
        }
    } else {
        (auth, api)
    };
    security_headers(
        Router::new()
            .route("/health", get(|| async { "ok" }))
            .merge(auth)
            .merge(api)
            .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
            .with_state(state),
    )
}
