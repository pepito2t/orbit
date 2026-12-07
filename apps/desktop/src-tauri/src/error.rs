use orbit_store::StoreError;
use serde::Serialize;

/// What the UI sees when a command fails. Details stay in the logs.
#[derive(Debug, Serialize, specta::Type)]
#[serde(tag = "kind")]
pub enum CommandError {
    Internal,
}

impl From<StoreError> for CommandError {
    fn from(error: StoreError) -> Self {
        tracing::error!(%error, "store failure");
        CommandError::Internal
    }
}
