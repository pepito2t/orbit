//! What the keychain keeps for the Orbit account: GitHub's token as it is, or the OAuth pair of
//! a sign-in that expires (when the OAuth App issues expiring tokens) as one JSON value,
//! refreshed here before it expires.

use std::sync::LazyLock;

use orbit_core::OffsetDateTime;
use serde::{Deserialize, Serialize};

use crate::device_flow::{self, DeviceFlowError, Granted};
use crate::mail::secrets::{SecretError, Secrets};

/// Refreshed this long before it expires, so a sync pass never starts with a dying token.
const REFRESH_MARGIN_SECONDS: i64 = 5 * 60;

/// Refresh tokens rotate: two refreshes at once would burn the pair, so they take turns.
static REFRESHING: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);

/// No `Debug` here or on `Credential`: it would print the tokens.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct OAuthTokens {
    pub access_token: String,
    /// `None` once GitHub refused it: only a new sign-in helps.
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
    /// An expiring grant is kept with its refresh token; one that never expires as a token.
    pub fn granted(granted: Granted, client_id: &str) -> Self {
        if granted.expires_in.is_some() || granted.refresh_token.is_some() {
            Credential::OAuth(OAuthTokens::granted(granted, client_id))
        } else {
            Credential::Token(granted.access_token)
        }
    }

    /// A plain token never starts with `{`, so JSON means an OAuth pair.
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

    /// A refused token may be replaced by a fresh one.
    pub fn renewable(&self) -> bool {
        matches!(self, Credential::OAuth(_))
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
    #[error("GitHub unreachable.")]
    Unreachable,
}

fn read(secrets: &dyn Secrets, key: &str) -> Result<Credential, TokenError> {
    secrets
        .get(key)?
        .map(Credential::decode)
        .ok_or(TokenError::Missing)
}

/// Tried twice: a rotated pair lost here leaves only a burnt refresh token in the keychain.
fn save(secrets: &dyn Secrets, key: &str, tokens: OAuthTokens) -> Result<(), TokenError> {
    let encoded = Credential::OAuth(tokens).encode()?;
    secrets.set(key, &encoded).or_else(|error| {
        tracing::warn!(%error, %key, "keychain write failed, trying again");
        secrets.set(key, &encoded)
    })?;
    Ok(())
}

/// `https://api.github.com` → `https://github.com/login/oauth/access_token`.
fn token_url(api: &str) -> String {
    let root = api.trim_end_matches('/');
    let site = match root {
        "https://api.github.com" => "https://github.com",
        root => root.strip_suffix("/api/v3").unwrap_or(root),
    };
    format!("{site}/login/oauth/access_token")
}

/// The credential kept under `key` that GitHub at `api` issued. An OAuth pair is refreshed when
/// it expires within five minutes, or right away when `stale` (its token was just refused).
pub(crate) async fn refreshed(
    secrets: &dyn Secrets,
    key: &str,
    api: &str,
    stale: bool,
) -> Result<Credential, TokenError> {
    let seen = read(secrets, key)?;
    let Credential::OAuth(tokens) = &seen else {
        return Ok(seen);
    };
    if !stale && !tokens.expiring() {
        return Ok(seen);
    }
    let _turn = REFRESHING.lock().await;
    let latest = read(secrets, key)?;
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
    let url = token_url(api);
    match device_flow::refresh_token(&url, &tokens.client_id, &refresh).await {
        Ok(granted) => {
            let fresh = OAuthTokens::granted(granted, &tokens.client_id);
            // The fresh pair still serves this pass; the next one will ask for a reconnect.
            match save(secrets, key, fresh.clone()) {
                Ok(()) => tracing::info!("GitHub token refreshed"),
                Err(error) => tracing::error!(%error, "GitHub token refreshed but not saved"),
            }
            Ok(Credential::OAuth(fresh))
        }
        Err(DeviceFlowError::Refused(code)) => {
            tracing::warn!(%code, "GitHub refused the refresh token");
            // Forgotten so later passes ask for a reconnect without asking GitHub again.
            save(
                secrets,
                key,
                OAuthTokens {
                    refresh_token: None,
                    ..tokens
                },
            )?;
            Err(TokenError::Reconnect)
        }
        Err(error) => {
            tracing::warn!(%error, "cannot refresh the GitHub token");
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
        let token = Credential::decode("gho_x".into());
        assert!(token == Credential::Token("gho_x".into()));
        assert_eq!(token.encode().unwrap(), "gho_x");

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
            token_url("https://api.github.com"),
            "https://github.com/login/oauth/access_token"
        );
        assert_eq!(
            token_url("https://ghe.boite.ch/api/v3"),
            "https://ghe.boite.ch/login/oauth/access_token"
        );
    }
}
