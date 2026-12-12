//! Orbit's icon in the macOS menu bar and the Windows notification area.

use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use orbit_store::Store;
use serde::Deserialize;
use tauri::async_runtime::JoinHandle;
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

const TRAY_ID: &str = "orbit";
const ICON_KEY: &str = "tray_icon";

/// The menu bar icon picked in Settings › Appearance (`appearance.menuBarIcon`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum TrayIconChoice {
    #[default]
    Mark,
    Hidden,
}

impl TrayIconChoice {
    pub(crate) fn parse(code: &str) -> Option<Self> {
        match code {
            // "tile", "filled" and "core" were dropped: users who picked them get the mark.
            "tile" | "filled" | "core" | "mark" => Some(Self::Mark),
            "hidden" => Some(Self::Hidden),
            _ => None,
        }
    }

    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Mark => "mark",
            Self::Hidden => "hidden",
        }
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

/// What waits, by priority: a meeting, then mail, then Telegram, then anything else.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Attention {
    Meeting,
    Mail,
    Telegram,
    Other,
}

impl Attention {
    fn color(self) -> [u8; 3] {
        match self {
            Self::Meeting => [0xf2, 0xc2, 0x30],
            Self::Mail => [0xef, 0x44, 0x44],
            Self::Telegram => [0x3b, 0x82, 0xf6],
            Self::Other => [0x22, 0xc5, 0x5e],
        }
    }
}

const MARK_PNG: &[u8] = include_bytes!("../icons/tray/mark.png");
/// Rings of the colored icon: mid-grey reads on light and dark bars and panels alike.
const RING_GREY: [u8; 3] = [0x8e, 0x8e, 0x96];
/// The core's radius, in pixels of the 44px mark (the inner ring starts at 7).
const CORE_RADIUS: f32 = 5.9;
const DIM_ALPHA_PERCENT: u16 = 35;
const BLINK_EVERY: Duration = Duration::from_secs(1);

/// The mark with a colored core and grey rings; `bright: false` is the dim half of the blink.
fn tint(rgba: &[u8], width: u32, color: [u8; 3], bright: bool) -> Vec<u8> {
    let centre = (width as f32 - 1.0) / 2.0;
    let mut out = rgba.to_vec();
    for (index, pixel) in out.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = ((index as u32 % width) as f32, (index as u32 / width) as f32);
        let core = (x - centre).hypot(y - centre) <= CORE_RADIUS;
        pixel[..3].copy_from_slice(if core { &color } else { &RING_GREY });
        if core && !bright {
            pixel[3] = (u16::from(pixel[3]) * DIM_ALPHA_PERCENT / 100) as u8;
        }
    }
    out
}

struct Look {
    choice: TrayIconChoice,
    attention: Option<Attention>,
    animate: bool,
    bright: bool,
}

impl Look {
    fn blinks(&self) -> bool {
        self.animate && self.attention.is_some() && self.choice != TrayIconChoice::Hidden
    }
}

/// The tray's current look, and the one timer that blinks it while something waits.
pub(crate) struct TrayState {
    look: Mutex<Look>,
    blink: Mutex<Option<JoinHandle<()>>>,
}

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn render(app: &AppHandle) -> tauri::Result<()> {
    let (Some(tray), Some(state)) = (app.tray_by_id(TRAY_ID), app.try_state::<TrayState>()) else {
        return Ok(());
    };
    let (choice, attention, bright) = {
        let look = locked(&state.look);
        (look.choice, look.attention, look.bright)
    };
    let mark = Image::from_bytes(MARK_PNG)?;
    match attention {
        // White on transparent: macOS draws it as a template, tinted for the menu bar.
        None => {
            tray.set_icon_templated(Some(mark))?;
        }
        Some(attention) => {
            let rgba = tint(mark.rgba(), mark.width(), attention.color(), bright);
            let colored = Image::new_owned(rgba, mark.width(), mark.height());
            // `set_icon_templated` has no way to switch the template flag off again.
            #[allow(deprecated)]
            tray.set_icon_as_template(false)?;
            tray.set_icon(Some(colored))?;
        }
    }
    tray.set_visible(choice != TrayIconChoice::Hidden)
}

