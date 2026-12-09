//! Orbit sync server. Devices sign in with GitHub, then push and pull records; the server
//! only stores, orders and authorises (ADR 0014).

mod auth;
mod error;
mod records;

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{ConnectInfo, DefaultBodyLimit};
use axum::http::{header, HeaderValue, Request};
use axum::routing::{get, post};
use axum::Router;
use sqlx::PgPool;
use tower_governor::governor::GovernorConfigBuilder;
use tower_governor::key_extractor::KeyExtractor;
use tower_governor::{GovernorError, GovernorLayer};
use tower_http::set_header::SetResponseHeaderLayer;

pub use error::ApiError;
pub use records::MAX_CHANGES;

/// Biggest request: a batch of changes, docs included.
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
/// Sign-in bodies hold a code or a token, never more.
const MAX_AUTH_BODY_BYTES: usize = 8 * 1024;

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

/// The client as Traefik saw it: the last X-Forwarded-For hop, the one the proxy added (the
/// ones before it come from the client and can be anything), else the peer address.
#[derive(Clone, Copy)]
struct ProxiedClientIp;

impl KeyExtractor for ProxiedClientIp {
    type Key = IpAddr;

    fn extract<T>(&self, request: &Request<T>) -> Result<IpAddr, GovernorError> {
        request
            .headers()
            .get_all("x-forwarded-for")
            .iter()
            .next_back()
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.rsplit(',').next())
            .and_then(|hop| hop.trim().parse().ok())
            .or_else(|| {
                request
                    .extensions()
                    .get::<ConnectInfo<SocketAddr>>()
                    .map(|peer| peer.ip())
            })
            .ok_or(GovernorError::UnableToExtractKey)
    }
}

/// `rate_limit`: off in tests, where every request comes from 127.0.0.1.
pub fn router(state: AppState, rate_limit: bool) -> Router {
    let auth = Router::new()
        .route("/auth/github", post(auth::sign_in))
        .route("/auth/refresh", post(auth::refresh))
        .route("/auth/logout", post(auth::logout))
        .layer(DefaultBodyLimit::max(MAX_AUTH_BODY_BYTES));
    let api = Router::new()
        .route("/me", get(auth::me))
        .route("/sync/push", post(records::push))
        .route("/sync/pull", get(records::pull));
    let (auth, api) = if rate_limit {
        let strict = GovernorConfigBuilder::default()
            .key_extractor(ProxiedClientIp)
            .per_second(6)
            .burst_size(10)
            .finish();
        let normal = GovernorConfigBuilder::default()
            .key_extractor(ProxiedClientIp)
            .per_millisecond(100)
            .burst_size(60)
            .finish();
        match (strict, normal) {
            (Some(strict), Some(normal)) => {
                let limiters = [strict.limiter().clone(), normal.limiter().clone()];
                // Otherwise every address ever seen stays in memory.
                std::thread::spawn(move || loop {
                    std::thread::sleep(Duration::from_secs(60));
                    for limiter in &limiters {
                        limiter.retain_recent();
                    }
                });
                (
                    auth.layer(GovernorLayer::new(Arc::new(strict))),
                    api.layer(GovernorLayer::new(Arc::new(normal))),
                )
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn key(forwarded: &[&str], peer: Option<&str>) -> Option<IpAddr> {
        let mut request = Request::builder();
        for value in forwarded {
            request = request.header("x-forwarded-for", *value);
        }
        let mut request = request.body(()).unwrap();
        if let Some(peer) = peer {
            request
                .extensions_mut()
                .insert(ConnectInfo(peer.parse::<SocketAddr>().unwrap()));
        }
        ProxiedClientIp.extract(&request).ok()
    }

    #[test]
    fn the_rate_limit_key_is_the_hop_the_proxy_added() {
        let real: IpAddr = "203.0.113.7".parse().unwrap();
        assert_eq!(
            key(&["1.2.3.4, 203.0.113.7"], None),
            Some(real),
            "spoofed first hop"
        );
        assert_eq!(key(&["1.2.3.4", "203.0.113.7"], None), Some(real));
        assert_eq!(key(&[], Some("203.0.113.7:5000")), Some(real), "no proxy");
        assert_eq!(key(&[], None), None);
    }
}
