//! Orbit's icon in the macOS menu bar and the Windows notification area.

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::notifications::{tr, Locale};

const SHOW: &str = "tray-show";
const AGENT: &str = "tray-agent";
const QUIT: &str = "tray-quit";

const SHOW_LABEL: &str = "Open Orbit";
const AGENT_LABEL: &str = "Open the agent";
const QUIT_LABEL: &str = "Quit Orbit";

/// The menu entries, kept to relabel them when the language changes.
pub(crate) struct TrayItems {
    show: MenuItem<Wry>,
    agent: MenuItem<Wry>,
    quit: MenuItem<Wry>,
}

pub(crate) fn create(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, SHOW, SHOW_LABEL, true, None::<&str>)?;
    let agent = MenuItem::with_id(app, AGENT, AGENT_LABEL, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT, QUIT_LABEL, true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&show, &agent, &separator, &quit])?;

    TrayIconBuilder::with_id("orbit")
        // White on transparent: macOS draws it as a template, tinted for the menu bar.
        .icon_templated(Image::from_bytes(include_bytes!("../icons/tray/tray.png"))?)
        .tooltip("Orbit")
        .menu(&menu)
        // macOS opens tray menus on click; on Windows a left click brings the window back.
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            SHOW => show_main(app),
            AGENT => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = crate::windows::open_agent_window(app).await {
                        tracing::warn!(?error, "cannot open the agent window from the tray");
                    }
                });
            }
            QUIT => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if !cfg!(target_os = "macos") {
                    show_main(tray.app_handle());
                }
            }
        })
        .build(app)?;

    app.manage(TrayItems { show, agent, quit });
    Ok(())
}

pub(crate) fn relabel(app: &AppHandle, locale: Locale) {
    let Some(items) = app.try_state::<TrayItems>() else {
        return;
    };
    for (item, label) in [
        (&items.show, SHOW_LABEL),
        (&items.agent, AGENT_LABEL),
        (&items.quit, QUIT_LABEL),
    ] {
        if let Err(error) = item.set_text(tr(locale, label)) {
            tracing::warn!(%error, "cannot relabel the tray menu");
        }
    }
}

fn show_main(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let shown = window
        .show()
        .and_then(|()| window.unminimize())
        .and_then(|()| window.set_focus());
    if let Err(error) = shown {
        tracing::warn!(%error, "cannot bring the main window back");
    }
}
