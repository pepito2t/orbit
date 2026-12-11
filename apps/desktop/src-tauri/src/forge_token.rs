//! What the keychain keeps for a forge account: a personal access token as it is, or the
//! OAuth pair of a sign-in that expires (gitlab.com, and github.com when its OAuth App issues
//! expiring tokens) as one JSON value, refreshed here before it expires.

use std::sync::LazyLock;

use orbit_core::{OffsetDateTime, Uuid};
use orbit_store::forge::ForgeAccount;
use serde::{Deserialize, Serialize};

use crate::device_flow::{self, DeviceFlowError, Granted};
use crate::mail::secrets::{SecretError, Secrets};

/// Refreshed this long before it expires, so a sync pass never starts with a dying token.
const REFRESH_MARGIN_SECONDS: i64 = 5 * 60;

/// Refresh tokens rotate: two refreshes at once would burn the pair, so they take turns.
static REFRESHING: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);

pub(crate) fn token_key(account: Uuid) -> String {
    format!("forge:{account}")
}

/// No `Debug` here or on `Credential`: it would print the tokens.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct OAuthTokens {
    pub access_token: String,
    /// `None` once the forge refused it: only a new sign-in helps.
    pub refresh_token: Option<String>,
    /// Unix seconds; `None` for a token that does not expire.
    pub expires_at: Option<i64>,
    /// The application that issued the pair, which alone can refresh it.
    pub client_id: String,
}

impl OAuthTokens {
    pub fn granted(granted: Granted, client_id: &str) -> Self {
        OAuthTokens {
            access_token: granted.access_token,
            refresh_token: granted.refresh_token,
            expires_at: granted.expires_in.map(|seconds| {
                OffsetDateTime::now_utc().unix_timestamp() + i64::try_from(seconds).unwrap_or(0)
            }),
            client_id: client_id.to_owned(),
        }
    }

