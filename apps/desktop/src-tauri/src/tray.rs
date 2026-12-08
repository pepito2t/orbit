//! Orbit's icon in the macOS menu bar and the Windows notification area.

use std::sync::Mutex;

use orbit_store::Store;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, Wry};

use crate::error::CommandError;
use crate::notifications::{tr, Locale};

const SHOW: &str = "tray-show";
const AGENT: &str = "tray-agent";
const QUIT: &str = "tray-quit";

const SHOW_LABEL: &str = "Open Orbit";
const AGENT_LABEL: &str = "Open the agent";
const QUIT_LABEL: &str = "Quit Orbit";

const TRAY_ID: &str = "orbit";
const ICON_KEY: &str = "tray_icon";

/// The menu bar icon the user picked in Settings › Appearance.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum TrayIconChoice {
    #[default]
    Tile,
    Mark,
    Filled,
    Core,
    Hidden,
}

impl TrayIconChoice {
    fn parse(code: &str) -> Option<Self> {
        match code {
            "tile" => Some(Self::Tile),
            "mark" => Some(Self::Mark),
            "filled" => Some(Self::Filled),
            "core" => Some(Self::Core),
            "hidden" => Some(Self::Hidden),
            _ => None,
        }
    }

    fn code(self) -> &'static str {
        match self {
            Self::Tile => "tile",
            Self::Mark => "mark",
            Self::Filled => "filled",
            Self::Core => "core",
            Self::Hidden => "hidden",
        }
    }

    /// White on transparent: macOS draws it as a template, tinted for the menu bar.
    /// A hidden icon keeps the tile image, ready for when it shows again.
    /// `dot`: the variant marked with a dot, while something is unread.
    fn image(self, dot: bool) -> tauri::Result<Image<'static>> {
        Image::from_bytes(match (self, dot) {
            (Self::Tile | Self::Hidden, false) => include_bytes!("../icons/tray/tile.png"),
            (Self::Tile | Self::Hidden, true) => include_bytes!("../icons/tray/tile-dot.png"),
            (Self::Mark, false) => include_bytes!("../icons/tray/mark.png"),
            (Self::Mark, true) => include_bytes!("../icons/tray/mark-dot.png"),
            (Self::Filled, false) => include_bytes!("../icons/tray/filled.png"),
            (Self::Filled, true) => include_bytes!("../icons/tray/filled-dot.png"),
            (Self::Core, false) => include_bytes!("../icons/tray/core.png"),
            (Self::Core, true) => include_bytes!("../icons/tray/core-dot.png"),
        })
    }
}

pub(crate) async fn stored_icon(store: &Store) -> TrayIconChoice {
    match store.setting::<String>(ICON_KEY).await {
        Ok(code) => TrayIconChoice::parse(&code).unwrap_or_default(),
        Err(error) => {
            tracing::warn!(%error, "cannot read the menu bar icon");
            TrayIconChoice::default()
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn tray_icon(store: State<'_, Store>) -> Result<String, CommandError> {
    Ok(stored_icon(&store).await.code().to_owned())
}

#[tauri::command]
#[specta::specta]
pub async fn set_tray_icon(
    app: AppHandle,
    store: State<'_, Store>,
    icon: String,
) -> Result<(), CommandError> {
    let Some(choice) = TrayIconChoice::parse(&icon) else {
        return Err(CommandError::invalid("Unknown menu bar icon."));
    };
    store.set_setting(ICON_KEY, &icon).await?;
    show_icon(&app, choice).map_err(|error| {
        tracing::warn!(%error, "cannot change the menu bar icon");
        CommandError::invalid("Couldn't change the menu bar icon.")
    })
}

/// The icon shown now and whether it carries the unread dot.
static SHOWN: Mutex<(TrayIconChoice, bool)> = Mutex::new((TrayIconChoice::Tile, false));

fn show_icon(app: &AppHandle, choice: TrayIconChoice) -> tauri::Result<()> {
    let dot = match SHOWN.lock() {
        Ok(mut shown) => {
            shown.0 = choice;
            shown.1
        }
        Err(_) => false,
    };
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return Ok(());
    };
    tray.set_icon_templated(Some(choice.image(dot)?))?;
    tray.set_visible(choice != TrayIconChoice::Hidden)
}

/// Adds or removes the unread dot on the menu bar icon.
pub(crate) fn set_dot(app: &AppHandle, dot: bool) {
    let choice = match SHOWN.lock() {
        Ok(mut shown) if shown.1 != dot => {
            shown.1 = dot;
            shown.0
        }
        _ => return,
    };
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    if let Err(error) = choice
        .image(dot)
        .and_then(|image| tray.set_icon_templated(Some(image)))
    {
        tracing::warn!(%error, "cannot mark the menu bar icon");
    }
}

/// The menu entries, kept to relabel them when the language changes.
pub(crate) struct TrayItems {
    show: MenuItem<Wry>,
    agent: MenuItem<Wry>,
    quit: MenuItem<Wry>,
}

pub(crate) fn create(app: &AppHandle, choice: TrayIconChoice) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, SHOW, SHOW_LABEL, true, None::<&str>)?;
    let agent = MenuItem::with_id(app, AGENT, AGENT_LABEL, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT, QUIT_LABEL, true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&show, &agent, &separator, &quit])?;

    if let Ok(mut shown) = SHOWN.lock() {
        shown.0 = choice;
    }
    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon_templated(choice.image(false)?)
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
    if choice == TrayIconChoice::Hidden {
        tray.set_visible(false)?;
    }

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

pub(crate) fn show_main(app: &AppHandle) {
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

#[cfg(test)]
mod tests {
    use super::TrayIconChoice;

    #[test]
    fn parses_only_known_icons_and_round_trips() {
        for code in ["tile", "mark", "filled", "core", "hidden"] {
            let choice = TrayIconChoice::parse(code);
            assert_eq!(choice.map(TrayIconChoice::code), Some(code));
        }
        for unknown in ["", "Tile", "tray", "../tile.png"] {
            assert_eq!(TrayIconChoice::parse(unknown), None);
        }
        assert_eq!(TrayIconChoice::default(), TrayIconChoice::Tile);
    }
}
