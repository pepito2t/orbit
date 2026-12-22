//! Vault notes against an in-memory stand-in for `orbit-server`: same push and pull rules
//! (versioned changes, at most `MAX_CHANGES` per push, paged pulls), no Postgres needed.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use orbit_store::Store;
use orbit_sync::{sync_once, Session, SyncClient, SyncError, VaultDir, VAULT_NOTE};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Default)]
struct Server {
    /// `{entity, key, data, seq}`, in `seq` order.
    records: Vec<Value>,
    batch_sizes: Vec<usize>,
    /// Entity pulls starting at or past this sequence number fail.
    fail_pulls_from: Option<i64>,
    entity_pulls: usize,
}

type Shared = Arc<Mutex<Server>>;

async fn push(State(server): State<Shared>, Json(body): Json<Value>) -> (StatusCode, Json<Value>) {
    let changes = body["changes"].as_array().cloned().unwrap_or_default();
    let mut server = server.lock().unwrap();
    server.batch_sizes.push(changes.len());
    if changes.len() > orbit_server::MAX_CHANGES {
        return (StatusCode::BAD_REQUEST, Json(json!({})));
    }
    let mut results = Vec::new();
    for change in changes {
        let current = server.records.iter().position(|record| {
            record["entity"] == change["entity"] && record["key"] == change["key"]
        });
        let current_seq = current.map_or(0, |at| server.records[at]["seq"].as_i64().unwrap());
        if change["base_seq"].as_i64() != Some(current_seq) {
            let record = current.map(|at| server.records[at].clone());
            results.push(json!({ "status": "conflict", "record": record }));
            continue;
        }
        let seq = server
            .records
            .last()
            .map_or(0, |last| last["seq"].as_i64().unwrap())
            + 1;
        let record = json!({
            "entity": change["entity"], "key": change["key"], "data": change["fields"], "seq": seq
        });
        if let Some(at) = current {
            server.records.remove(at);
        }
        server.records.push(record.clone());
        results.push(json!({ "status": "ok", "record": record }));
    }
    (StatusCode::OK, Json(json!({ "results": results })))
}

#[derive(Deserialize)]
struct PullQuery {
    since: i64,
    limit: usize,
    entity: Option<String>,
}

async fn pull(
    State(server): State<Shared>,
    Query(query): Query<PullQuery>,
) -> (StatusCode, Json<Value>) {
    let mut server = server.lock().unwrap();
    server.entity_pulls += usize::from(query.entity.is_some());
    if query.entity.is_some()
        && server
            .fail_pulls_from
            .is_some_and(|from| query.since >= from)
    {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({})));
    }
    let matching: Vec<Value> = server
        .records
        .iter()
        .filter(|record| record["seq"].as_i64().unwrap() > query.since)
        .filter(|record| {
            query
                .entity
                .as_deref()
                .is_none_or(|entity| record["entity"] == entity)
        })
        .cloned()
        .collect();
    let page: Vec<Value> = matching.iter().take(query.limit).cloned().collect();
    let more = matching.len() > page.len();
    (
        StatusCode::OK,
        Json(json!({ "records": page, "more": more })),
    )
}

async fn start() -> (SyncClient, Shared) {
    let server = Shared::default();
    let router = Router::new()
        .route("/sync/push", post(push))
        .route("/sync/pull", get(pull))
        .with_state(server.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (
        SyncClient::new(&format!("http://{address}")).unwrap(),
        server,
    )
}

fn session() -> Session {
    Session {
        instance: "test".into(),
        access_token: "access".into(),
        expires_at: time::OffsetDateTime::now_utc() + time::Duration::hours(1),
        refresh_token: "refresh".into(),
        user: serde_json::from_value(json!({ "id": "u", "github_id": 1, "login": "me" })).unwrap(),
    }
}

fn vault(name: &str) -> VaultDir {
    let root =
        std::env::temp_dir().join(format!("orbit-vault-sync-{}", orbit_core::Uuid::now_v7()));
    std::fs::create_dir_all(&root).unwrap();
    VaultDir {
        name: name.into(),
        root,
        kinds: orbit_core::FileKind::ALL.to_vec(),
    }
}

fn write(root: &Path, path: &str, text: &str) {
    let full = root.join(path);
    std::fs::create_dir_all(full.parent().unwrap()).unwrap();
    std::fs::write(full, text).unwrap();
}

fn key(vault: &str, path: &str) -> String {
    serde_json::to_string(&(vault, path)).unwrap()
}

/// The server's copy of a note: `Some(None)` once deleted.
fn on_server(server: &Shared, vault: &str, path: &str) -> Option<Option<String>> {
    let key = key(vault, path);
    server
        .lock()
        .unwrap()
        .records
        .iter()
        .find(|record| record["key"] == key.as_str())
        .map(|record| record["data"]["markdown"].as_str().map(str::to_owned))
}

fn markdown_files(root: &Path) -> usize {
    let mut count = 0;
    let mut pending: Vec<PathBuf> = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|ext| ext == "md") {
                count += 1;
            }
        }
    }
    count
}

