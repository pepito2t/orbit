#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

//! Two devices and a minimal server with the same rules as `orbit-server`: fields kept in the
//! order pushes arrive, docs refused when built on an old version.

use std::collections::BTreeMap;

use orbit_core::ports::{
    BlockRepository, DocRepository, LinkRepository, PropertyRepository, TagRepository,
};
use orbit_core::{
    Block, BlockKind, DocContent, Link, OffsetDateTime, Property, PropertyValue, Tag, Uuid,
};
use orbit_store::sync::{apply_doc_changes, merge_snapshots, Change, RemoteRecord};
use orbit_store::Store;

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

type Data = Option<orbit_store::sync::Fields>;

#[derive(Default)]
struct FakeServer {
    records: BTreeMap<(String, String), (Data, i64)>,
    seq: i64,
}

impl FakeServer {
    /// `Err`: refused, with what the server holds.
    fn push(&mut self, change: &Change) -> Result<RemoteRecord, Option<RemoteRecord>> {
        let id = (change.entity.clone(), change.key.clone());
        let current = self.records.get(&id).cloned();
        if change.entity == "doc" {
            let server_seq = current.as_ref().map_or(0, |(_, seq)| *seq);
            if change.base_seq != Some(server_seq) {
                return Err(current.map(|(data, seq)| RemoteRecord {
                    entity: change.entity.clone(),
                    key: change.key.clone(),
                    data,
                    seq,
                }));
            }
        }
        // A partial edit of a record deleted elsewhere: the delete wins.
        if let (Some((None, seq)), Some(_), false) = (&current, &change.fields, change.full) {
            return Ok(RemoteRecord {
                entity: change.entity.clone(),
                key: change.key.clone(),
                data: None,
                seq: *seq,
            });
        }
        let data = match &change.fields {
            None => None,
            Some(fields) => {
                let mut data = current
                    .and_then(|(data, _)| data)
                    .filter(|_| change.entity != "doc")
                    .unwrap_or_default();
                data.extend(fields.clone());
                Some(data)
            }
        };
        self.seq += 1;
        self.records.insert(id, (data.clone(), self.seq));
        Ok(RemoteRecord {
            entity: change.entity.clone(),
            key: change.key.clone(),
            data,
            seq: self.seq,
        })
    }

    fn pull(&self, since: i64) -> Vec<RemoteRecord> {
        let mut records: Vec<RemoteRecord> = self
            .records
            .iter()
            .filter(|(_, (_, seq))| *seq > since)
            .map(|((entity, key), (data, seq))| RemoteRecord {
                entity: entity.clone(),
                key: key.clone(),
                data: data.clone(),
                seq: *seq,
            })
            .collect();
        records.sort_by_key(|record| record.seq);
        records
    }
}

/// One sync round as the engine does it: push, pull, and again while docs were refused.
async fn sync(store: &Store, server: &mut FakeServer) {
    for _ in 0..4 {
        let mut refused = false;
        for change in store.sync().changes(500).await.unwrap() {
            match server.push(&change) {
                Ok(record) => {
                    store.sync().acknowledge(&change, &record).await.unwrap();
                    if record.data.is_none() && change.fields.is_some() {
                        store
                            .sync()
                            .apply(std::slice::from_ref(&record))
                            .await
                            .unwrap();
                    }
                }
                Err(current) => {
                    refused = true;
                    let current: Vec<RemoteRecord> = current.into_iter().collect();
                    store.sync().apply(&current).await.unwrap();
                }
            }
        }
        let since = store.sync().cursor("test").await.unwrap();
        let records = server.pull(since);
        if let Some(last) = records.last() {
            store.sync().apply(&records).await.unwrap();
            store.sync().set_cursor("test", last.seq).await.unwrap();
        }
        if !refused {
            return;
        }
    }
    panic!("sync did not settle");
}

fn now() -> OffsetDateTime {
    let nanos = OffsetDateTime::now_utc().unix_timestamp_nanos();
    OffsetDateTime::from_unix_timestamp_nanos(nanos / 1_000_000 * 1_000_000).unwrap()
}

async fn devices() -> (Store, Store, FakeServer) {
    (
        Store::in_memory().await.unwrap(),
        Store::in_memory().await.unwrap(),
        FakeServer::default(),
    )
}

