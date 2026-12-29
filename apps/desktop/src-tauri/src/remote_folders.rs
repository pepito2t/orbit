//! Folders on another machine, read over the user's own SSH setup (ADRs 0069 and 0070).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use orbit_core::ports::VaultRepository;
use orbit_core::{FileKind, Uuid, Vault};
use orbit_docs::ScannedFile;
use orbit_git::GitError;
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::changes::mark_seen;
use crate::docs::RemoteNote;
use crate::error::CommandError;
use crate::vaults::{FolderScan, VaultWatchers};

/// No file watcher reaches another machine: its folders are read again this often.
const POLL: Duration = Duration::from_secs(30);

const NOT_OVER_SSH: &str =
    "This folder is on a server over SSH: Orbit opens and edits its notes, but can't do this there yet.";

pub(crate) const REMOTE_FOLDERS_SETTING: &str = "remote_folders";
const SSH_PREFIX: &str = "ssh://";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct RemoteFolder {
    /// `ssh://<host><absolute path>` (ADR 0043).
    pub id: String,
    pub name: String,
    /// The ssh destination, `:port` included when it isn't 22.
    pub host: String,
    pub path: String,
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

fn folder_of(host: String, path: String) -> RemoteFolder {
    let name = path
        .rsplit('/')
        .find(|part| !part.is_empty())
        .unwrap_or("/")
        .to_owned();
    RemoteFolder {
        id: format!("{SSH_PREFIX}{host}{path}"),
        name,
        host,
        path,
    }
}

fn ssh_error(error: GitError) -> CommandError {
    match error {
        GitError::Failed { message } => CommandError::invalid(message),
        GitError::Parse(detail) => CommandError::internal(detail),
        GitError::SshAuth => CommandError::invalid(
            "SSH needs a key or an agent for this host: Orbit can't type a password.",
        ),
        GitError::Ssh(detail) => match detail.lines().rev().find(|line| !line.trim().is_empty()) {
            Some(line) => CommandError::invalid(format!(
                "Couldn't reach the host over SSH. ({})",
                line.trim().replace(['(', ')'], "")
            )),
            None => CommandError::invalid("Couldn't reach the host over SSH."),
        },
    }
}

fn probe_error(error: GitError) -> CommandError {
    match error {
        GitError::Failed { message } if message.contains(orbit_git::NO_GNU_FIND) => {
            CommandError::invalid("This server needs GNU find (Linux).")
        }
        GitError::Failed { .. } => {
            CommandError::invalid("There's no folder at this path on that host.")
        }
        other => ssh_error(other),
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
        let root = orbit_git::probe_remote_folder(&host, &path).map_err(probe_error)?;
        let key = home.and_then(|home| key_for(&host, &home));
        Ok(RemoteProbe {
            folder: folder_of(host, root),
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

/// Adds a folder on an SSH host.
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
    if let Some(vault) = mount(&store, &folder).await? {
        poll(&app, vault);
    }
    Ok(folder)
}

#[tauri::command]
#[specta::specta]
pub async fn remote_folders(store: State<'_, Store>) -> Result<Vec<RemoteFolder>, CommandError> {
    Ok(store.setting(REMOTE_FOLDERS_SETTING).await?)
}

/// Forgets the folder; nothing on the host changes.
#[tauri::command]
#[specta::specta]
pub async fn remove_remote_folder(
    store: State<'_, Store>,
    watchers: State<'_, VaultWatchers>,
    id: String,
) -> Result<(), CommandError> {
    forget(&store, &id).await?;
    if let Some(vault) = store
        .vaults()
        .list()
        .await?
        .into_iter()
        .find(|vault| vault.path == id)
    {
        watchers.forget(vault.id);
        store.vaults().remove(vault.id).await?;
        mark_seen(&store).await;
    }
    Ok(())
}

/// Drops the folder from the list mounted at launch.
pub(crate) async fn forget(store: &Store, id: &str) -> Result<(), CommandError> {
    let mut folders: Vec<RemoteFolder> = store.setting(REMOTE_FOLDERS_SETTING).await?;
    folders.retain(|folder| folder.id != id);
    store.set_setting(REMOTE_FOLDERS_SETTING, &folders).await?;
    Ok(())
}

/// The folder as a vault, so its notes are docs like any other (ADR 0070). `None` when it
/// already is one.
async fn mount(store: &Store, folder: &RemoteFolder) -> Result<Option<Vault>, CommandError> {
    if store
        .vaults()
        .list()
        .await?
        .iter()
        .any(|vault| vault.path == folder.id)
    {
        return Ok(None);
    }
    let vault = Vault {
        id: Uuid::now_v7(),
        name: folder.name.clone(),
        path: folder.id.clone(),
        notes: false,
    };
    store.vaults().insert(&vault).await?;
    Ok(Some(vault))
}

/// Folders added before their notes came to Orbit become vaults too.
pub(crate) async fn mount_all(store: &Store) {
    let folders: Vec<RemoteFolder> = match store.setting(REMOTE_FOLDERS_SETTING).await {
        Ok(folders) => folders,
        Err(error) => {
            tracing::warn!(%error, "cannot read the remote folders");
            return;
        }
    };
    for folder in folders {
        if let Err(error) = mount(store, &folder).await {
            tracing::warn!(?error, folder = %folder.id, "remote folder not mounted");
        }
    }
}

/// A vault's folder on this computer; one over SSH is refused, so nothing local is written
/// under a path like `ssh:/host/…`.
pub(crate) fn local_root(vault: &Vault) -> Result<PathBuf, CommandError> {
    match vault.remote() {
        Some(_) => Err(CommandError::invalid(NOT_OVER_SSH)),
        None => Ok(PathBuf::from(&vault.path)),
    }
}

/// Reads a vault over SSH now, then again every `POLL` while watching is on, until the vault
/// is removed. A slow or stuck host only holds its own task.
pub(crate) fn poll(app: &AppHandle, vault: Vault) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        crate::vaults::resync(&app, &store, &vault).await;
        loop {
            tokio::time::sleep(POLL).await;
            match store.vaults().list().await {
                Ok(vaults) if !vaults.iter().any(|known| known.id == vault.id) => break,
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!(%error, "cannot list vaults");
                    continue;
                }
            }
            if crate::vaults::watching(&store).await {
                crate::vaults::resync(&app, &store, &vault).await;
            }
        }
    });
}

