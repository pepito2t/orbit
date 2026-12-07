//! Files and folders the user dropped on the window (or picked in a dialog). Commands that
//! take a path accept only these, so the UI can never make the app read an arbitrary file.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::error::CommandError;

const KEEP: Duration = Duration::from_secs(10 * 60);

#[derive(Default)]
pub struct DroppedPaths(Mutex<Vec<(PathBuf, Instant)>>);

impl DroppedPaths {
    pub fn remember(&self, paths: &[PathBuf]) {
        if let Ok(mut known) = self.0.lock() {
            let now = Instant::now();
            known.retain(|(_, at)| now.duration_since(*at) < KEEP);
            known.extend(paths.iter().map(|path| (path.clone(), now)));
        }
    }

    /// The path, if the user handed it to Orbit in the last minutes.
    pub fn allowed(&self, path: &str) -> Result<PathBuf, CommandError> {
        let wanted = Path::new(path);
        let known = self
            .0
            .lock()
            .map_err(|_| CommandError::internal("dropped paths poisoned"))?;
        known
            .iter()
            .find(|(known, at)| known == wanted && at.elapsed() < KEEP)
            .map(|(known, _)| known.clone())
            .ok_or_else(|| CommandError::invalid("Dépose le fichier à nouveau."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_paths_the_user_handed_over_are_accepted() {
        let dropped = DroppedPaths::default();
        dropped.remember(&[PathBuf::from("/Users/me/notes")]);
        assert!(dropped.allowed("/Users/me/notes").is_ok());
        assert!(dropped.allowed("/etc/passwd").is_err());
        assert!(dropped.allowed("/Users/me/notes/../../.ssh").is_err());
    }
}
