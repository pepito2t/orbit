use std::path::Path;

/// The app's own clients, read with `option_env!` (see docs/RELEASING.md).
const CLIENT_KEYS: [&str; 8] = [
    "ORBIT_GITHUB_CLIENT_ID",
    "ORBIT_GITLAB_CLIENT_ID",
    "ORBIT_GOOGLE_CLIENT_ID",
    "ORBIT_GOOGLE_CLIENT_SECRET",
    "ORBIT_MICROSOFT_CLIENT_ID",
    "ORBIT_TELEGRAM_API_ID",
    "ORBIT_TELEGRAM_API_HASH",
    "ORBIT_TRELLO_API_KEY",
];

fn main() {
    load_dotenv(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../.env"));
    tauri_build::build();
}

/// Dev builds take the clients from the repository's `.env` (ignored by Git); a variable set in
/// the environment, as release builds do, wins.
fn load_dotenv(path: &Path) {
    for key in CLIENT_KEYS {
        println!("cargo:rerun-if-env-changed={key}");
    }
    println!("cargo:rerun-if-changed={}", path.display());
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    for line in text.lines() {
        let Some((key, value)) = line.trim().split_once('=') else {
            continue;
        };
        let key = key.trim().trim_start_matches("export ").trim();
        let value = value.trim().trim_matches(|c| c == '"' || c == '\'');
        if CLIENT_KEYS.contains(&key) && std::env::var_os(key).is_none() {
            println!("cargo:rustc-env={key}={value}");
        }
    }
}
