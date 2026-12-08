//! The agent detached from the main window: a small window that stays above other apps.
//! Also the optional Glass look: native blur behind the window (macOS vibrancy, Windows 11 Mica).

use orbit_store::Store;
use tauri::utils::config::WindowEffectsConfig;
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder, Window};

use crate::error::CommandError;

const AGENT_WINDOW: &str = "agent";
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

#[tauri::command]
#[specta::specta]
pub async fn open_agent_window(app: AppHandle) -> Result<(), CommandError> {
    if let Some(window) = app.get_webview_window(AGENT_WINDOW) {
        return window.set_focus().map_err(CommandError::internal);
    }
    let glass = match app.try_state::<Store>() {
        Some(store) => stored_glass(&store).await,
        None => false,
    };
    let builder = WebviewWindowBuilder::new(
        &app,
        AGENT_WINDOW,
        WebviewUrl::App("index.html?view=agent".into()),
    )
    .title("Agent · Orbit")
    .inner_size(420.0, 680.0)
    .min_inner_size(340.0, 420.0)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .transparent(true);
    let builder = if glass {
        builder.effects(glass_effects())
    } else {
        builder
    };
    builder.build().map_err(CommandError::internal)?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn close_agent_window(app: AppHandle) -> Result<(), CommandError> {
    if let Some(window) = app.get_webview_window(AGENT_WINDOW) {
        window.close().map_err(CommandError::internal)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glass_lists_one_material_per_platform() {
        let effects = glass_effects().effects;
        assert_eq!(effects, vec![Effect::UnderWindowBackground, Effect::Mica]);
    }
}
