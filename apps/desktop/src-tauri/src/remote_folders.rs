//! Folders on another machine, read over the user's own SSH setup (ADR 0069).

use std::path::Path;
use std::process::{Command, Stdio};

use orbit_git::GitError;
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::error::CommandError;
use crate::git::{self, RepoEntry};

const REMOTE_FOLDERS_SETTING: &str = "remote_folders";
const SSH_PREFIX: &str = "ssh://";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct RemoteFolder {
    /// `ssh://<host><absolute path>`, the form repositories over SSH use (ADR 0043).
    pub id: String,
    pub name: String,
    /// The ssh destination, `:port` included when it isn't 22.
    pub host: String,
    pub path: String,
    /// Its Forges repository id, when the folder is in a git work tree there.
    pub repo: Option<String>,
}

/// The key ssh offers first for a host, and whether the agent (or the macOS keychain) holds it.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct SshKey {
    pub path: String,
    pub loaded: bool,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct RemoteProbe {
    pub folder: RemoteFolder,
    pub key: Option<SshKey>,
}

fn destination(host: &str, port: Option<u16>) -> Result<String, CommandError> {
    let host = host.trim();
    let destination = match port {
        Some(port) if port != 22 => format!("{host}:{port}"),
        _ => host.to_owned(),
    };
    if host.contains(':') || !orbit_git::valid_host(&destination) {
        return Err(CommandError::invalid(
            "Not an SSH host: use an alias from your SSH config, or user@host.",
        ));
    }
    Ok(destination)
}

fn folder_of(host: String, probed: orbit_git::RemoteFolder) -> RemoteFolder {
    let name = probed
        .root
        .rsplit('/')
        .find(|part| !part.is_empty())
        .unwrap_or("/")
        .to_owned();
    RemoteFolder {
        id: format!("{SSH_PREFIX}{host}{}", probed.root),
        name,
        repo: probed
            .repo_root
            .map(|root| format!("{SSH_PREFIX}{host}{root}")),
        host,
        path: probed.root,
    }
}

fn probe_error(error: GitError) -> CommandError {
    match error {
        GitError::Failed { .. } => {
            CommandError::invalid("There's no folder at this path on that host.")
        }
        other => git::git_error(other),
    }
}

async fn probe(
    app: &AppHandle,
    host: &str,
    port: Option<u16>,
    path: String,
) -> Result<RemoteProbe, CommandError> {
    let host = destination(host, port)?;
    let home = app.path().home_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let probed = orbit_git::probe_remote_folder(&host, &path).map_err(probe_error)?;
        let key = home.and_then(|home| key_for(&host, &home));
        Ok(RemoteProbe {
            folder: folder_of(host, probed),
            key,
        })
    })
    .await
    .map_err(CommandError::internal)?
}

/// Connects once and reads the folder, without adding it.
#[tauri::command]
#[specta::specta]
pub async fn test_remote_folder(
    app: AppHandle,
    host: String,
    port: Option<u16>,
    path: String,
) -> Result<RemoteProbe, CommandError> {
    probe(&app, &host, port, path).await
}

/// Adds a folder on an SSH host; one in a git work tree also adds its repository to Forges.
#[tauri::command]
#[specta::specta]
pub async fn add_remote_folder(
    app: AppHandle,
    store: State<'_, Store>,
    host: String,
    port: Option<u16>,
    path: String,
) -> Result<RemoteFolder, CommandError> {
    let folder = probe(&app, &host, port, path).await?.folder;
    let mut folders: Vec<RemoteFolder> = store.setting(REMOTE_FOLDERS_SETTING).await?;
    if folders.iter().any(|known| known.id == folder.id) {
        return Err(CommandError::invalid("This folder is already in Orbit."));
    }
    folders.push(folder.clone());
    store.set_setting(REMOTE_FOLDERS_SETTING, &folders).await?;
    if let Some(repo) = &folder.repo {
        let top = repo
            .rsplit('/')
            .find(|part| !part.is_empty())
            .unwrap_or("/");
        git::remember(
            &store,
            RepoEntry {
                name: format!("{top} · {}", folder.host),
                path: repo.clone(),
            },
        )
        .await?;
    }
    Ok(folder)
}

#[tauri::command]
#[specta::specta]
pub async fn remote_folders(store: State<'_, Store>) -> Result<Vec<RemoteFolder>, CommandError> {
    Ok(store.setting(REMOTE_FOLDERS_SETTING).await?)
}

