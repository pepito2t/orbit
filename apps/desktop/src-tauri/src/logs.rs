//! What the app logs: on stdout, and in one file a day kept for a week.

use std::sync::OnceLock;

use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use tracing_appender::rolling::{RollingFileAppender, Rotation};
use tracing_subscriber::fmt::writer::{MakeWriter, OptionalWriter};
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::EnvFilter;

use crate::error::CommandError;

const DAYS_KEPT: usize = 7;

/// Set once Tauri knows where this system keeps logs; until then only stdout gets them.
static FILE: OnceLock<RollingFileAppender> = OnceLock::new();

pub(crate) fn init() {
    let file = tracing_subscriber::fmt::layer()
        .with_ansi(false)
        .with_writer(|| {
            FILE.get().map_or_else(OptionalWriter::none, |file| {
                OptionalWriter::some(file.make_writer())
            })
        });
    tracing_subscriber::registry()
        .with(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .with(tracing_subscriber::fmt::layer())
        .with(file)
        .init();
}

pub(crate) fn write_to_file(app: &AppHandle) {
    let opened = app
        .path()
        .app_log_dir()
        .map_err(anyhow::Error::from)
        .and_then(|dir| {
            Ok(RollingFileAppender::builder()
                .rotation(Rotation::DAILY)
                .filename_prefix("orbit")
                .filename_suffix("log")
                .max_log_files(DAYS_KEPT)
                .build(dir)?)
        });
    match opened {
        Ok(file) => {
            let _ = FILE.set(file);
        }
        Err(error) => tracing::warn!("no log file: {error:#}"),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn open_log_folder(app: AppHandle) -> Result<(), CommandError> {
    let dir = app.path().app_log_dir().map_err(CommandError::internal)?;
    tokio::fs::create_dir_all(&dir).await?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(CommandError::internal)
}