async fn new_block(store: &Store, kind: BlockKind, title: &str) -> Block {
    let block = Block::new(kind, title, now());
    store.blocks().insert(&block).await.unwrap();
    block
}

#[tokio::test]
async fn edits_of_different_fields_both_survive_and_same_field_goes_to_the_last_sent() {
    let (a, b, mut server) = devices().await;
    let block = new_block(&a, BlockKind::Task, "Plan").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    assert_eq!(
        b.blocks().get(block.id).await.unwrap().unwrap().title,
        "Plan"
    );

    a.blocks()
        .set_title(block.id, "Plan Q1", now())
        .await
        .unwrap();
    b.blocks()
        .set_archived(block.id, true, now())
        .await
        .unwrap();

    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    sync(&a, &mut server).await;
    for store in [&a, &b] {
        let block = store.blocks().get(block.id).await.unwrap().unwrap();
        assert_eq!(block.title, "Plan Q1");
        assert!(block.is_archived());
    }

    // Same field on both: the one sent last wins, on both devices.
    a.blocks()
        .set_title(block.id, "Version A", now())
        .await
        .unwrap();
    b.blocks()
        .set_title(block.id, "Version B", now())
        .await
        .unwrap();
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    sync(&a, &mut server).await;
    for store in [&a, &b] {
        assert_eq!(
            store.blocks().get(block.id).await.unwrap().unwrap().title,
            "Version B"
        );
    }
}

#[tokio::test]
async fn a_pull_is_not_pushed_back_and_deletes_travel() {
    let (a, b, mut server) = devices().await;
    let task = new_block(&a, BlockKind::Task, "Due").await;
    let due = Property::new(task.id, "due", PropertyValue::Text("2026-12-24".into())).unwrap();
    a.properties().set(&due).await.unwrap();
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    assert!(
        b.sync().changes(100).await.unwrap().is_empty(),
        "nothing to echo back"
    );
    assert_eq!(
        b.properties()
            .list_for_blocks(&[task.id])
            .await
            .unwrap()
            .len(),
        1
    );

    a.properties().remove(task.id, "due").await.unwrap();
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    assert!(b
        .properties()
        .list_for_blocks(&[task.id])
        .await
        .unwrap()
        .is_empty());

    // Re-adding after a delete comes back too.
    a.properties().set(&due).await.unwrap();
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    assert_eq!(
        b.properties()
            .list_for_blocks(&[task.id])
            .await
            .unwrap()
            .len(),
        1
    );

    a.blocks().delete(task.id).await.unwrap();
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    assert!(b.blocks().get(task.id).await.unwrap().is_none());
}

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!("{FIXTURES}/{name}")).unwrap()
}

fn text_of(snapshot: &[u8]) -> String {
    let doc = loro::LoroDoc::new();
    doc.import(snapshot).unwrap();
    doc.get_text("text").to_string()
}

async fn write_doc(store: &Store, id: Uuid, snapshot: Vec<u8>, markdown: &str) {
    store
        .docs()
        .save(
            &DocContent {
                block_id: id,
                snapshot: Some(snapshot),
                markdown: markdown.into(),
                updated_at: now(),
            },
            &[],
        )
        .await
        .unwrap();
}

#[test]
fn an_editor_update_is_applied_on_top_of_the_stored_doc() {
    let doc = loro::LoroDoc::new();
    doc.get_text("text").insert(0, "Plan").unwrap();
    let stored = doc.export(loro::ExportMode::Snapshot).unwrap();
    let saved = doc.oplog_vv();
    doc.get_text("text").insert(4, " de lancement").unwrap();
    let update = doc.export(loro::ExportMode::updates(&saved)).unwrap();

    let applied = apply_doc_changes(Some(&stored), update.clone()).unwrap();
    assert_eq!(text_of(&applied), "Plan de lancement");
    assert!(
        apply_doc_changes(None, update).is_err(),
        "an update without the history it builds on is refused"
    );
    let full = doc.export(loro::ExportMode::Snapshot).unwrap();
    assert_eq!(
        apply_doc_changes(Some(&stored), full.clone()).unwrap(),
        full
    );
}