async fn sync(store: &Store, client: &SyncClient, vaults: &[VaultDir]) {
    sync_once(store, client, &session(), vaults).await.unwrap();
}

#[tokio::test]
async fn more_notes_than_one_push_takes_are_sent_in_several() {
    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let notes = vault("Notes");
    for n in 0..501 {
        write(&notes.root, &format!("Note {n}.md"), "x");
    }
    sync(&store, &client, std::slice::from_ref(&notes)).await;
    let server = server.lock().unwrap();
    assert_eq!(server.records.len(), 501);
    assert!(
        server
            .batch_sizes
            .iter()
            .all(|size| *size <= orbit_server::MAX_CHANGES),
        "{:?}",
        server.batch_sizes
    );
}

#[tokio::test]
async fn a_folder_syncs_only_its_file_kinds_both_ways() {
    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let mut notes = vault("orbit/notes");
    notes.kinds = orbit_core::FileKind::PLAIN.to_vec();
    write(&notes.root, "Projets/Tâches.base", "views: []");
    write(&notes.root, "Plan.md", "a doc: synced as a block");
    sync(&store, &client, std::slice::from_ref(&notes)).await;
    assert_eq!(
        on_server(&server, "orbit/notes", "Projets/Tâches.base"),
        Some(Some("views: []".into()))
    );
    assert_eq!(on_server(&server, "orbit/notes", "Plan.md"), None);

    let other = Store::in_memory().await.unwrap();
    let mut elsewhere = vault("orbit/notes");
    elsewhere.kinds = notes.kinds.clone();
    {
        let mut server = server.lock().unwrap();
        server.records.push(json!({
            "entity": VAULT_NOTE, "key": key("orbit/notes", "Intrus.md"),
            "data": { "markdown": "never written" }, "seq": 1000
        }));
    }
    sync(&other, &client, std::slice::from_ref(&elsewhere)).await;
    assert_eq!(
        std::fs::read_to_string(elsewhere.root.join("Projets/Tâches.base")).unwrap(),
        "views: []"
    );
    assert!(!elsewhere.root.join("Intrus.md").exists());
}

#[tokio::test]
async fn an_interrupted_first_pull_resumes_on_the_next_sync() {
    let (client, server) = start().await;
    {
        let mut server = server.lock().unwrap();
        for n in 1..=600 {
            server.records.push(json!({
                "entity": VAULT_NOTE, "key": key("Notes", &format!("Note {n}.md")),
                "data": { "markdown": format!("note {n}") }, "seq": n
            }));
        }
    }
    let store = Store::in_memory().await.unwrap();
    // Synced before the vault was mounted here: the cursor is already past its notes.
    sync(&store, &client, &[]).await;
    let notes = vault("Notes");
    server.lock().unwrap().fail_pulls_from = Some(1);
    let interrupted = sync_once(&store, &client, &session(), std::slice::from_ref(&notes)).await;
    assert!(matches!(interrupted, Err(SyncError::Network(_))));
    assert_eq!(markdown_files(&notes.root), 500, "the first page arrived");

    server.lock().unwrap().fail_pulls_from = None;
    sync(&store, &client, std::slice::from_ref(&notes)).await;
    assert_eq!(markdown_files(&notes.root), 600);
}

#[tokio::test]
async fn a_note_evicted_by_icloud_is_not_deleted_elsewhere() {
    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let notes = vault("Notes");
    write(&notes.root, "Plan.md", "plan");
    write(&notes.root, "Projets/Idées.md", "idées");
    write(&notes.root, "Other.md", "other");
    sync(&store, &client, std::slice::from_ref(&notes)).await;

    std::fs::rename(
        notes.root.join("Plan.md"),
        notes.root.join(".Plan.md.icloud"),
    )
    .unwrap();
    std::fs::rename(
        notes.root.join("Projets/Idées.md"),
        notes.root.join("Projets/.Idées.md.icloud"),
    )
    .unwrap();
    sync(&store, &client, std::slice::from_ref(&notes)).await;
    assert_eq!(
        on_server(&server, "Notes", "Plan.md"),
        Some(Some("plan".into()))
    );
    assert_eq!(
        on_server(&server, "Notes", "Projets/Idées.md"),
        Some(Some("idées".into()))
    );
}

