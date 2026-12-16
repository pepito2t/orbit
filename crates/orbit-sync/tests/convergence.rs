//! Phase 3 criterion: two devices edit offline, reconnect, and end up identical. Runs against
//! a real `orbit-server` on a local Postgres (see `crates/orbit-server/tests/api.rs`):
//! `cargo test -p orbit-sync -- --ignored`.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::sync::Arc;
use std::time::Duration;

use axum::routing::post;
use axum::{Json, Router};
use orbit_core::ports::{BlockRepository, DocRepository, TagRepository, VaultRepository};
use orbit_core::{Block, BlockKind, DocContent, OffsetDateTime, Tag, Uuid};
use orbit_store::Store;
use orbit_sync::{sync_once, SyncClient};
use serde_json::{json, Value};
use sqlx::postgres::PgPoolOptions;

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../orbit-store/tests/fixtures");

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{address}")
}

fn database_url() -> String {
    std::env::var("ORBIT_TEST_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://orbit:orbit-test-only@localhost:55432/orbit_test".into())
}

/// A server whose fake GitHub knows one user, with one token per device.
async fn start() -> (SyncClient, String, String) {
    start_on(&database_url()).await
}

/// A brand-new database next to the test one: another server, as after a wipe or a move.
async fn fresh_database() -> String {
    let admin = PgPoolOptions::new()
        .max_connections(1)
        .connect(&database_url())
        .await
        .unwrap();
    let name = format!("orbit_fresh_{}", Uuid::now_v7().simple());
    sqlx::query(sqlx::AssertSqlSafe(format!("CREATE DATABASE {name}")))
        .execute(&admin)
        .await
        .unwrap();
    let base = database_url();
    let (prefix, _) = base.rsplit_once('/').unwrap();
    format!("{prefix}/{name}")
}

async fn start_on(url: &str) -> (SyncClient, String, String) {
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(url)
        .await
        .unwrap();
    orbit_server::migrate(&pool).await.unwrap();
    let github_id = i64::from(Uuid::new_v4().as_u128() as u32);
    let token_a = format!("gho_a_{github_id}");
    let token_b = format!("gho_b_{github_id}");
    let known = [token_a.clone(), token_b.clone()];
    let github = serve(Router::new().route(
        "/applications/{client}/token",
        post(move |Json(body): Json<Value>| {
            let known = known.clone();
            async move {
                let token = body["access_token"].as_str().unwrap_or_default().to_owned();
                if known.contains(&token) {
                    (
                        axum::http::StatusCode::OK,
                        Json(json!({ "user": { "id": github_id, "login": "thomas" } })),
                    )
                } else {
                    (axum::http::StatusCode::NOT_FOUND, Json(json!({})))
                }
            }
        }),
    ))
    .await;
    let state = orbit_server::AppState {
        pool,
        config: Arc::new(orbit_server::Config {
            jwt_secret: b"a-test-secret-that-is-long-enough-123456".to_vec(),
            github_client_id: "id".into(),
            github_client_secret: "secret".into(),
            github_api: github,
            access_ttl: Duration::from_secs(600),
            refresh_ttl: Duration::from_secs(3600),
            allowed_github_ids: None,
        }),
        http: reqwest_client(),
    };
    let base = serve(orbit_server::router(state, false)).await;
    (SyncClient::new(&base).unwrap(), token_a, token_b)
}

fn reqwest_client() -> reqwest::Client {
    reqwest::Client::new()
}

fn now() -> OffsetDateTime {
    let nanos = OffsetDateTime::now_utc().unix_timestamp_nanos();
    OffsetDateTime::from_unix_timestamp_nanos(nanos / 1_000_000 * 1_000_000).unwrap()
}

struct Device {
    store: Store,
    session: orbit_sync::Session,
}

async fn device(client: &SyncClient, github_token: &str) -> Device {
    let session = client.sign_in(github_token).await.unwrap();
    Device {
        store: Store::in_memory().await.unwrap(),
        session,
    }
}