#[test]
fn rust_merges_snapshots_written_by_the_js_editor() {
    let merged = merge_snapshots(&fixture("doc-a.loro"), &fixture("doc-b.loro")).unwrap();
    let expected = std::fs::read_to_string(format!("{FIXTURES}/merged.txt")).unwrap();
    assert_eq!(text_of(&merged), expected);
}

#[tokio::test]
async fn a_doc_edited_on_both_devices_keeps_both_edits() {
    let (a, b, mut server) = devices().await;
    let doc = new_block(&a, BlockKind::Doc, "Plan").await;
    write_doc(&a, doc.id, fixture("base.loro"), "Plan").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;

    write_doc(&a, doc.id, fixture("doc-a.loro"), "Plan de lancement").await;
    write_doc(&b, doc.id, fixture("doc-b.loro"), "Le Plan").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    sync(&a, &mut server).await;

    for store in [&a, &b] {
        let content = store.docs().get(doc.id).await.unwrap().unwrap();
        assert_eq!(text_of(&content.snapshot.unwrap()), "Le Plan de lancement");
        // Markdown that came with a pull is rendered here again before any file is written.
        let state = store.docs().render_state(doc.id).await.unwrap().unwrap();
        assert!(state.stale);
        assert!(store.docs().docs_without_file().await.unwrap().is_empty());
    }

    // Rendering is local: nothing goes back to the server, so devices never echo renders.
    b.docs()
        .set_rendered(doc.id, "Le Plan de lancement", &[])
        .await
        .unwrap();
    assert!(b.sync().changes(500).await.unwrap().is_empty());
    assert_eq!(b.docs().docs_without_file().await.unwrap(), vec![doc.id]);
}

#[tokio::test]
async fn an_unreadable_doc_from_the_server_never_replaces_a_doc_nor_stops_sync() {
    let (a, b, mut server) = devices().await;
    let kept = new_block(&a, BlockKind::Doc, "Kept").await;
    let edited = new_block(&a, BlockKind::Doc, "Edited").await;
    write_doc(&a, kept.id, fixture("base.loro"), "Plan").await;
    write_doc(&a, edited.id, fixture("base.loro"), "Plan").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;

    // A buggy client pushes bytes that are not a Loro snapshot, for both docs.
    for id in [kept.id, edited.id] {
        write_doc(&b, id, b"not a snapshot".to_vec(), "Broken").await;
    }
    let later = new_block(&b, BlockKind::Task, "Later").await;
    sync(&b, &mut server).await;
    // `edited` has an unsent change here, `kept` has none.
    write_doc(&a, edited.id, fixture("doc-a.loro"), "Plan de lancement").await;
    sync(&a, &mut server).await;

    for (id, text) in [(kept.id, "Plan"), (edited.id, "Plan de lancement")] {
        let content = a.docs().get(id).await.unwrap().unwrap();
        assert_eq!(text_of(&content.snapshot.unwrap()), text);
    }
    assert!(a.blocks().get(later.id).await.unwrap().is_some());
    // This device's readable version went over the broken one.
    sync(&b, &mut server).await;
    let on_b = b.docs().get(edited.id).await.unwrap().unwrap();
    assert_eq!(text_of(&on_b.snapshot.unwrap()), "Plan de lancement");
}

#[tokio::test]
async fn the_same_tag_created_on_two_devices_becomes_one() {
    let (a, b, mut server) = devices().await;
    let task = new_block(&a, BlockKind::Task, "Livrer").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;

    let tag_a = Tag::new("Urgent", "#e66b5b").unwrap();
    let tag_b = Tag::new("urgent", "#5b8def").unwrap();
    a.tags().insert(&tag_a).await.unwrap();
    a.tags().set_block_tags(task.id, &[tag_a.id]).await.unwrap();
    b.tags().insert(&tag_b).await.unwrap();
    b.tags().set_block_tags(task.id, &[tag_b.id]).await.unwrap();

    for _ in 0..3 {
        sync(&a, &mut server).await;
        sync(&b, &mut server).await;
    }
    let keep = tag_a.id.min(tag_b.id);
    for store in [&a, &b] {
        let tags = store.tags().list().await.unwrap();
        assert_eq!(tags.len(), 1, "{tags:?}");
        assert_eq!(tags[0].id, keep);
        let on_task = store.tags().tags_for_blocks(&[task.id]).await.unwrap();
        assert_eq!(
            on_task.iter().map(|(_, tag)| tag.id).collect::<Vec<_>>(),
            vec![keep]
        );
    }
}

