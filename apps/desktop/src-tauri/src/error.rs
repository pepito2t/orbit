use orbit_core::CoreError;
use orbit_store::StoreError;
use serde::Serialize;

/// What the UI sees when a command fails. Internal details stay in the logs.
#[derive(Debug, Serialize, specta::Type)]
#[serde(tag = "kind")]
pub enum CommandError {
    Internal,
    NotFound,
    /// A vault file changed on disk since it was loaded; the UI reloads it.
    Conflict,
    Invalid {
        message: String,
    },
}

impl CommandError {
    pub fn invalid(message: impl Into<String>) -> Self {
        CommandError::Invalid {
            message: message.into(),
        }
    }

    pub fn internal(error: impl std::fmt::Display) -> Self {
        tracing::error!(%error, "command failed");
        CommandError::Internal
    }
}

/// A file deleted since it was loaded is a conflict too: the UI reloads instead of failing.
pub fn conflict_if_gone(error: std::io::Error) -> CommandError {
    match error.kind() {
        std::io::ErrorKind::NotFound => CommandError::Conflict,
        _ => error.into(),
    }
}

impl From<StoreError> for CommandError {
    fn from(error: StoreError) -> Self {
        match error {
            StoreError::NotFound(_) => CommandError::NotFound,
            StoreError::Domain(error) => CommandError::from(error),
            other => CommandError::internal(other),
        }
    }
}

impl From<CoreError> for CommandError {
    fn from(error: CoreError) -> Self {
        CommandError::invalid(error.to_string())
    }
}

impl From<std::io::Error> for CommandError {
    fn from(error: std::io::Error) -> Self {
        CommandError::internal(error)
    }
}
