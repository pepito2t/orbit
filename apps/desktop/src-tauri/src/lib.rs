mod commands;
mod error;

use anyhow::Context;
use orbit_store::Store;
use tauri::Manager;
use tauri_specta::{collect_commands, Builder};
use tracing_subscriber::EnvFilter;

fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new().commands(collect_commands![
        commands::startup_error,
        commands::list_blocks,
        commands::search_blocks,
        commands::get_block,
        commands::create_block,
    ])
}

/// Opening SQLite and running migrations takes a few ms; the window waits for it.
fn open_store(app: &tauri::App) -> anyhow::Result<Store> {
    let data_dir = app.path().app_data_dir().context("no app data directory")?;
    std::fs::create_dir_all(&data_dir)
        .with_context(|| format!("cannot create {}", data_dir.display()))?;
    let db_path = data_dir.join("orbit.db");
    let store = tauri::async_runtime::block_on(Store::open(&db_path))
        .with_context(|| format!("cannot open {}", db_path.display()))?;
    tracing::info!(path = %db_path.display(), "workspace opened");
    Ok(store)
}

pub fn run() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let builder = specta_builder();
    tauri::Builder::default()
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);
            // Tauri panics on a setup error, which closes the app with no message; show it instead.
            match open_store(app) {
                Ok(store) => {
                    app.manage(store);
                }
                Err(error) => {
                    tracing::error!("{error:#}");
                    app.manage(commands::StartupError(format!("{error:#}")));
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .context("tauri runtime failed")
}

#[cfg(test)]
mod tests {
    use specta_typescript::Typescript;

    #[test]
    fn export_bindings() {
        super::specta_builder()
            .export(Typescript::default(), "../src/bindings.ts")
            .expect("bindings export failed");
    }
}