#[tokio::test]
async fn mail_and_links_to_mail_stay_on_their_device() {
    let (a, b, mut server) = devices().await;
    let thread = new_block(&a, BlockKind::MailThread, "Salaire").await;
    let task = new_block(&a, BlockKind::Task, "Répondre").await;
    a.links()
        .upsert(&Link::new(task.id, thread.id, "mail", now()).unwrap())
        .await
        .unwrap();
    sync(&a, &mut server).await;
    assert!(server.records.keys().all(|(entity, _)| entity == "block"));
    assert_eq!(server.records.len(), 1, "only the task");
    sync(&b, &mut server).await;
    assert!(b.blocks().get(thread.id).await.unwrap().is_none());
    assert!(b.blocks().get(task.id).await.unwrap().is_some());
}

#[tokio::test]
async fn code_sessions_stay_on_their_device() {
    let (a, b, mut server) = devices().await;
    let session = new_block(&a, BlockKind::CodeSession, "Fix the parser").await;
    let task = new_block(&a, BlockKind::Task, "Relire").await;
    a.links()
        .upsert(&Link::new(task.id, session.id, "code", now()).unwrap())
        .await
        .unwrap();
    sync(&a, &mut server).await;
    assert_eq!(server.records.len(), 1, "only the task");
    sync(&b, &mut server).await;
    assert!(b.blocks().get(session.id).await.unwrap().is_none());
}

#[tokio::test]
async fn a_delete_wins_over_an_edit_made_meanwhile() {
    let (a, b, mut server) = devices().await;
    let task = new_block(&a, BlockKind::Task, "Obsolète").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;

    a.blocks().delete(task.id).await.unwrap();
    b.blocks()
        .set_title(task.id, "Renommée", now())
        .await
        .unwrap();
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    sync(&a, &mut server).await;
    assert!(a.blocks().get(task.id).await.unwrap().is_none());
    assert!(b.blocks().get(task.id).await.unwrap().is_none());
}

async fn push_only(store: &Store, server: &mut FakeServer) {
    for change in store.sync().changes(500).await.unwrap() {
        let record = server.push(&change).unwrap();
        store.sync().acknowledge(&change, &record).await.unwrap();
    }
}

async fn pull_only(store: &Store, server: &FakeServer) {
    let since = store.sync().cursor("test").await.unwrap();
    let records = server.pull(since);
    if let Some(last) = records.last() {
        store.sync().apply(&records).await.unwrap();
        store.sync().set_cursor("test", last.seq).await.unwrap();
    }
}

#[tokio::test]
async fn an_edit_after_a_push_never_reverts_what_another_device_changed_meanwhile() {
    let (a, b, mut server) = devices().await;
    let task = new_block(&a, BlockKind::Task, "Old").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;

    b.blocks().set_title(task.id, "New", now()).await.unwrap();
    sync(&b, &mut server).await;

    a.blocks().set_done(task.id, true, now()).await.unwrap();
    push_only(&a, &mut server).await;
    a.blocks().set_archived(task.id, true, now()).await.unwrap();
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;

    for store in [&a, &b] {
        let block = store.blocks().get(task.id).await.unwrap().unwrap();
        assert_eq!(block.title, "New");
        assert!(block.is_done());
        assert!(block.is_archived());
    }
}

#[tokio::test]
async fn a_delete_not_sent_yet_wins_over_an_edit_pulled_first() {
    let (a, b, mut server) = devices().await;
    let task = new_block(&a, BlockKind::Task, "Obsolete").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;

    b.blocks()
        .set_title(task.id, "Renamed", now())
        .await
        .unwrap();
    sync(&b, &mut server).await;

    a.blocks().delete(task.id).await.unwrap();
    pull_only(&a, &server).await;
    assert!(a.blocks().get(task.id).await.unwrap().is_none());
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    assert!(a.blocks().get(task.id).await.unwrap().is_none());
    assert!(b.blocks().get(task.id).await.unwrap().is_none());
}

