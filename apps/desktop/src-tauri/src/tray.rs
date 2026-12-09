//! Orbit's icon in the macOS menu bar and the Windows notification area.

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
    Mark,
    Filled,
    Core,
    Hidden,
}

impl TrayIconChoice {
    fn parse(code: &str) -> Option<Self> {
        match code {
            // "tile", the framed icon, was dropped: users who picked it get the mark.
            "tile" | "mark" => Some(Self::Mark),
            "filled" => Some(Self::Filled),
            "core" => Some(Self::Core),
            "hidden" => Some(Self::Hidden),
            _ => None,
        }
    }

    fn code(self) -> &'static str {
        match self {
            Self::Mark => "mark",
            Self::Filled => "filled",
            Self::Core => "core",
            Self::Hidden => "hidden",
        }
    }

    /// White on transparent: macOS draws it as a template, tinted for the menu bar.
    /// A hidden icon keeps the mark image, ready for when it shows again.
    fn image(self) -> tauri::Result<Image<'static>> {
        Image::from_bytes(match self {
            Self::Mark | Self::Hidden => include_bytes!("../icons/tray/mark.png"),
            Self::Filled => include_bytes!("../icons/tray/filled.png"),
            Self::Core => include_bytes!("../icons/tray/core.png"),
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

fn show_icon(app: &AppHandle, choice: TrayIconChoice) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return Ok(());
    };
    tray.set_icon_templated(Some(choice.image()?))?;
    tray.set_visible(choice != TrayIconChoice::Hidden)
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

    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon_templated(choice.image()?)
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
    let Some(window) = app.get_window("main") else {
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
        for code in ["mark", "filled", "core", "hidden"] {
            let choice = TrayIconChoice::parse(code);
            assert_eq!(choice.map(TrayIconChoice::code), Some(code));
        }
        for unknown in ["", "Tile", "tray", "../tile.png"] {
            assert_eq!(TrayIconChoice::parse(unknown), None);
        }
        assert_eq!(TrayIconChoice::parse("tile"), Some(TrayIconChoice::Mark));
        assert_eq!(TrayIconChoice::default(), TrayIconChoice::Mark);
    }
}