/// The folder's files, as a local scan reports them: the changed notes read, the plain files
/// apart, and its subfolders. Nothing is evicted: a file gone from the server is gone.
pub(crate) fn scan(
    host: &str,
    root: &str,
    known_times: &HashMap<String, i64>,
) -> anyhow::Result<(FolderScan, Vec<String>)> {
    let extensions: Vec<&str> = FileKind::ALL.iter().map(|kind| kind.extension()).collect();
    let listing = orbit_git::list_files(host, root, &extensions)?;
    let (scanned, plain): (Vec<ScannedFile>, Vec<ScannedFile>) = listing
        .files
        .into_iter()
        .filter(|file| FileKind::of(&file.rel_path).is_some())
        .map(|file| ScannedFile {
            rel_path: file.rel_path,
            modified_ms: file.modified_ms,
        })
        .partition(|file| FileKind::of(&file.rel_path) == Some(FileKind::Markdown));
    let stale: Vec<&ScannedFile> = scanned
        .iter()
        .filter(|file| known_times.get(&file.rel_path) != Some(&file.modified_ms))
        .collect();
    let paths: Vec<String> = stale.iter().map(|file| file.rel_path.clone()).collect();
    let texts = orbit_git::read_files(host, root, &paths)?;
    let changed = stale
        .into_iter()
        .zip(texts)
        .filter_map(|(file, text)| match text {
            Some(text) => Some((file.clone(), text)),
            None => {
                tracing::warn!(path = %file.rel_path, "remote note skipped");
                None
            }
        })
        .collect();
    Ok(((scanned, changed, HashSet::new(), plain), listing.folders))
}