#[tokio::test]
async fn text_claude_wrote_is_never_replaced_by_a_pull() {
    let (a, b, mut server) = devices().await;
    let doc = new_block(&a, BlockKind::Doc, "Plan").await;
    write_doc(&a, doc.id, fixture("base.loro"), "Plan").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;

    // On B, Claude appends through MCP: Markdown only, no CRDT yet.
    b.docs()
        .save(
            &DocContent {
                block_id: doc.id,
                snapshot: None,
                markdown: "Plan\n\nNote de Claude".into(),
                updated_at: now(),
            },
            &[],
        )
        .await
        .unwrap();
    write_doc(&a, doc.id, fixture("doc-a.loro"), "Plan de lancement").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    let on_b = b.docs().get(doc.id).await.unwrap().unwrap();
    assert_eq!(
        on_b.markdown, "Plan\n\nNote de Claude",
        "kept until the editor merges it"
    );
}

#[tokio::test]
async fn held_docs_do_not_hide_later_changes() {
    let (a, _, _) = devices().await;
    for index in 0..3 {
        let doc = new_block(&a, BlockKind::Doc, &format!("Note {index}")).await;
        a.docs()
            .save(
                &DocContent {
                    block_id: doc.id,
                    snapshot: None,
                    markdown: "de Claude".into(),
                    updated_at: now(),
                },
                &[],
            )
            .await
            .unwrap();
    }
    // Drain the blocks first, then one more change behind the three held docs.
    while !a
        .sync()
        .changes(100)
        .await
        .unwrap()
        .iter()
        .all(|c| c.entity != "block")
    {
        let changes = a.sync().changes(100).await.unwrap();
        for change in changes {
            let record = RemoteRecord {
                entity: change.entity.clone(),
                key: change.key.clone(),
                data: change.fields.clone(),
                seq: 1,
            };
            a.sync().acknowledge(&change, &record).await.unwrap();
        }
    }
    let task = new_block(&a, BlockKind::Task, "Après").await;
    let found = a.sync().changes(2).await.unwrap();
    assert!(
        found.iter().any(|change| change.key == task.id.to_string()),
        "{found:?}"
    );
}

#[tokio::test]
async fn a_kind_from_a_newer_version_waits_instead_of_breaking_the_sync() {
    let store = Store::in_memory().await.unwrap();
    let fields = |pairs: &[(&str, serde_json::Value)]| {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), v.clone()))
            .collect::<orbit_store::sync::Fields>()
    };
    let future_block = RemoteRecord {
        entity: "block".into(),
        key: "f1".into(),
        data: Some(fields(&[
            ("kind", "hologram".into()),
            ("title", "Futur".into()),
            ("created_at", 1.into()),
            ("updated_at", 1.into()),
        ])),
        seq: 1,
    };
    let its_property = RemoteRecord {
        entity: "property".into(),
        key: r#"["f1","status"]"#.into(),
        data: Some(fields(&[("value", "\"todo\"".into())])),
        seq: 2,
    };
    store
        .sync()
        .apply(&[future_block, its_property])
        .await
        .unwrap();
    // Every read still works; nothing of the unknown kind was stored.
    assert!(store.blocks().list(None, 10).await.unwrap().is_empty());
    let waiting = store.sync().deferred_count().await.unwrap();
    assert_eq!(waiting, 2);
    // Later pulls keep working.
    store.sync().apply(&[]).await.unwrap();
}

