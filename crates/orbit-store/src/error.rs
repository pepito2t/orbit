use orbit_core::CoreError;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum StoreError {
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error(transparent)]
    Migration(#[from] sqlx::migrate::MigrateError),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Domain(#[from] CoreError),
    #[error("{0} not found")]
    NotFound(String),
    #[error("cannot save the settings: {0}")]
    Settings(String),
    #[error("corrupt stored value: {0}")]
    Corrupt(String),
    #[error("this workspace needs a newer Orbit (schema {needs}, this version knows {knows}): update Orbit")]
    NewerWorkspace { needs: i64, knows: i64 },
}