/// The note's time and text, read on its server.
pub(crate) async fn read_note(note: &RemoteNote) -> Result<(i64, String), CommandError> {
    let (host, root, rel) = (
        note.host.clone(),
        note.root.clone(),
        note.file.rel_path.clone(),
    );
    tauri::async_runtime::spawn_blocking(move || {
        let time = orbit_git::file_time(&host, &root, &rel)?;
        let text = orbit_git::read_files(&host, &root, std::slice::from_ref(&rel))?.pop();
        Ok::<_, GitError>((time, text.flatten()))
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(ssh_error)
    .and_then(|found| match found {
        (Some(time), Some(text)) => Ok((time, text)),
        (None, _) => Err(CommandError::NotFound),
        (Some(_), None) => Err(CommandError::invalid("This note isn't UTF-8 text.")),
    })
}

/// Saves the note on its server, unless it changed there since the editor read it (`expected`).
pub(crate) async fn write_note(
    note: &RemoteNote,
    expected: f64,
    text: String,
) -> Result<i64, CommandError> {
    let (host, root, rel) = (
        note.host.clone(),
        note.root.clone(),
        note.file.rel_path.clone(),
    );
    tauri::async_runtime::spawn_blocking(move || {
        match orbit_git::file_time(&host, &root, &rel)? {
            Some(time) if time as f64 == expected => {}
            _ => return Ok(None),
        }
        orbit_git::write_file(&host, &root, &rel, &text).map(Some)
    })
    .await
    .map_err(CommandError::internal)?
    .map_err(ssh_error)?
    .ok_or(CommandError::Conflict)
}

/// What `ssh -G` resolves for the host, from the user's config and ssh's defaults.
fn key_for(host: &str, home: &Path) -> Option<SshKey> {
    let (name, port) = orbit_git::split_port(host);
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
        .map(
            |path| match path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
                Some(rest) => home.join(rest).to_string_lossy().into_owned(),
                None => path.to_owned(),
            },
        )
        .collect()
}

/// `256 SHA256:abc… me@mac (ED25519)`: the second word.
fn fingerprint(line: &str) -> Option<&str> {
    line.split_whitespace().nth(1)
}

fn output(command: &mut Command) -> Option<String> {
    orbit_git::hide_console(command);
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

/// Host aliases from `~/.ssh/config`, to suggest in the remote folder form.
#[tauri::command]
#[specta::specta]
pub async fn ssh_hosts(app: AppHandle) -> Result<Vec<String>, CommandError> {
    let Ok(home) = app.path().home_dir() else {
        return Ok(Vec::new());
    };
    match tokio::fs::read_to_string(home.join(".ssh").join("config")).await {
        Ok(config) => Ok(ssh_config_hosts(&config)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => {
            tracing::warn!(%error, "couldn't read the SSH config");
            Ok(Vec::new())
        }
    }
}

/// The names of `Host` blocks, without patterns (`*`, `?`, `!`).
// shortcut: `Include`d files are not followed; read them too if users miss their hosts.
fn ssh_config_hosts(config: &str) -> Vec<String> {
    let mut hosts: Vec<String> = Vec::new();
    for line in config.lines() {
        let line = line.split('#').next().unwrap_or_default().trim();
        let Some((keyword, names)) = line.split_once(|c: char| c.is_whitespace() || c == '=')
        else {
            continue;
        };
        if !keyword.eq_ignore_ascii_case("host") {
            continue;
        }
        for name in names
            .trim_start_matches(|c: char| c.is_whitespace() || c == '=')
            .split_whitespace()
        {
            if orbit_git::valid_host(name) && !hosts.iter().any(|known| known == name) {
                hosts.push(name.to_owned());
            }
        }
    }
    hosts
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
    fn a_host_without_gnu_find_is_named() {
        let error = probe_error(GitError::Failed {
            message: orbit_git::NO_GNU_FIND.into(),
        });
        assert!(format!("{error:?}").contains("This server needs GNU find (Linux)."));
    }

    #[test]
    fn a_folder_gets_an_ssh_id() {
        let folder = folder_of("dev@box:2222".into(), "/srv/orbit-dayz/notes".into());
        assert_eq!(folder.id, "ssh://dev@box:2222/srv/orbit-dayz/notes");
        assert_eq!(folder.name, "notes");
        let root = folder_of("box".into(), "/".into());
        assert_eq!((root.id.as_str(), root.name.as_str()), ("ssh://box/", "/"));
    }

    #[test]
    fn a_folder_saved_with_its_repository_still_loads() {
        let saved = r#"{"id":"ssh://box/srv/notes","name":"notes","host":"box","path":"/srv/notes","repo":"ssh://box/srv"}"#;
        let folder: RemoteFolder = serde_json::from_str(saved).unwrap();
        assert_eq!(folder, folder_of("box".into(), "/srv/notes".into()));
    }

    #[test]
    fn ssh_config_hosts_skip_patterns_and_comments() {
        let config = "Host devbox workstation\n  HostName 10.0.0.2\nhost=build@ci # the CI box\nHost *\nHost *.lan !bad gpu?\n# Host hidden\nMatch host x\nHost devbox\n";
        assert_eq!(
            ssh_config_hosts(config),
            ["devbox", "workstation", "build@ci"]
        );
    }

    #[test]
    fn identity_files_come_in_order_with_home_expanded() {
        let config = "user dev\nidentityfile ~/.ssh/id_ed25519\nport 22\nidentityfile /keys/work\n";
        assert_eq!(
            identity_files(config, Path::new("/home/ana")),
            ["/home/ana/.ssh/id_ed25519", "/keys/work"]
        );
        // Windows OpenSSH configs often write the home with a backslash.
        assert_eq!(
            identity_files("identityfile ~\\.ssh\\id_rsa\n", Path::new("/home/ana")),
            ["/home/ana/.ssh\\id_rsa"]
        );
        assert_eq!(
            fingerprint("256 SHA256:abc ana@mac (ED25519)"),
            Some("SHA256:abc")
        );
    }
}