#[tokio::test]
async fn each_pending_change_is_returned_once() {
    let (a, _, _) = devices().await;
    for index in 0..3 {
        new_block(&a, BlockKind::Task, &format!("Tâche {index}")).await;
    }
    let found = a.sync().changes(200).await.unwrap();
    let mut keys: Vec<&str> = found.iter().map(|change| change.key.as_str()).collect();
    keys.sort_unstable();
    keys.dedup();
    assert_eq!((found.len(), keys.len()), (3, 3), "{found:?}");

    // Held docs sorted between the blocks and the properties.
    for index in 0..2 {
        let doc = new_block(&a, BlockKind::Doc, &format!("Note {index}")).await;
        a.docs()
            .save(
                &DocContent {
                    block_id: doc.id,
                    snapshot: None,
                    markdown: "de Claude".into(),
                    updated_at: now(),
                },
                &[],
            )
            .await
            .unwrap();
        let due = Property::new(doc.id, "due", PropertyValue::Text("2026-12-24".into())).unwrap();
        a.properties().set(&due).await.unwrap();
    }
    let found = a.sync().changes(200).await.unwrap();
    let mut keys: Vec<(&str, &str)> = found
        .iter()
        .map(|change| (change.entity.as_str(), change.key.as_str()))
        .collect();
    keys.sort_unstable();
    keys.dedup();
    assert_eq!(
        (found.len(), keys.len()),
        (7, 7),
        "5 blocks and 2 properties, the docs held: {found:?}"
    );
    assert!(found.iter().all(|change| change.entity != "doc"));
    assert_eq!(
        a.sync().changes(4).await.unwrap().len(),
        4,
        "never more than asked"
    );
}

fn fields(pairs: &[(&str, serde_json::Value)]) -> orbit_store::sync::Fields {
    pairs
        .iter()
        .map(|(name, value)| ((*name).to_owned(), value.clone()))
        .collect()
}

fn record(entity: &str, key: &str, data: Data, seq: i64) -> RemoteRecord {
    RemoteRecord {
        entity: entity.into(),
        key: key.into(),
        data,
        seq,
    }
}

/// A doc block with its content and a property, as a server sends them after the block was
/// renamed: the block last.
fn doc_with_children(id: Uuid, first_seq: i64) -> [RemoteRecord; 3] {
    use base64::Engine;
    let id = id.to_string();
    let snapshot = base64::engine::general_purpose::STANDARD.encode(fixture("base.loro"));
    let due = serde_json::to_string(&PropertyValue::Text("2026-12-24".into())).unwrap();
    [
        record(
            "doc",
            &id,
            Some(fields(&[
                ("snapshot", snapshot.into()),
                ("markdown", "Plan".into()),
            ])),
            first_seq,
        ),
        record(
            "property",
            &serde_json::json!([id, "due"]).to_string(),
            Some(fields(&[("value", due.into())])),
            first_seq + 1,
        ),
        record(
            "block",
            &id,
            Some(fields(&[
                ("kind", "doc".into()),
                ("title", "Plan renommé".into()),
                ("created_at", 1.into()),
                ("updated_at", 2.into()),
            ])),
            first_seq + 2,
        ),
    ]
}

async fn has_doc_with_children(store: &Store, id: Uuid) -> bool {
    store.blocks().get(id).await.unwrap().is_some()
        && store.docs().get(id).await.unwrap().is_some()
        && store
            .properties()
            .list_for_blocks(&[id])
            .await
            .unwrap()
            .len()
            == 1
}

#[tokio::test]
async fn children_wait_for_a_block_that_arrives_after_them() {
    let store = Store::in_memory().await.unwrap();
    let together = Uuid::now_v7();
    store
        .sync()
        .apply(&doc_with_children(together, 2))
        .await
        .unwrap();
    assert!(has_doc_with_children(&store, together).await);

    let apart = Uuid::now_v7();
    for one in doc_with_children(apart, 10) {
        store.sync().apply(&[one]).await.unwrap();
    }
    assert!(has_doc_with_children(&store, apart).await);
    assert_eq!(store.sync().deferred_count().await.unwrap(), 0);
    assert!(
        store.sync().changes(100).await.unwrap().is_empty(),
        "nothing to echo back"
    );

    // Its block deleted before it ever arrived: nothing waits forever.
    let gone = Uuid::now_v7();
    let [doc, property, _] = doc_with_children(gone, 20);
    store.sync().apply(&[doc, property]).await.unwrap();
    assert_eq!(store.sync().deferred_count().await.unwrap(), 2);
    store
        .sync()
        .apply(&[record("block", &gone.to_string(), None, 30)])
        .await
        .unwrap();
    assert_eq!(store.sync().deferred_count().await.unwrap(), 0);
}

