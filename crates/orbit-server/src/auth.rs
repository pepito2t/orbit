//! Sign-in with a GitHub token, short-lived access tokens (JWT) and rotating refresh tokens.

use axum::extract::{FromRequestParts, State};
use axum::http::request::Parts;
use axum::http::{header, StatusCode};
use axum::Json;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{ApiError, AppState};

const AUDIENCE: &str = "orbit-sync";

#[derive(Deserialize)]
pub struct SignInRequest {
    /// The token the desktop app got from GitHub's device flow.
    access_token: String,
}

#[derive(Serialize)]
pub struct UserView {
    id: Uuid,
    github_id: i64,
    login: String,
    name: Option<String>,
    avatar_url: Option<String>,
}

/// No `Debug`: holds tokens.
#[derive(Serialize)]
pub struct Session {
    /// This server's database: when it changes, devices reset their sync state.
    instance: Uuid,
    access_token: String,
    expires_in: u64,
    refresh_token: String,
    user: UserView,
}

#[derive(Deserialize)]
struct CheckedToken {
    user: GitHubUser,
}

#[derive(Deserialize)]
struct GitHubUser {
    id: i64,
    login: String,
    name: Option<String>,
    avatar_url: Option<String>,
}

/// Asks GitHub whether this token was issued to Orbit's OAuth App, and to whom. A token that
/// merely works (issued to some other app) is refused.
async fn verify_github(state: &AppState, token: &str) -> Result<GitHubUser, ApiError> {
    let config = &state.config;
    let response = state
        .http
        .post(format!(
            "{}/applications/{}/token",
            config.github_api, config.github_client_id
        ))
        .basic_auth(&config.github_client_id, Some(&config.github_client_secret))
        .header(header::ACCEPT, "application/vnd.github+json")
        .header(header::USER_AGENT, "orbit-server")
        .json(&serde_json::json!({ "access_token": token }))
        .send()
        .await
        .map_err(ApiError::internal)?;
    match response.status() {
        StatusCode::OK => Ok(response
            .json::<CheckedToken>()
            .await
            .map_err(ApiError::internal)?
            .user),
        StatusCode::NOT_FOUND | StatusCode::UNPROCESSABLE_ENTITY => Err(ApiError::Unauthorized),
        other => Err(ApiError::Internal(format!(
            "GitHub token check answered {other}"
        ))),
    }
}

/// Accounts outside the allow-list get the same answer as a bad token.
fn allowed(state: &AppState, github_id: i64) -> Result<(), ApiError> {
    match &state.config.allowed_github_ids {
        Some(ids) if !ids.contains(&github_id) => {
            tracing::warn!("sign-in refused: GitHub account not allowed");
            Err(ApiError::Unauthorized)
        }
        _ => Ok(()),
    }
}

#[derive(Serialize, Deserialize)]
struct Claims {
    sub: Uuid,
    aud: String,
    iat: i64,
    exp: i64,
}