#[tokio::test]
async fn a_remote_edit_to_an_evicted_note_waits_for_its_download() {
    let (client, server) = start().await;
    let (here, there) = (
        Store::in_memory().await.unwrap(),
        Store::in_memory().await.unwrap(),
    );
    let (notes, elsewhere) = (vault("Notes"), vault("Notes"));
    write(&notes.root, "Plan.md", "v1");
    sync(&here, &client, std::slice::from_ref(&notes)).await;
    sync(&there, &client, std::slice::from_ref(&elsewhere)).await;

    let (local, placeholder) = (
        elsewhere.root.join("Plan.md"),
        elsewhere.root.join(".Plan.md.icloud"),
    );
    std::fs::rename(&local, &placeholder).unwrap();
    write(&notes.root, "Plan.md", "v2");
    sync(&here, &client, std::slice::from_ref(&notes)).await;
    sync(&there, &client, std::slice::from_ref(&elsewhere)).await;
    assert!(!elsewhere.root.join("Plan (conflict).md").exists());

    std::fs::rename(&placeholder, &local).unwrap();
    sync(&there, &client, std::slice::from_ref(&elsewhere)).await;
    assert_eq!(std::fs::read_to_string(&local).unwrap(), "v2");
    assert_eq!(
        on_server(&server, "Notes", "Plan.md"),
        Some(Some("v2".into()))
    );
}

#[tokio::test]
async fn an_emptied_vault_folder_deletes_nothing_but_one_delete_goes_through() {
    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let notes = vault("Notes");
    for name in ["A.md", "B.md", "C.md"] {
        write(&notes.root, name, name);
    }
    sync(&store, &client, std::slice::from_ref(&notes)).await;

    std::fs::remove_file(notes.root.join("A.md")).unwrap();
    sync(&store, &client, std::slice::from_ref(&notes)).await;
    assert_eq!(
        on_server(&server, "Notes", "A.md"),
        Some(None),
        "a deliberate delete"
    );

    for name in ["B.md", "C.md"] {
        std::fs::remove_file(notes.root.join(name)).unwrap();
    }
    sync(&store, &client, std::slice::from_ref(&notes)).await;
    assert_eq!(
        on_server(&server, "Notes", "B.md"),
        Some(Some("B.md".into()))
    );
    assert_eq!(
        on_server(&server, "Notes", "C.md"),
        Some(Some("C.md".into()))
    );
}

#[tokio::test]
async fn a_missing_vault_folder_is_skipped_and_the_rest_syncs() {
    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let gone = vault("Gone");
    std::fs::remove_dir_all(&gone.root).unwrap();
    let notes = vault("Notes");
    write(&notes.root, "Plan.md", "plan");
    sync(&store, &client, &[gone, notes]).await;
    assert_eq!(
        on_server(&server, "Notes", "Plan.md"),
        Some(Some("plan".into()))
    );
}

#[tokio::test]
async fn a_missing_vault_folder_is_not_pulled_again_every_round() {
    let (client, server) = start().await;
    server.lock().unwrap().records.push(json!({
        "entity": VAULT_NOTE, "key": key("Gone", "Plan.md"),
        "data": { "markdown": "plan" }, "seq": 1
    }));
    let store = Store::in_memory().await.unwrap();
    let gone = vault("Gone");
    std::fs::remove_dir_all(&gone.root).unwrap();
    sync(&store, &client, std::slice::from_ref(&gone)).await;
    sync(&store, &client, std::slice::from_ref(&gone)).await;
    assert_eq!(server.lock().unwrap().entity_pulls, 0);
}

