//! The optional Glass look: native blur behind the window (macOS vibrancy, Windows 11 Mica).

use orbit_store::Store;
use tauri::utils::config::WindowEffectsConfig;
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{AppHandle, Manager, State, Window};

use crate::error::CommandError;

const GLASS_KEY: &str = "glass";

/// macOS picks the first macOS material in the list and Windows the first Windows one.
fn glass_effects() -> WindowEffectsConfig {
    EffectsBuilder::new()
        .effects([Effect::UnderWindowBackground, Effect::Mica])
        .state(EffectState::FollowsWindowActiveState)
        .build()
}

pub(crate) async fn stored_glass(store: &Store) -> bool {
    store.setting(GLASS_KEY).await.unwrap_or_else(|error| {
        tracing::warn!(%error, "cannot read the glass setting");
        false
    })
}

pub(crate) fn apply_glass(window: &Window, enabled: bool) {
    let effects = enabled.then(glass_effects);
    if let Err(error) = window.set_effects(effects) {
        tracing::warn!(%error, label = window.label(), "cannot change the window glass");
    }
}

#[tauri::command]
#[specta::specta]
pub async fn set_glass(
    app: AppHandle,
    store: State<'_, Store>,
    enabled: bool,
) -> Result<(), CommandError> {
    store.set_setting(GLASS_KEY, &enabled).await?;
    // `webview_windows` skips the main window once it holds a web app's webview too.
    for window in app.windows().values() {
        apply_glass(window, enabled);
    }
    Ok(())
}
