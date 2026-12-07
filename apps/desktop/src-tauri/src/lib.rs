mod commands;
mod error;

use anyhow::Context;
use orbit_store::Store;
use tauri::Manager;
use tauri_specta::{collect_commands, Builder};
use tracing_subscriber::EnvFilter;

fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new().commands(collect_commands![
        commands::workspace_stats,
        commands::list_blocks,
        commands::search_blocks,
        commands::get_block,
        commands::create_block,
    ])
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
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("orbit.db");
            // Opening SQLite and running migrations takes a few ms; the window waits for it.
            let store = tauri::async_runtime::block_on(Store::open(&db_path))?;
            tracing::info!(path = %db_path.display(), "workspace opened");
            app.manage(store);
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