#[tokio::test]
async fn a_deleted_block_takes_its_children_off_the_server() {
    let (a, b, mut server) = devices().await;
    let doc = new_block(&a, BlockKind::Doc, "Brouillon").await;
    write_doc(&a, doc.id, fixture("base.loro"), "Plan").await;
    let due = Property::new(doc.id, "due", PropertyValue::Text("2026-12-24".into())).unwrap();
    a.properties().set(&due).await.unwrap();
    let tag = Tag::new("Urgent", "#e66b5b").unwrap();
    a.tags().insert(&tag).await.unwrap();
    a.tags().set_block_tags(doc.id, &[tag.id]).await.unwrap();
    let other = new_block(&a, BlockKind::Task, "Relire").await;
    a.links()
        .upsert(&Link::new(other.id, doc.id, "mention", now()).unwrap())
        .await
        .unwrap();
    sync(&a, &mut server).await;

    a.blocks().delete(doc.id).await.unwrap();
    sync(&a, &mut server).await;
    let id = doc.id.to_string();
    let alive: Vec<&(String, String)> = server
        .records
        .iter()
        .filter(|((_, key), (data, _))| key.contains(&id) && data.is_some())
        .map(|(id, _)| id)
        .collect();
    assert!(alive.is_empty(), "{alive:?}");
    assert_eq!(a.sync().pending_count().await.unwrap(), 0);

    sync(&b, &mut server).await;
    assert!(b.blocks().get(other.id).await.unwrap().is_some());
    assert!(b.blocks().get(doc.id).await.unwrap().is_none());
    assert_eq!(b.sync().deferred_count().await.unwrap(), 0);
}

#[tokio::test]
async fn deleting_a_block_whose_doc_changed_elsewhere_still_deletes_the_doc() {
    let (a, b, mut server) = devices().await;
    let doc = new_block(&a, BlockKind::Doc, "Brouillon").await;
    write_doc(&a, doc.id, fixture("base.loro"), "Plan").await;
    sync(&a, &mut server).await;
    sync(&b, &mut server).await;
    write_doc(&b, doc.id, fixture("doc-b.loro"), "Le Plan").await;
    sync(&b, &mut server).await;

    // A's doc delete builds on the old version: refused, the newer one applied, sent again.
    a.blocks().delete(doc.id).await.unwrap();
    sync(&a, &mut server).await;
    assert_eq!(a.sync().pending_count().await.unwrap(), 0);
    let (data, _) = &server.records[&("doc".to_owned(), doc.id.to_string())];
    assert!(data.is_none(), "the doc is a tombstone on the server");
}

#[tokio::test]
async fn a_doc_coming_back_from_its_own_push_stays_rendered() {
    let (a, _, mut server) = devices().await;
    let doc = new_block(&a, BlockKind::Doc, "Plan").await;
    write_doc(&a, doc.id, fixture("base.loro"), "Plan").await;
    sync(&a, &mut server).await;
    a.sync().set_cursor("test", 0).await.unwrap();
    sync(&a, &mut server).await;
    let state = a.docs().render_state(doc.id).await.unwrap().unwrap();
    assert!(!state.stale, "an echo is not news");
}

#[tokio::test]
async fn a_doc_already_here_is_merged_with_what_arrives_not_replaced() {
    use base64::Engine;
    let (a, _, mut server) = devices().await;
    let doc = new_block(&a, BlockKind::Doc, "Plan").await;
    write_doc(&a, doc.id, fixture("doc-a.loro"), "Plan de lancement").await;
    sync(&a, &mut server).await;
    assert_eq!(a.sync().pending_count().await.unwrap(), 0);

    let snapshot = base64::engine::general_purpose::STANDARD.encode(fixture("doc-b.loro"));
    let other = record(
        "doc",
        &doc.id.to_string(),
        Some(fields(&[
            ("snapshot", snapshot.into()),
            ("markdown", "Le Plan".into()),
        ])),
        server.seq + 1,
    );
    a.sync().apply(&[other]).await.unwrap();
    let content = a.docs().get(doc.id).await.unwrap().unwrap();
    assert_eq!(text_of(&content.snapshot.unwrap()), "Le Plan de lancement");
}