/// Starts or stops the blink so that exactly one timer runs while it is wanted.
fn sync_blink(app: &AppHandle) {
    let Some(state) = app.try_state::<TrayState>() else {
        return;
    };
    let wanted = locked(&state.look).blinks();
    let mut blink = locked(&state.blink);
    match (wanted, blink.is_some()) {
        (true, false) => {
            let app = app.clone();
            *blink = Some(tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(BLINK_EVERY).await;
                    if let Some(state) = app.try_state::<TrayState>() {
                        let mut look = locked(&state.look);
                        look.bright = !look.bright;
                    }
                    if let Err(error) = render(&app) {
                        tracing::warn!(%error, "cannot blink the menu bar icon");
                    }
                }
            }));
        }
        (false, true) => {
            if let Some(handle) = blink.take() {
                handle.abort();
            }
            locked(&state.look).bright = true;
        }
        _ => {}
    }
}

fn update(app: &AppHandle, change: impl FnOnce(&mut Look)) -> tauri::Result<()> {
    let Some(state) = app.try_state::<TrayState>() else {
        return Ok(());
    };
    change(&mut locked(&state.look));
    sync_blink(app);
    render(app)
}

pub(crate) fn show_icon(app: &AppHandle, choice: TrayIconChoice) -> tauri::Result<()> {
    update(app, |look| look.choice = choice)
}

/// Colors the icon's core by what waits (`None`: back to the monochrome mark). `animate` is
/// false under Reduce motion: the core stays colored without blinking.
#[tauri::command]
#[specta::specta]
pub fn set_tray_attention(app: AppHandle, attention: Option<Attention>, animate: bool) {
    let changed = update(&app, |look| {
        look.attention = attention;
        look.animate = animate;
    });
    if let Err(error) = changed {
        tracing::warn!(%error, "cannot color the menu bar icon");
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

    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon_templated(Image::from_bytes(MARK_PNG)?)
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

    app.manage(TrayState {
        look: Mutex::new(Look {
            choice,
            attention: None,
            animate: false,
            bright: true,
        }),
        blink: Mutex::new(None),
    });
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
    use super::{tint, Attention, TrayIconChoice, RING_GREY};

    #[test]
    fn the_core_takes_the_color_and_the_rings_stay_grey() {
        let width = 15;
        let opaque_white = vec![255; (width * width * 4) as usize];
        let color = Attention::Mail.color();
        let at = |image: &[u8], x: usize, y: usize| {
            let start = (y * width as usize + x) * 4;
            image[start..start + 4].to_vec()
        };
        let bright = tint(&opaque_white, width, color, true);
        assert_eq!(at(&bright, 7, 7), [color[0], color[1], color[2], 255]);
        assert_eq!(
            at(&bright, 0, 0),
            [RING_GREY[0], RING_GREY[1], RING_GREY[2], 255]
        );
        let dim = tint(&opaque_white, width, color, false);
        assert!(at(&dim, 7, 7)[3] < 255);
        assert_eq!(at(&dim, 0, 0)[3], 255);
    }

    #[test]
    fn parses_only_known_icons_and_round_trips() {
        for code in ["mark", "hidden"] {
            let choice = TrayIconChoice::parse(code);
            assert_eq!(choice.map(TrayIconChoice::code), Some(code));
        }
        for unknown in ["", "Tile", "tray", "../tile.png"] {
            assert_eq!(TrayIconChoice::parse(unknown), None);
        }
        assert_eq!(TrayIconChoice::parse("tile"), Some(TrayIconChoice::Mark));
        assert_eq!(TrayIconChoice::parse("filled"), Some(TrayIconChoice::Mark));
        assert_eq!(TrayIconChoice::parse("core"), Some(TrayIconChoice::Mark));
        assert_eq!(TrayIconChoice::default(), TrayIconChoice::Mark);
    }
}
