//! The app icon picked in Settings › Appearance: the Dock and the app switcher on macOS, the
//! window icon elsewhere. macOS shows the bundle's icon again while Orbit is closed, so the
//! choice is applied at every start (ADR 0041).

use orbit_store::Store;
use tauri::{AppHandle, State};

use crate::error::CommandError;

const ICON_KEY: &str = "app_icon";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum AppIconChoice {
    #[default]
    Dark,
    Light,
}

impl AppIconChoice {
    fn parse(code: &str) -> Option<Self> {
        match code {
            "dark" => Some(Self::Dark),
            "light" => Some(Self::Light),
            _ => None,
        }
    }

    fn code(self) -> &'static str {
        match self {
            Self::Dark => "dark",
            Self::Light => "light",
        }
    }

    fn png(self) -> &'static [u8] {
        match self {
            Self::Dark => include_bytes!("../icons/icon.png"),
            Self::Light => include_bytes!("../icons/app/light.png"),
        }
    }
}

pub(crate) async fn stored_icon(store: &Store) -> AppIconChoice {
    match store.setting::<String>(ICON_KEY).await {
        Ok(code) => AppIconChoice::parse(&code).unwrap_or_default(),
        Err(error) => {
            tracing::warn!(%error, "cannot read the app icon");
            AppIconChoice::default()
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn app_icon(store: State<'_, Store>) -> Result<String, CommandError> {
    Ok(stored_icon(&store).await.code().to_owned())
}

#[tauri::command]
#[specta::specta]
pub async fn set_app_icon(
    app: AppHandle,
    store: State<'_, Store>,
    icon: String,
) -> Result<(), CommandError> {
    let Some(choice) = AppIconChoice::parse(&icon) else {
        return Err(CommandError::invalid("Unknown app icon."));
    };
    store.set_setting(ICON_KEY, &icon).await?;
    show(&app, choice).map_err(|error| {
        tracing::warn!(%error, "cannot change the app icon");
        CommandError::invalid("Couldn't change the app icon.")
    })
}

/// The bundle already carries the dark icon: only another choice needs work at start.
pub(crate) fn show(app: &AppHandle, choice: AppIconChoice) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let png = choice.png();
        app.run_on_main_thread(move || macos::set_dock_icon(png))
    }
    #[cfg(not(target_os = "macos"))]
    {
        use tauri::Manager;
        match app.get_window("main") {
            Some(window) => window.set_icon(tauri::image::Image::from_bytes(choice.png())?),
            None => Ok(()),
        }
    }
}

/// The only `unsafe` in Orbit (ADR 0041): AppKit's setter, which objc2 cannot prove safe.
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos {
    use objc2::{AllocAnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    pub(super) fn set_dock_icon(png: &[u8]) {
        let Some(main_thread) = MainThreadMarker::new() else {
            tracing::warn!("the Dock icon can only change on the main thread");
            return;
        };
        let Some(image) = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(png)) else {
            tracing::warn!("cannot read the app icon image");
            return;
        };
        // SAFETY: on the main thread (checked above), with a valid image, never `None`.
        unsafe {
            NSApplication::sharedApplication(main_thread).setApplicationIconImage(Some(&image));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_round_trip_and_unknown_ones_are_refused() {
        for choice in [AppIconChoice::Dark, AppIconChoice::Light] {
            assert_eq!(AppIconChoice::parse(choice.code()), Some(choice));
        }
        assert_eq!(AppIconChoice::parse("neon"), None);
    }

    #[test]
    fn each_choice_has_a_png() {
        for choice in [AppIconChoice::Dark, AppIconChoice::Light] {
            assert!(choice.png().starts_with(b"\x89PNG"));
        }
    }
}