async fn sync(device: &Device, client: &SyncClient) {
    sync_once(&device.store, client, &device.session, &[])
        .await
        .unwrap();
}

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!("{FIXTURES}/{name}")).unwrap()
}

fn text_of(snapshot: &[u8]) -> String {
    let doc = loro::LoroDoc::new();
    doc.import(snapshot).unwrap();
    doc.get_text("text").to_string()
}

async fn write_doc(store: &Store, id: Uuid, snapshot: Vec<u8>) {
    store
        .docs()
        .save(
            &DocContent {
                block_id: id,
                snapshot: Some(snapshot),
                markdown: String::new(),
                updated_at: now(),
            },
            &[],
        )
        .await
        .unwrap();
}

/// Everything a user sees, in a comparable form.
async fn snapshot_of(
    store: &Store,
) -> (Vec<(Uuid, String, bool)>, Vec<String>, Vec<(Uuid, String)>) {
    let mut blocks: Vec<(Uuid, String, bool)> = store
        .blocks()
        .list(None, 10_000)
        .await
        .unwrap()
        .into_iter()
        .map(|block| (block.id, block.is_archived(), block.title))
        .map(|(id, archived, title)| (id, title, archived))
        .collect();
    blocks.sort();
    let mut tags: Vec<String> = store
        .tags()
        .list()
        .await
        .unwrap()
        .into_iter()
        .map(|tag| tag.name.to_lowercase())
        .collect();
    tags.sort();
    let mut docs = Vec::new();
    for (id, _, _) in &blocks {
        if let Some(content) = store.docs().get(*id).await.unwrap() {
            docs.push((*id, text_of(&content.snapshot.unwrap())));
        }
    }
    (blocks, tags, docs)
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn two_devices_edit_offline_and_converge() {
    let (client, token_a, token_b) = start().await;
    let a = device(&client, &token_a).await;
    let b = device(&client, &token_b).await;

    // Both already have work before their first sync, including the same tag name.
    let plan = Block::new(BlockKind::Doc, "Plan", now());
    a.store.blocks().insert(&plan).await.unwrap();
    write_doc(&a.store, plan.id, fixture("base.loro")).await;
    a.store
        .tags()
        .insert(&Tag::new("Urgent", "#e66b5b").unwrap())
        .await
        .unwrap();
    let call = Block::new(BlockKind::Task, "Appeler Camille", now());
    b.store.blocks().insert(&call).await.unwrap();
    b.store
        .tags()
        .insert(&Tag::new("urgent", "#5b8def").unwrap())
        .await
        .unwrap();
    for _ in 0..2 {
        sync(&a, &client).await;
        sync(&b, &client).await;
    }

    // Offline: both edit the doc, A renames the task, B archives it, A adds a task.
    write_doc(&a.store, plan.id, fixture("doc-a.loro")).await;
    write_doc(&b.store, plan.id, fixture("doc-b.loro")).await;
    a.store
        .blocks()
        .set_title(call.id, "Appeler Camille (budget)", now())
        .await
        .unwrap();
    b.store
        .blocks()
        .set_archived(call.id, true, now())
        .await
        .unwrap();
    a.store
        .blocks()
        .insert(&Block::new(BlockKind::Task, "Relire", now()))
        .await
        .unwrap();

    // Reconnect, in either order, a few times.
    for _ in 0..2 {
        sync(&b, &client).await;
        sync(&a, &client).await;
    }

    let seen_a = snapshot_of(&a.store).await;
    let seen_b = snapshot_of(&b.store).await;
    assert_eq!(seen_a, seen_b, "both devices converge");
    let (blocks, tags, docs) = seen_a;
    assert_eq!(
        blocks.len(),
        2,
        "the plan and the new task; the call is archived: {blocks:?}"
    );
    for store in [&a.store, &b.store] {
        let archived = store.blocks().get(call.id).await.unwrap().unwrap();
        assert_eq!(archived.title, "Appeler Camille (budget)", "A's rename");
        assert!(archived.is_archived(), "B's archive");
    }
    assert_eq!(tags, vec!["urgent"], "one tag, not two");
    assert_eq!(
        docs,
        vec![(plan.id, "Le Plan de lancement".into())],
        "both doc edits kept"
    );
    assert!(a.store.sync().changes(100).await.unwrap().is_empty());
    assert!(b.store.sync().changes(100).await.unwrap().is_empty());
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_large_workspace_arrives_in_pages() {
    let (client, token_a, token_b) = start().await;
    let a = device(&client, &token_a).await;
    let b = device(&client, &token_b).await;
    for index in 0..1_200 {
        a.store
            .blocks()
            .insert(&Block::new(
                BlockKind::Task,
                format!("Tâche {index}"),
                now(),
            ))
            .await
            .unwrap();
    }
    let report = sync_once(&a.store, &client, &a.session, &[]).await.unwrap();
    assert_eq!(report.pushed, 1_200);
    let report = sync_once(&b.store, &client, &b.session, &[]).await.unwrap();
    assert_eq!(report.pulled, 1_200, "three pages of up to 500");
    assert_eq!(
        b.store.blocks().list(None, 10_000).await.unwrap().len(),
        1_200
    );
}

fn vault(label: &str) -> orbit_sync::VaultDir {
    let root = std::env::temp_dir().join(format!("orbit-vault-{label}-{}", Uuid::now_v7()));
    std::fs::create_dir_all(&root).unwrap();
    orbit_sync::VaultDir {
        name: "Notes".into(),
        root,
        kinds: orbit_core::FileKind::ALL.to_vec(),
    }
}

fn files(vault: &orbit_sync::VaultDir) -> Vec<(String, String)> {
    let mut found: Vec<(String, String)> = Vec::new();
    let mut pending = vec![vault.root.clone()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|ext| ext == "md") {
                let rel = path
                    .strip_prefix(&vault.root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                found.push((rel, std::fs::read_to_string(&path).unwrap()));
            }
        }
    }
    found.sort();
    found
}

/// File times have a coarse resolution on some file systems; wait so an edit is visible.
fn edit(vault: &orbit_sync::VaultDir, path: &str, text: &str) {
    std::thread::sleep(Duration::from_millis(20));
    let full = vault.root.join(path);
    std::fs::create_dir_all(full.parent().unwrap()).unwrap();
    std::fs::write(full, text).unwrap();
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn vault_notes_travel_and_nothing_is_lost() {
    let (client, token_a, token_b) = start().await;
    let a = device(&client, &token_a).await;
    let b = device(&client, &token_b).await;
    let (va, vb) = (vault("a"), vault("b"));
    let round = |device: &Device, vault: &orbit_sync::VaultDir| {
        let (store, session, vault, client) = (
            device.store.clone(),
            device.session.clone(),
            vault.clone(),
            client.clone(),
        );
        async move {
            sync_once(&store, &client, &session, &[vault])
                .await
                .unwrap()
        }
    };

    edit(&va, "Projets/Plan.md", "# Plan\n");
    round(&a, &va).await;
    round(&b, &vb).await;
    assert_eq!(
        files(&vb),
        vec![("Projets/Plan.md".into(), "# Plan\n".into())]
    );

    edit(&vb, "Projets/Plan.md", "# Plan\n\nÉtape 1\n");
    round(&b, &vb).await;
    round(&a, &va).await;
    assert_eq!(files(&va), files(&vb));

    // Both edit offline: one keeps its text, the other version lands beside it.
    edit(&va, "Projets/Plan.md", "# Plan\n\nVersion A\n");
    edit(&vb, "Projets/Plan.md", "# Plan\n\nVersion B\n");
    for _ in 0..2 {
        round(&a, &va).await;
        round(&b, &vb).await;
    }
    round(&a, &va).await;
    let on_a = files(&va);
    assert_eq!(on_a, files(&vb), "both devices hold the same files");
    let texts: Vec<&str> = on_a.iter().map(|(_, text)| text.as_str()).collect();
    assert!(
        texts.iter().any(|t| t.contains("Version A"))
            && texts.iter().any(|t| t.contains("Version B")),
        "{on_a:?}"
    );
    assert_eq!(
        on_a.iter()
            .filter(|(path, _)| path.contains("(conflict"))
            .count(),
        1,
        "one conflict copy, not one per time the other version was seen: {on_a:?}"
    );

    // Deleted on A: moved to B's trash, not destroyed.
    let on_b = orbit_core::Vault {
        id: Uuid::now_v7(),
        path: vb.root.to_string_lossy().into_owned(),
        name: vb.name.clone(),
        notes: false,
    };
    b.store.vaults().insert(&on_b).await.unwrap();
    std::fs::remove_file(va.root.join("Projets/Plan.md")).unwrap();
    round(&a, &va).await;
    round(&b, &vb).await;
    assert!(!vb.root.join("Projets/Plan.md").exists());
    assert!(vb.root.join(".trash/Projets/Plan.md").exists());
    let trashed = b.store.vaults().trashed_until(on_b.id, i64::MAX).await;
    let trashed = trashed.unwrap();
    assert_eq!(trashed.len(), 1, "recorded, to go after 30 days");
    assert_eq!(trashed[0].rel_path, "Projets/Plan.md");

    // A third device already has the same file: no conflict copy for identical text.
    let c = device(&client, &token_a).await;
    let vc = vault("c");
    for (path, text) in files(&va) {
        edit(&vc, &path, &text);
    }
    round(&c, &vc).await;
    assert_eq!(files(&vc), files(&va));
    for dir in [&va, &vb, &vc] {
        std::fs::remove_dir_all(&dir.root).ok();
    }
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn moving_to_an_empty_server_sends_everything_again() {
    let (first, token_a, _) = start().await;
    let a = device(&first, &token_a).await;
    let task = Block::new(BlockKind::Task, "Préparer le budget", now());
    a.store.blocks().insert(&task).await.unwrap();
    sync(&a, &first).await;
    a.store
        .blocks()
        .set_title(task.id, "Préparer le budget Q1", now())
        .await
        .unwrap();

    // Same device, another (empty) server: its records must arrive whole, not as diffs.
    let (second, token_a2, token_b2) = start_on(&fresh_database().await).await;
    let a_moved = Device {
        store: a.store.clone(),
        session: second.sign_in(&token_a2).await.unwrap(),
    };
    sync(&a_moved, &second).await;
    let b = device(&second, &token_b2).await;
    sync(&b, &second).await;
    let arrived = b
        .store
        .blocks()
        .get(task.id)
        .await
        .unwrap()
        .expect("arrived on the new server");
    assert_eq!(arrived.kind, BlockKind::Task);
    assert_eq!(arrived.title, "Préparer le budget Q1");
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn agent_chats_stay_on_their_device() {
    use orbit_core::ports::LinkRepository;
    let (client, token_a, token_b) = start().await;
    let a = device(&client, &token_a).await;
    let b = device(&client, &token_b).await;
    let task = Block::new(BlockKind::Task, "Valider le budget", now());
    a.store.blocks().insert(&task).await.unwrap();
    let chat =
        orbit_store::agents::create_chat(&a.store, "Mails de Camille", "p", "m", true, true, true)
            .await
            .unwrap();
    a.store
        .agents()
        .save_history(
            chat,
            &[json!({ "role": "user", "content": "corps d'un mail" })],
        )
        .await
        .unwrap();
    let tag = Tag::new("Agent", "#5b8def").unwrap();
    a.store.tags().insert(&tag).await.unwrap();
    a.store
        .tags()
        .set_block_tags(chat, &[tag.id])
        .await
        .unwrap();
    a.store
        .links()
        .upsert(&orbit_core::Link::new(chat, task.id, "mail", now()).unwrap())
        .await
        .unwrap();

    sync(&a, &client).await;
    sync(&b, &client).await;
    let on_b: Vec<BlockKind> = b
        .store
        .blocks()
        .list(None, 100)
        .await
        .unwrap()
        .into_iter()
        .map(|block| block.kind)
        .collect();
    assert_eq!(
        on_b,
        [BlockKind::Task],
        "the chat, its tag link and its mention stay on A"
    );
    assert!(b.store.links().backlinks(task.id).await.unwrap().is_empty());
    assert_eq!(
        a.store.sync().pending_count().await.unwrap(),
        0,
        "nothing stuck in the outbox"
    );

    a.store.blocks().delete(chat).await.unwrap();
    sync(&a, &client).await;
    assert_eq!(a.store.sync().pending_count().await.unwrap(), 0);
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_doc_claude_wrote_merges_once_the_editor_rebuilds_it() {
    let (client, token_a, token_b) = start().await;
    let a = device(&client, &token_a).await;
    let b = device(&client, &token_b).await;
    let plan = Block::new(BlockKind::Doc, "Plan", now());
    a.store.blocks().insert(&plan).await.unwrap();
    write_doc(&a.store, plan.id, fixture("base.loro")).await;
    sync(&a, &client).await;
    sync(&b, &client).await;

    // On B, Claude writes Markdown only; A edits the doc meanwhile, B holds its version.
    b.store
        .docs()
        .save(
            &DocContent {
                block_id: plan.id,
                snapshot: None,
                markdown: "Plan\n\nNote de Claude".into(),
                updated_at: now(),
            },
            &[],
        )
        .await
        .unwrap();
    write_doc(&a.store, plan.id, fixture("doc-a.loro")).await;
    sync(&a, &client).await;
    sync(&b, &client).await;

    // B's editor rebuilds the CRDT from the Markdown.
    write_doc(&b.store, plan.id, fixture("doc-b.loro")).await;
    sync(&b, &client).await;
    sync(&a, &client).await;
    for store in [&a.store, &b.store] {
        let content = store.docs().get(plan.id).await.unwrap().unwrap();
        assert_eq!(text_of(&content.snapshot.unwrap()), "Le Plan de lancement");
        assert!(store.sync().changes(100).await.unwrap().is_empty());
    }
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_vault_added_again_gets_what_changed_meanwhile() {
    use orbit_core::ports::VaultRepository;
    let (client, token_a, token_b) = start().await;
    let a = device(&client, &token_a).await;
    let b = device(&client, &token_b).await;
    let (va, vb) = (vault("a"), vault("b"));
    let mount = |store: Store| {
        let vb = vb.clone();
        async move {
            let vault = orbit_core::Vault {
                id: Uuid::now_v7(),
                path: vb.root.to_string_lossy().into_owned(),
                name: vb.name.clone(),
                notes: false,
            };
            store.vaults().insert(&vault).await.unwrap();
            vault.id
        }
    };
    let round = |device: &Device, vaults: Vec<orbit_sync::VaultDir>| {
        let (store, session, client) =
            (device.store.clone(), device.session.clone(), client.clone());
        async move { sync_once(&store, &client, &session, &vaults).await.unwrap() }
    };

    let mounted = mount(b.store.clone()).await;
    edit(&va, "Plan.md", "# Plan\n");
    round(&a, vec![va.clone()]).await;
    round(&b, vec![vb.clone()]).await;
    assert_eq!(files(&vb), vec![("Plan.md".into(), "# Plan\n".into())]);

    // B removes the vault and keeps syncing; A edits the note meanwhile.
    b.store.vaults().remove(mounted).await.unwrap();
    edit(&va, "Plan.md", "# Plan\n\nÉtape 1\n");
    round(&a, vec![va.clone()]).await;
    round(&b, Vec::new()).await;

    // Same folder, same name: A's edit arrives (beside B's copy, which nothing says is old).
    mount(b.store.clone()).await;
    round(&b, vec![vb.clone()]).await;
    let on_b = files(&vb);
    assert!(
        on_b.iter()
            .any(|(path, text)| path == "Plan (conflict).md" && text.contains("Étape 1")),
        "{on_b:?}"
    );
    round(&a, vec![va.clone()]).await;
    round(&b, vec![vb.clone()]).await;
    assert_eq!(files(&va), files(&vb));
    for dir in [&va, &vb] {
        std::fs::remove_dir_all(&dir.root).ok();
    }
}