/// Forgets the folder; nothing on the host changes, and its repository stays in Forges.
#[tauri::command]
#[specta::specta]
pub async fn remove_remote_folder(store: State<'_, Store>, id: String) -> Result<(), CommandError> {
    let mut folders: Vec<RemoteFolder> = store.setting(REMOTE_FOLDERS_SETTING).await?;
    folders.retain(|folder| folder.id != id);
    store.set_setting(REMOTE_FOLDERS_SETTING, &folders).await?;
    Ok(())
}

/// What `ssh -G` resolves for the host, from the user's config and ssh's defaults.
fn key_for(host: &str, home: &Path) -> Option<SshKey> {
    let (name, port) = match host.rsplit_once(':') {
        Some((name, port)) => (name, Some(port)),
        None => (host, None),
    };
    let mut resolve = Command::new("ssh");
    resolve.arg("-G");
    if let Some(port) = port {
        resolve.args(["-p", port]);
    }
    let config = output(resolve.arg("--").arg(name))?;
    let path = identity_files(&config, home)
        .into_iter()
        .find(|path| Path::new(path).is_file())?;
    let public = format!("{path}.pub");
    let fingerprint_of = if Path::new(&public).is_file() {
        &public
    } else {
        &path
    };
    let loaded = output(Command::new("ssh-keygen").args(["-lf", fingerprint_of]))
        .and_then(|line| fingerprint(&line).map(str::to_owned))
        .zip(output(Command::new("ssh-add").arg("-l")))
        .is_some_and(|(key, agent)| agent.lines().any(|line| fingerprint(line) == Some(&key)));
    Some(SshKey { path, loaded })
}

/// `identityfile ~/.ssh/id_ed25519` lines, `~` expanded, in the order ssh tries them.
fn identity_files(config: &str, home: &Path) -> Vec<String> {
    config
        .lines()
        .filter_map(|line| line.strip_prefix("identityfile "))
        .map(|path| match path.strip_prefix("~/") {
            Some(rest) => home.join(rest).to_string_lossy().into_owned(),
            None => path.to_owned(),
        })
        .collect()
}

/// `256 SHA256:abc… me@mac (ED25519)`: the second word.
fn fingerprint(line: &str) -> Option<&str> {
    line.split_whitespace().nth(1)
}

fn output(command: &mut Command) -> Option<String> {
    let output = command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .inspect_err(|error| tracing::debug!(%error, "ssh tool not run"))
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_port_other_than_22_joins_the_host() {
        assert_eq!(
            destination(" dev@box ", Some(2222)).unwrap(),
            "dev@box:2222"
        );
        assert_eq!(destination("dev@box", Some(22)).unwrap(), "dev@box");
        assert_eq!(destination("devbox", None).unwrap(), "devbox");
        assert!(
            destination("dev@box:2222", None).is_err(),
            "the port has its own field"
        );
        assert!(destination("-oProxyCommand=id", None).is_err());
        assert!(destination("devbox", Some(0)).is_err());
    }

    #[test]
    fn a_folder_and_its_repository_get_ssh_ids() {
        let folder = folder_of(
            "dev@box:2222".into(),
            orbit_git::RemoteFolder {
                root: "/srv/orbit-dayz/notes".into(),
                repo_root: Some("/srv/orbit-dayz".into()),
            },
        );
        assert_eq!(folder.id, "ssh://dev@box:2222/srv/orbit-dayz/notes");
        assert_eq!(folder.name, "notes");
        assert_eq!(
            folder.repo.as_deref(),
            Some("ssh://dev@box:2222/srv/orbit-dayz")
        );
        let root = folder_of(
            "box".into(),
            orbit_git::RemoteFolder {
                root: "/".into(),
                repo_root: None,
            },
        );
        assert_eq!((root.id.as_str(), root.name.as_str()), ("ssh://box/", "/"));
    }

    #[test]
    fn identity_files_come_in_order_with_home_expanded() {
        let config = "user dev\nidentityfile ~/.ssh/id_ed25519\nport 22\nidentityfile /keys/work\n";
        assert_eq!(
            identity_files(config, Path::new("/home/ana")),
            ["/home/ana/.ssh/id_ed25519", "/keys/work"]
        );
        assert_eq!(
            fingerprint("256 SHA256:abc ana@mac (ED25519)"),
            Some("SHA256:abc")
        );
    }
}
