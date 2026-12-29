// Hides the extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|arg| arg == "--mcp") {
        std::process::exit(orbit_desktop_lib::run_mcp(&args));
    }
    if let Err(error) = orbit_desktop_lib::run() {
        tracing::error!("{error:#}");
        std::process::exit(1);
    }
}
