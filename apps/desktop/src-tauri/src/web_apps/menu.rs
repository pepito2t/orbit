//! macOS: a "Go" menu that carries Orbit's ⌘ shortcuts while a web app is on screen.
//!
//! A focused web page receives key presses, not Orbit's window: without these items ⌘K would
//! reach Slack instead of the palette. An enabled menu item wins over every webview, so the items
//! are enabled only while a web app shows; otherwise the keys reach Orbit's own keymap.

use tauri::menu::{Menu, MenuEvent, MenuItem, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};

/// The main window runs the command with this id (`appCommands`), as if its keys were pressed.
const MENU_COMMAND_EVENT: &str = "menu-command";

const SHORTCUTS: [(&str, &str, &str); 3] = [
    ("palette.toggle", "Command palette", "CmdOrCtrl+K"),
    ("agent.panel", "Agent", "CmdOrCtrl+J"),
    ("settings.open", "Settings…", "CmdOrCtrl+,"),
];

struct Shortcuts(Vec<MenuItem<Wry>>);

/// Tauri's default menu (it carries Edit › Copy and Paste) plus the "Go" menu.
pub(crate) fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    let items = SHORTCUTS
        .iter()
        .map(|(id, label, keys)| {
            MenuItemBuilder::with_id(*id, *label)
                .accelerator(*keys)
                .enabled(false)
                .build(app)
        })
        .collect::<tauri::Result<Vec<_>>>()?;
    let mut go = SubmenuBuilder::new(app, "Go");
    for item in &items {
        go = go.item(item);
    }
    menu.append(&go.build()?)?;
    app.manage(Shortcuts(items));
    Ok(menu)
}

pub(crate) fn on_menu_event(app: &AppHandle, event: &MenuEvent) {
    let id = event.id().as_ref();
    if !SHORTCUTS.iter().any(|(command, _, _)| *command == id) {
        return;
    }
    // The palette and Settings take the keyboard: give it back to Orbit's own page first.
    if let Some(main) = app.get_webview("main") {
        if let Err(error) = main.set_focus() {
            tracing::warn!(%error, "cannot focus Orbit's window");
        }
    }
    if let Err(error) = app.emit_to("main", MENU_COMMAND_EVENT, id) {
        tracing::warn!(%error, "cannot run a menu command");
    }
}

pub(crate) fn enable(app: &AppHandle, enabled: bool) {
    let Some(shortcuts) = app.try_state::<Shortcuts>() else {
        return;
    };
    for item in &shortcuts.0 {
        if let Err(error) = item.set_enabled(enabled) {
            tracing::warn!(%error, "cannot switch a menu shortcut");
        }
    }
}
