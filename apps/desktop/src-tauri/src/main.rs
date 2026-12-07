// Hides the extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Err(error) = orbit_desktop_lib::run() {
        tracing::error!("{error:#}");
        std::process::exit(1);
    }
}
