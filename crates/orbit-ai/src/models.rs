//! The models a provider offers, so the user picks one instead of typing its exact id.

use std::time::Duration;

use serde::Deserialize;
use tokio::sync::Notify;

use crate::{checked_base, http, send, AiError};

const LIST_TIMEOUT: Duration = Duration::from_secs(5);

/// Which API the provider speaks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    Anthropic,
    OpenAi,
}

#[derive(Deserialize)]
struct ModelList {
    #[serde(default)]
    data: Vec<ModelEntry>,
}

#[derive(Deserialize)]
struct ModelEntry {
    id: String,
}

/// Model ids, sorted. `base`: as configured (`https://api.anthropic.com`, `…/v1` for OpenAI-style).
pub async fn list_models(
    dialect: Dialect,
    base: &str,
    key: Option<&str>,
) -> Result<Vec<String>, AiError> {
    let base = checked_base(base)?;
    let client = http()?;
    let request = match dialect {
        Dialect::Anthropic => client
            .get(format!("{base}/v1/models?limit=100"))
            .header("x-api-key", key.unwrap_or_default())
            .header("anthropic-version", crate::anthropic::VERSION),
        Dialect::OpenAi => {
            let request = client.get(format!("{base}/models"));
            match key.filter(|key| !key.is_empty()) {
                Some(key) => request.bearer_auth(key),
                None => request,
            }
        }
    };
    // A local server that accepts but never answers must not hide the other choices.
    let response = send(request.timeout(LIST_TIMEOUT), &Notify::new()).await?;
    let status = response.status();
    if !status.is_success() {
        return Err(match status.as_u16() {
            401 | 403 => AiError::Unauthorized,
            429 => AiError::RateLimited,
            _ => AiError::Api(status.to_string()),
        });
    }
    let list: ModelList = response
        .json()
        .await
        .map_err(|error| AiError::Api(format!("unexpected response: {error}")))?;
    let mut ids: Vec<String> = list.data.into_iter().map(|model| model.id).collect();
    ids.sort();
    ids.dedup();
    Ok(ids)
}