fn random_token() -> Result<String, ApiError> {
    let mut bytes = [0u8; 32];
    aws_lc_rs::rand::fill(&mut bytes).map_err(|_| ApiError::internal("no system randomness"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn hash(token: &str) -> Vec<u8> {
    aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, token.as_bytes())
        .as_ref()
        .to_vec()
}

async fn user_view(state: &AppState, id: Uuid) -> Result<UserView, ApiError> {
    let (github_id, login, name, avatar_url): (i64, String, Option<String>, Option<String>) =
        sqlx::query_as("SELECT github_id, login, name, avatar_url FROM users WHERE id = $1")
            .bind(id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or(ApiError::Unauthorized)?;
    Ok(UserView {
        id,
        github_id,
        login,
        name,
        avatar_url,
    })
}

/// A new access token, and a new refresh token in `family` (a sign-in starts a family).
async fn open_session(
    state: &AppState,
    executor: &mut sqlx::PgConnection,
    user: Uuid,
    family: Uuid,
) -> Result<Session, ApiError> {
    let config = &state.config;
    let now = OffsetDateTime::now_utc();
    let claims = Claims {
        sub: user,
        aud: AUDIENCE.into(),
        iat: now.unix_timestamp(),
        exp: (now + config.access_ttl).unix_timestamp(),
    };
    let access_token = jsonwebtoken::encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(&config.jwt_secret).map_err(ApiError::internal)?,
    )
    .map_err(ApiError::internal)?;
    let refresh_token = random_token()?;
    sqlx::query(
        "INSERT INTO refresh_tokens (id, user_id, family, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(Uuid::now_v7())
    .bind(user)
    .bind(family)
    .bind(hash(&refresh_token))
    .bind(now + config.refresh_ttl)
    .execute(&mut *executor)
    .await?;
    let (instance,): (Uuid,) = sqlx::query_as("SELECT id FROM instance")
        .fetch_one(&mut *executor)
        .await?;
    let user = user_view(state, user).await?;
    // Also on refresh: an account taken off the list loses access with its access token.
    allowed(state, user.github_id)?;
    Ok(Session {
        instance,
        access_token,
        expires_in: config.access_ttl.as_secs(),
        refresh_token,
        user,
    })
}

pub async fn sign_in(
    State(state): State<AppState>,
    Json(request): Json<SignInRequest>,
) -> Result<Json<Session>, ApiError> {
    if request.access_token.is_empty() || request.access_token.len() > 512 {
        return Err(ApiError::Invalid("access_token".into()));
    }
    let github = verify_github(&state, &request.access_token).await?;
    allowed(&state, github.id)?;
    let (user,): (Uuid,) = sqlx::query_as(
        "INSERT INTO users (id, github_id, login, name, avatar_url) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (github_id) DO UPDATE SET login = excluded.login,
             name = coalesce(excluded.name, users.name), avatar_url = excluded.avatar_url,
             seen_at = now()
         RETURNING id",
    )
    .bind(Uuid::now_v7())
    .bind(github.id)
    .bind(&github.login)
    .bind(&github.name)
    .bind(&github.avatar_url)
    .fetch_one(&state.pool)
    .await?;
    // Whole sign-ins only: a family's first token dates it (see `refresh`).
    sqlx::query(
        "DELETE FROM refresh_tokens WHERE family IN
             (SELECT family FROM refresh_tokens GROUP BY family HAVING max(expires_at) < now())",
    )
    .execute(&state.pool)
    .await?;
    let mut connection = state.pool.acquire().await?;
    let session = open_session(&state, &mut connection, user, Uuid::now_v7()).await?;
    tracing::info!(%user, "signed in");
    Ok(Json(session))
}

#[derive(Deserialize)]
pub struct RefreshRequest {
    refresh_token: String,
}

#[derive(sqlx::FromRow)]
struct StoredRefresh {
    id: Uuid,
    user_id: Uuid,
    family: Uuid,
    expires_at: OffsetDateTime,
    used_at: Option<OffsetDateTime>,
    revoked_at: Option<OffsetDateTime>,
}

/// A used token presented again within 30 s, before any newer token of its sign-in was used:
/// the answer to its first use was lost on the way (network drop), so it is not theft.
async fn lost_answer(
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    id: Uuid,
) -> Result<bool, ApiError> {
    let (lost,): (bool,) = sqlx::query_as(
        "SELECT t.used_at > now() - interval '30 seconds'
                AND NOT EXISTS (SELECT 1 FROM refresh_tokens n
                                WHERE n.family = t.family AND n.used_at > t.used_at)
         FROM refresh_tokens t WHERE t.id = $1",
    )
    .bind(id)
    .fetch_one(&mut **transaction)
    .await?;
    Ok(lost)
}

/// Trades a refresh token for a new session. Each token works once: a second use means it
/// was stolen, and every token of that sign-in is revoked, unless it is a retry right after
/// a lost answer (`lost_answer`).
pub async fn refresh(
    State(state): State<AppState>,
    Json(request): Json<RefreshRequest>,
) -> Result<Json<Session>, ApiError> {
    let mut transaction = state.pool.begin().await?;
    let row: Option<StoredRefresh> = sqlx::query_as(
        "SELECT id, user_id, family, expires_at, used_at, revoked_at FROM refresh_tokens
             WHERE token_hash = $1 FOR UPDATE",
    )
    .bind(hash(&request.refresh_token))
    .fetch_optional(&mut *transaction)
    .await?;
    let Some(StoredRefresh {
        id,
        user_id: user,
        family,
        expires_at,
        used_at,
        revoked_at,
    }) = row
    else {
        return Err(ApiError::Unauthorized);
    };
    let retry =
        used_at.is_some() && revoked_at.is_none() && lost_answer(&mut transaction, id).await?;
    if retry {
        // The token the first use issued never reached the client: it stops working, so the
        // sign-in keeps one live token.
        sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = now()
             WHERE family = $1 AND used_at IS NULL AND revoked_at IS NULL",
        )
        .bind(family)
        .execute(&mut *transaction)
        .await?;
    } else if used_at.is_some() || revoked_at.is_some() {
        sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = now() WHERE family = $1 AND revoked_at IS NULL",
        )
        .bind(family)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        tracing::warn!(%user, "refresh token reused: session revoked");
        return Err(ApiError::Unauthorized);
    }
    let now = OffsetDateTime::now_utc();
    if expires_at <= now {
        return Err(ApiError::Unauthorized);
    }
    // A sign-in lasts `refresh_ttl` at most, however often it is renewed: then GitHub again.
    let (started,): (Option<OffsetDateTime>,) =
        sqlx::query_as("SELECT min(created_at) FROM refresh_tokens WHERE family = $1")
            .bind(family)
            .fetch_one(&mut *transaction)
            .await?;
    if started.is_none_or(|started| started + state.config.refresh_ttl <= now) {
        return Err(ApiError::Unauthorized);
    }
    // A retry keeps the first use's time: retrying again cannot stretch the grace window.
    sqlx::query("UPDATE refresh_tokens SET used_at = coalesce(used_at, now()) WHERE id = $1")
        .bind(id)
        .execute(&mut *transaction)
        .await?;
    let session = open_session(&state, &mut transaction, user, family).await?;
    transaction.commit().await?;
    Ok(Json(session))
}

/// Ends this sign-in for good: its refresh tokens stop working at once.
pub async fn logout(
    State(state): State<AppState>,
    Json(request): Json<RefreshRequest>,
) -> Result<StatusCode, ApiError> {
    sqlx::query(
        "UPDATE refresh_tokens SET revoked_at = now()
         WHERE revoked_at IS NULL
           AND family = (SELECT family FROM refresh_tokens WHERE token_hash = $1)",
    )
    .bind(hash(&request.refresh_token))
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The signed-in user, from the access token only: never from anything else in the request.
pub struct AuthUser(pub Uuid);

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .ok_or(ApiError::Unauthorized)?;
        let mut validation = Validation::new(Algorithm::HS256);
        validation.set_audience(&[AUDIENCE]);
        let claims = jsonwebtoken::decode::<Claims>(
            token,
            &DecodingKey::from_secret(&state.config.jwt_secret).map_err(ApiError::internal)?,
            &validation,
        )
        .map_err(|_| ApiError::Unauthorized)?
        .claims;
        Ok(AuthUser(claims.sub))
    }
}

pub async fn me(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> Result<Json<UserView>, ApiError> {
    Ok(Json(user_view(&state, user).await?))
}
