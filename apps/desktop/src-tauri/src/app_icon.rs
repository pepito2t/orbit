//! The app icon picked in Settings › Appearance: the Dock and the app switcher on macOS, the
//! window icon elsewhere (ADR 0041). On macOS it is also the bundle's custom icon, so the Dock,
//! Finder and Launchpad keep it while Orbit is closed (ADR 0049); an update replaces the bundle,
//! so the choice is applied at every start.

use orbit_store::Store;
use tauri::AppHandle;

const ICON_KEY: &str = "app_icon";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum AppIconChoice {
    #[default]
    Dark,
    Light,
    Black,
    White,
}

impl AppIconChoice {
    pub(crate) fn parse(code: &str) -> Option<Self> {
        match code {
            "dark" => Some(Self::Dark),
            "light" => Some(Self::Light),
            "black" => Some(Self::Black),
            "white" => Some(Self::White),
            _ => None,
        }
    }

    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Dark => "dark",
            Self::Light => "light",
            Self::Black => "black",
            Self::White => "white",
        }
    }

    fn png(self) -> &'static [u8] {
        match self {
            Self::Dark => include_bytes!("../icons/icon.png"),
            Self::Light => include_bytes!("../icons/app/light.png"),
            Self::Black => include_bytes!("../icons/app/black.png"),
            Self::White => include_bytes!("../icons/app/white.png"),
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

pub(crate) fn show(app: &AppHandle, choice: AppIconChoice) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        app.run_on_main_thread(move || {
            macos::set_dock_icon(choice.png());
            macos::set_bundle_icon(choice);
        })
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
    use std::cell::Cell;
    use std::path::PathBuf;

    use objc2::rc::Retained;
    use objc2::{AllocAnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage, NSWorkspace, NSWorkspaceIconCreationOptions};
    use objc2_foundation::{NSData, NSString};

    use super::AppIconChoice;

    thread_local! {
        /// The custom icon written into the bundle this launch: a settings.json save that keeps
        /// the icon must not rewrite it. Only the main thread touches it.
        static BUNDLE_ICON: Cell<Option<AppIconChoice>> = const { Cell::new(None) };
    }

    fn ns_image(png: &[u8]) -> Option<Retained<NSImage>> {
        let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(png));
        if image.is_none() {
            tracing::warn!("cannot read the app icon image");
        }
        image
    }

    pub(super) fn set_dock_icon(png: &[u8]) {
        let Some(main_thread) = MainThreadMarker::new() else {
            tracing::warn!("the Dock icon can only change on the main thread");
            return;
        };
        let Some(image) = ns_image(png) else {
            return;
        };
        // SAFETY: on the main thread (checked above), with a valid image, never `None`.
        unsafe {
            NSApplication::sharedApplication(main_thread).setApplicationIconImage(Some(&image));
        }
    }

    /// `/…/Orbit.app` when running from a bundle (not under `tauri dev`).
    fn bundle_path() -> Option<PathBuf> {
        let exe = std::env::current_exe().ok()?;
        let bundle = exe.ancestors().nth(3)?;
        (bundle.extension()? == "app").then(|| bundle.to_path_buf())
    }

    /// Finder's custom icon (an `Icon\r` file and a FinderInfo flag in the bundle), which the
    /// code signature leaves out (ADR 0049). The default removes it: the bundle has that icon.
    pub(super) fn set_bundle_icon(choice: AppIconChoice) {
        if BUNDLE_ICON.get() == Some(choice) {
            return;
        }
        let Some(bundle) = bundle_path() else {
            return;
        };
        let default = choice == AppIconChoice::default();
        if default && !bundle.join("Icon\r").exists() {
            BUNDLE_ICON.set(Some(choice));
            return;
        }
        let icon = if default {
            None
        } else {
            ns_image(choice.png())
        };
        if !default && icon.is_none() {
            return;
        }
        let path = NSString::from_str(&bundle.to_string_lossy());
        let written = NSWorkspace::sharedWorkspace().setIcon_forFile_options(
            icon.as_deref(),
            &path,
            NSWorkspaceIconCreationOptions::empty(),
        );
        if written {
            BUNDLE_ICON.set(Some(choice));
        } else {
            // A bundle the user cannot write (owned by root, or run from a translocated copy):
            // the Dock still shows the choice while Orbit runs.
            tracing::warn!(bundle = %bundle.display(), "cannot set the app's icon in Finder");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_round_trip_and_unknown_ones_are_refused() {
        for choice in [
            AppIconChoice::Dark,
            AppIconChoice::Light,
            AppIconChoice::Black,
            AppIconChoice::White,
        ] {
            assert_eq!(AppIconChoice::parse(choice.code()), Some(choice));
        }
        assert_eq!(AppIconChoice::parse("neon"), None);
    }

    #[test]
    fn each_choice_has_a_png() {
        for choice in [
            AppIconChoice::Dark,
            AppIconChoice::Light,
            AppIconChoice::Black,
            AppIconChoice::White,
        ] {
            assert!(choice.png().starts_with(b"\x89PNG"));
        }
    }
}