    fn expiring(&self) -> bool {
        self.expires_at.is_some_and(|at| {
            at - REFRESH_MARGIN_SECONDS <= OffsetDateTime::now_utc().unix_timestamp()
        })
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Credential {
    Token(String),
    OAuth(OAuthTokens),
}

impl Credential {
    /// A personal access token never starts with `{`, so JSON means an OAuth pair.
    fn decode(stored: String) -> Self {
        serde_json::from_str(&stored)
            .map(Credential::OAuth)
            .unwrap_or(Credential::Token(stored))
    }

    pub fn encode(&self) -> Result<String, serde_json::Error> {
        match self {
            Credential::Token(token) => Ok(token.clone()),
            Credential::OAuth(tokens) => serde_json::to_string(tokens),
        }
    }

    pub fn access(&self) -> &str {
        match self {
            Credential::Token(token) => token,
            Credential::OAuth(tokens) => &tokens.access_token,
        }
    }

    pub fn is_oauth(&self) -> bool {
        matches!(self, Credential::OAuth(_))
    }

    /// Granted by a sign-in through Orbit rather than pasted: GitHub prefixes its OAuth app
    /// tokens with `gho_`, and only a sign-in stores a pair.
    pub fn signed_in(&self) -> bool {
        match self {
            Credential::Token(token) => token.starts_with("gho_"),
            Credential::OAuth(_) => true,
        }
    }
}

/// Shown as the account's error, so each one says what to do.
#[derive(Debug, thiserror::Error)]
pub(crate) enum TokenError {
    #[error("Token not found: reconnect the account.")]
    Missing,
    #[error("Keychain unavailable.")]
    Keychain(#[from] SecretError),
    #[error("Keychain unavailable.")]
    Encode(#[from] serde_json::Error),
    #[error("Sign-in expired: click \"Reconnect\".")]
    Reconnect,
    #[error("Forge unreachable.")]
    Unreachable,
}

fn read(secrets: &dyn Secrets, account: Uuid) -> Result<Credential, TokenError> {
    secrets
        .get(&token_key(account))?
        .map(Credential::decode)
        .ok_or(TokenError::Missing)
}

/// Tried twice: a rotated pair lost here leaves only a burnt refresh token in the keychain.
fn save(secrets: &dyn Secrets, account: Uuid, tokens: OAuthTokens) -> Result<(), TokenError> {
    let encoded = Credential::OAuth(tokens).encode()?;
    let key = token_key(account);
    secrets.set(&key, &encoded).or_else(|error| {
        tracing::warn!(%error, %account, "keychain write failed, trying again");
        secrets.set(&key, &encoded)
    })?;
    Ok(())
}

/// `https://gitlab.com/api/v4` → `https://gitlab.com/oauth/token`;
/// `https://api.github.com` → `https://github.com/login/oauth/access_token`.
fn token_url(kind: &str, api: &str) -> String {
    let root = api.trim_end_matches('/');
    if kind != "github" {
        return format!(
            "{}/oauth/token",
            root.strip_suffix("/api/v4").unwrap_or(root)
        );
    }
    let site = match root {
        "https://api.github.com" => "https://github.com",
        root => root.strip_suffix("/api/v3").unwrap_or(root),
    };
    format!("{site}/login/oauth/access_token")
}

/// The account's credential for the next calls. An OAuth pair is refreshed when it expires
/// within five minutes, or right away when `stale` (the forge just refused its token).
pub(crate) async fn current(
    secrets: &dyn Secrets,
    account: &ForgeAccount,
    stale: bool,
) -> Result<Credential, TokenError> {
    let seen = read(secrets, account.id)?;
    let Credential::OAuth(tokens) = &seen else {
        return Ok(seen);
    };
    if !stale && !tokens.expiring() {
        return Ok(seen);
    }
    let _turn = REFRESHING.lock().await;
    let latest = read(secrets, account.id)?;
    let Credential::OAuth(tokens) = latest else {
        return Ok(latest);
    };
    // Another call refreshed the pair while this one waited for its turn.
    if tokens.access_token != seen.access() {
        return Ok(Credential::OAuth(tokens));
    }
    let Some(refresh) = tokens.refresh_token.clone() else {
        return Err(TokenError::Reconnect);
    };
    let url = token_url(&account.kind, &account.api);
    match device_flow::refresh_token(&url, &tokens.client_id, &refresh).await {
        Ok(granted) => {
            let fresh = OAuthTokens::granted(granted, &tokens.client_id);
            // The fresh pair still serves this pass; the next one will ask for a reconnect.
            match save(secrets, account.id, fresh.clone()) {
                Ok(()) => {
                    tracing::info!(account = %account.id, kind = %account.kind, "forge token refreshed")
                }
                Err(error) => tracing::error!(
                    %error,
                    account = %account.id,
                    kind = %account.kind,
                    "forge token refreshed but not saved"
                ),
            }
            Ok(Credential::OAuth(fresh))
        }
        Err(DeviceFlowError::Refused(code)) => {
            tracing::warn!(%code, account = %account.id, kind = %account.kind, "forge refused the refresh token");
            // Forgotten so later passes ask for a reconnect without asking the forge again.
            save(
                secrets,
                account.id,
                OAuthTokens {
                    refresh_token: None,
                    ..tokens
                },
            )?;
            Err(TokenError::Reconnect)
        }
        Err(error) => {
            tracing::warn!(%error, account = %account.id, kind = %account.kind, "cannot refresh the forge token");
            Err(TokenError::Unreachable)
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    #[test]
    fn a_plain_token_and_an_oauth_pair_share_the_keychain_entry() {
        let token = Credential::decode("glpat-x".into());
        assert!(token == Credential::Token("glpat-x".into()));
        assert_eq!(token.encode().unwrap(), "glpat-x");

        let pair = Credential::OAuth(OAuthTokens {
            access_token: "a1".into(),
            refresh_token: Some("r1".into()),
            expires_at: Some(1_800_000_000),
            client_id: "app".into(),
        });
        assert!(Credential::decode(pair.encode().unwrap()) == pair);
        assert_eq!(pair.access(), "a1");
    }

    #[test]
    fn the_token_endpoint_sits_beside_the_api() {
        assert_eq!(
            token_url("gitlab", "https://gitlab.com/api/v4"),
            "https://gitlab.com/oauth/token"
        );
        assert_eq!(
            token_url("gitlab", "http://127.0.0.1:9/api/v4/"),
            "http://127.0.0.1:9/oauth/token"
        );
        assert_eq!(
            token_url("github", "https://api.github.com"),
            "https://github.com/login/oauth/access_token"
        );
        assert_eq!(
            token_url("github", "https://ghe.boite.ch/api/v3"),
            "https://ghe.boite.ch/login/oauth/access_token"
        );
    }
}