#[tokio::test]
async fn an_unreadable_note_is_skipped_and_the_rest_syncs() {
    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let notes = vault("Notes");
    std::fs::write(notes.root.join("Binary.md"), [0xff, 0xfe, 0x00, 0x80]).unwrap();
    write(&notes.root, "Plan.md", "plan");
    sync(&store, &client, std::slice::from_ref(&notes)).await;
    assert_eq!(
        on_server(&server, "Notes", "Plan.md"),
        Some(Some("plan".into()))
    );
    assert_eq!(on_server(&server, "Notes", "Binary.md"), None);

    // A change from elsewhere to the unreadable note: kept here, theirs beside it.
    {
        let mut server = server.lock().unwrap();
        let seq = server.records.last().unwrap()["seq"].as_i64().unwrap() + 1;
        server.records.push(json!({
            "entity": VAULT_NOTE, "key": key("Notes", "Binary.md"),
            "data": { "markdown": "theirs" }, "seq": seq
        }));
    }
    sync(&store, &client, std::slice::from_ref(&notes)).await;
    assert_eq!(
        std::fs::read(notes.root.join("Binary.md")).unwrap(),
        [0xff, 0xfe, 0x00, 0x80]
    );
    assert_eq!(
        std::fs::read_to_string(notes.root.join("Binary (conflict).md")).unwrap(),
        "theirs"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn an_unreadable_folder_is_skipped_and_its_notes_are_not_deleted() {
    use std::os::unix::fs::PermissionsExt;

    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let notes = vault("Notes");
    write(&notes.root, "Locked/Secret.md", "secret");
    write(&notes.root, "Plan.md", "plan");
    sync(&store, &client, std::slice::from_ref(&notes)).await;

    let locked = notes.root.join("Locked");
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
    write(&notes.root, "Plan.md", "plan, edited");
    let outcome = sync_once(&store, &client, &session(), std::slice::from_ref(&notes)).await;
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
    outcome.unwrap();
    assert_eq!(
        on_server(&server, "Notes", "Locked/Secret.md"),
        Some(Some("secret".into()))
    );
    assert_eq!(
        on_server(&server, "Notes", "Plan.md"),
        Some(Some("plan, edited".into()))
    );
}

#[tokio::test]
async fn an_edit_that_keeps_the_modification_time_is_still_sent() {
    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let notes = vault("Notes");
    let plan = notes.root.join("Plan.md");
    write(&notes.root, "Plan.md", "plan");
    let first_time = std::fs::metadata(&plan).unwrap().modified().unwrap();
    sync(&store, &client, std::slice::from_ref(&notes)).await;

    // An edit in the same clock tick as the sync's read leaves the time unchanged.
    write(&notes.root, "Plan.md", "plan, edited");
    std::fs::File::options()
        .write(true)
        .open(&plan)
        .unwrap()
        .set_modified(first_time)
        .unwrap();
    sync(&store, &client, std::slice::from_ref(&notes)).await;
    assert_eq!(
        on_server(&server, "Notes", "Plan.md"),
        Some(Some("plan, edited".into()))
    );
}

#[tokio::test]
async fn vaults_sharing_a_name_are_left_out_of_sync() {
    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let first = vault("Notes");
    let second = vault("Notes");
    write(&first.root, "Plan.md", "first");
    write(&second.root, "Plan.md", "second");
    let other = vault("Work");
    write(&other.root, "Todo.md", "todo");
    sync(&store, &client, &[first, second, other]).await;
    assert_eq!(on_server(&server, "Notes", "Plan.md"), None);
    assert_eq!(
        on_server(&server, "Work", "Todo.md"),
        Some(Some("todo".into()))
    );
}

#[cfg(unix)]
fn add_note(server: &Shared, vault: &str, path: &str, text: &str) {
    let mut server = server.lock().unwrap();
    let seq = server
        .records
        .last()
        .map_or(0, |last| last["seq"].as_i64().unwrap())
        + 1;
    server.records.push(json!({
        "entity": VAULT_NOTE, "key": key(vault, path), "data": { "markdown": text }, "seq": seq
    }));
}

#[cfg(unix)]
#[tokio::test]
async fn a_vault_that_cannot_be_written_never_blocks_the_others() {
    use std::os::unix::fs::PermissionsExt;

    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let locked = vault("Locked");
    let unplugged = vault("Unplugged");
    let other = vault("Other");
    let vaults = [locked.clone(), unplugged.clone(), other.clone()];
    sync(&store, &client, &vaults).await;

    std::fs::set_permissions(&locked.root, std::fs::Permissions::from_mode(0o500)).unwrap();
    std::fs::remove_dir_all(&unplugged.root).unwrap();
    add_note(&server, "Locked", "Plan.md", "locked");
    add_note(&server, "Unplugged", "Plan.md", "unplugged");
    add_note(&server, "Other", "Plan.md", "other");
    sync(&store, &client, &vaults).await;
    assert_eq!(
        std::fs::read_to_string(other.root.join("Plan.md")).unwrap(),
        "other"
    );
    assert!(!unplugged.root.exists(), "no empty vault folder recreated");

    std::fs::set_permissions(&locked.root, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::create_dir_all(&unplugged.root).unwrap();
    sync(&store, &client, &vaults).await;
    for (vault, text) in [(&locked, "locked"), (&unplugged, "unplugged")] {
        assert_eq!(
            std::fs::read_to_string(vault.root.join("Plan.md")).unwrap(),
            text
        );
    }
}

#[tokio::test]
async fn a_nul_character_in_a_note_is_not_sent_and_the_file_keeps_it() {
    let (client, server) = start().await;
    let store = Store::in_memory().await.unwrap();
    let notes = vault("Notes");
    write(&notes.root, "Plan.md", "pl\0an");
    sync(&store, &client, std::slice::from_ref(&notes)).await;
    assert_eq!(
        on_server(&server, "Notes", "Plan.md"),
        Some(Some("plan".into()))
    );
    assert_eq!(
        std::fs::read_to_string(notes.root.join("Plan.md")).unwrap(),
        "pl\0an"
    );
}