#[tokio::test]
async fn a_doc_save_based_on_an_old_version_is_refused() {
    let store = Store::in_memory().await.unwrap();
    let doc = new_block(&store, BlockKind::Doc, "Plan").await;
    let content = |markdown: &str, updated_at: OffsetDateTime| DocContent {
        block_id: doc.id,
        snapshot: Some(fixture("base.loro")),
        markdown: markdown.into(),
        updated_at,
    };
    let first = now();
    assert!(store
        .docs()
        .save_if_version(&content("one", first), &[], None)
        .await
        .unwrap());
    assert!(
        !store
            .docs()
            .save_if_version(&content("again", now()), &[], None)
            .await
            .unwrap(),
        "already written by someone else"
    );
    let version = orbit_store::to_millis(first);
    let second = first + time::Duration::milliseconds(5);
    assert!(store
        .docs()
        .save_if_version(&content("two", second), &[], Some(version))
        .await
        .unwrap());
    assert!(
        !store
            .docs()
            .save_if_version(&content("stale", now()), &[], Some(version))
            .await
            .unwrap(),
        "built on the first version"
    );
    let saved = store.docs().get(doc.id).await.unwrap().unwrap();
    assert_eq!(saved.markdown, "two");
}

#[tokio::test]
async fn another_user_of_the_same_server_gets_nothing_until_the_person_chooses() {
    use orbit_store::sync::SessionStart;
    let (a, _, mut server) = devices().await;
    let local = a.sync();
    assert_eq!(
        local.begin_session("db", "alice").await.unwrap(),
        SessionStart::Continue
    );
    new_block(&a, BlockKind::Task, "Private").await;
    sync(&a, &mut server).await;
    // The test helper keeps its cursor under "test": put it back where the engine keeps it.
    local.set_cursor("db/alice", 7).await.unwrap();
    assert_eq!(local.pending_count().await.unwrap(), 0);

    assert_eq!(
        local.begin_session("db", "bob").await.unwrap(),
        SessionStart::OtherUser
    );
    assert_eq!(
        local.pending_count().await.unwrap(),
        0,
        "nothing queued for bob"
    );
    assert_eq!(
        local.begin_session("db", "bob").await.unwrap(),
        SessionStart::OtherUser,
        "still waiting at the next round"
    );
    assert_eq!(
        local.begin_session("db", "alice").await.unwrap(),
        SessionStart::Continue
    );
    assert_eq!(
        local.cursor("db/alice").await.unwrap(),
        7,
        "alice's place kept"
    );

    local.start_over("db", "bob").await.unwrap();
    assert!(
        local.pending_count().await.unwrap() > 0,
        "chosen: sent to bob"
    );
    assert_eq!(
        local.begin_session("db", "bob").await.unwrap(),
        SessionStart::Continue
    );
}

#[tokio::test]
async fn another_server_database_starts_over() {
    use orbit_store::sync::SessionStart;
    let (a, _, mut server) = devices().await;
    a.sync().begin_session("db", "alice").await.unwrap();
    new_block(&a, BlockKind::Task, "Plan").await;
    sync(&a, &mut server).await;
    a.sync().set_cursor("db/alice", 7).await.unwrap();
    assert_eq!(a.sync().pending_count().await.unwrap(), 0);

    assert_eq!(
        a.sync().begin_session("other-db", "alice").await.unwrap(),
        SessionStart::Reset
    );
    assert!(a.sync().pending_count().await.unwrap() > 0);
    assert_eq!(a.sync().cursor("other-db/alice").await.unwrap(), 0);
}

#[tokio::test]
async fn a_nul_character_is_never_sent_and_does_not_keep_the_change_pending() {
    let (a, _, mut server) = devices().await;
    let block = new_block(&a, BlockKind::Task, "Plan\0 Q1").await;
    let changes = a.sync().changes(100).await.unwrap();
    let sent = changes
        .iter()
        .find(|change| change.key == block.id.to_string());
    assert_eq!(
        sent.unwrap().fields.as_ref().unwrap()["title"],
        serde_json::json!("Plan Q1")
    );
    sync(&a, &mut server).await;
    assert!(a.sync().changes(100).await.unwrap().is_empty());
}
