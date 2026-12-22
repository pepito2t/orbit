#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

use orbit_core::ports::{
    BlockRepository, DocRepository, LinkRepository, PropertyRepository, TagRepository,
    VaultRepository,
};
use orbit_core::{
    Block, BlockKind, DocContent, Link, OffsetDateTime, Property, PropertyValue, Tag, Uuid, Vault,
    VaultFile,
};
use orbit_store::{NewNotification, Store};

fn now() -> OffsetDateTime {
    let nanos = OffsetDateTime::now_utc().unix_timestamp_nanos();
    OffsetDateTime::from_unix_timestamp_nanos(nanos / 1_000_000 * 1_000_000).unwrap()
}

async fn block(store: &Store, kind: BlockKind, title: &str) -> Block {
    let block = Block::new(kind, title, now());
    store.blocks().insert(&block).await.unwrap();
    block
}

fn content(block: &Block, markdown: &str, snapshot: Option<Vec<u8>>) -> DocContent {
    DocContent {
        block_id: block.id,
        snapshot,
        markdown: markdown.into(),
        updated_at: now(),
    }
}

#[tokio::test]
async fn saving_a_doc_replaces_its_outgoing_links() {
    let store = Store::in_memory().await.unwrap();
    let doc = block(&store, BlockKind::Doc, "Plan").await;
    let task = block(&store, BlockKind::Task, "Ship").await;
    let other = block(&store, BlockKind::Task, "Test").await;
    let link = |target: &Block| Link::new(doc.id, target.id, "see", now()).unwrap();

    let first = content(&doc, "see @Ship and @Test", Some(vec![1, 2, 3]));
    store
        .docs()
        .save(&first, &[link(&task), link(&other)])
        .await
        .unwrap();
    assert_eq!(store.docs().get(doc.id).await.unwrap(), Some(first));
    assert_eq!(store.links().outgoing(doc.id).await.unwrap().len(), 2);

    let second = content(&doc, "only @Ship now", Some(vec![4]));
    store.docs().save(&second, &[link(&task)]).await.unwrap();
    let outgoing = store.links().outgoing(doc.id).await.unwrap();
    assert_eq!(
        outgoing.iter().map(|l| l.target).collect::<Vec<_>>(),
        vec![task.id]
    );
    assert!(store.links().backlinks(other.id).await.unwrap().is_empty());
}

#[tokio::test]
async fn saving_skips_links_to_missing_blocks() {
    let store = Store::in_memory().await.unwrap();
    let doc = block(&store, BlockKind::Doc, "Plan").await;
    let gone = Link::new(doc.id, Uuid::now_v7(), "", now()).unwrap();

    store
        .docs()
        .save(&content(&doc, "", None), &[gone])
        .await
        .unwrap();
    assert!(store.links().outgoing(doc.id).await.unwrap().is_empty());
}

#[tokio::test]
async fn reads_properties_tags_and_blocks_in_batches() {
    let store = Store::in_memory().await.unwrap();
    let a = block(&store, BlockKind::Task, "A").await;
    let b = block(&store, BlockKind::Task, "B").await;
    let c = block(&store, BlockKind::Task, "C").await;
    let urgent = Tag::new("urgent", "#ff0000").unwrap();
    let work = Tag::new("work", "#0000ff").unwrap();
    store.tags().insert(&urgent).await.unwrap();
    store.tags().insert(&work).await.unwrap();
    store
        .tags()
        .set_block_tags(a.id, &[urgent.id, work.id])
        .await
        .unwrap();
    store.tags().set_block_tags(b.id, &[work.id]).await.unwrap();
    store.tags().set_block_tags(a.id, &[work.id]).await.unwrap();
    let status = |block: &Block, value: &str| {
        Property::new(block.id, "status", PropertyValue::Select(value.into())).unwrap()
    };
    store.properties().set(&status(&a, "done")).await.unwrap();
    store.properties().set(&status(&c, "todo")).await.unwrap();

    let mut found = store
        .blocks()
        .get_many(&[a.id, b.id, Uuid::now_v7()])
        .await
        .unwrap();
    found.sort_by_key(|block| block.id);
    assert_eq!(found, vec![a.clone(), b.clone()]);

    let properties = store
        .properties()
        .list_for_blocks(&[a.id, b.id])
        .await
        .unwrap();
    assert_eq!(properties, vec![status(&a, "done")]);

    let mut tags = store
        .tags()
        .tags_for_blocks(&[a.id, b.id, c.id])
        .await
        .unwrap();
    tags.sort_by_key(|(block, _)| *block);
    assert_eq!(tags, vec![(a.id, work.clone()), (b.id, work)]);
}

#[tokio::test]
async fn vaults_track_files_and_removing_one_deletes_its_docs() {
    let store = Store::in_memory().await.unwrap();
    let vault = Vault {
        id: Uuid::now_v7(),
        path: "/notes".into(),
        name: "notes".into(),
        notes: false,
    };
    store.vaults().insert(&vault).await.unwrap();
    let note = block(&store, BlockKind::Doc, "Plan").await;
    let own_doc = block(&store, BlockKind::Doc, "Orbit doc").await;
    let mut file = VaultFile {
        block_id: note.id,
        vault_id: vault.id,
        rel_path: "Projets/Plan.md".into(),
        modified_ms: 1,
    };
    store.vaults().upsert_file(&file).await.unwrap();
    file.modified_ms = 2;
    store.vaults().upsert_file(&file).await.unwrap();

    assert_eq!(store.vaults().list().await.unwrap(), vec![vault.clone()]);
    assert_eq!(
        store.vaults().files(vault.id).await.unwrap(),
        vec![file.clone()]
    );
    assert_eq!(
        store.vaults().file_of_block(note.id).await.unwrap(),
        Some(file)
    );
    assert_eq!(
        store.vaults().file_of_block(own_doc.id).await.unwrap(),
        None
    );

    store.vaults().remove(vault.id).await.unwrap();
    assert!(store.vaults().list().await.unwrap().is_empty());
    assert_eq!(store.blocks().get(note.id).await.unwrap(), None);
    assert!(store.blocks().get(own_doc.id).await.unwrap().is_some());
}

#[tokio::test]
async fn live_files_are_sorted_by_path_and_leave_archived_docs_out() {
    let store = Store::in_memory().await.unwrap();
    let vault = Vault {
        id: Uuid::now_v7(),
        path: "/notes".into(),
        name: "notes".into(),
        notes: false,
    };
    store.vaults().insert(&vault).await.unwrap();
    let mut ids = Vec::new();
    for path in ["Projets/Plan.md", "Inbox.md", "Archives/Old.md"] {
        let doc = block(&store, BlockKind::Doc, path).await;
        let file = VaultFile {
            block_id: doc.id,
            vault_id: vault.id,
            rel_path: path.into(),
            modified_ms: 1,
        };
        store.vaults().upsert_file(&file).await.unwrap();
        ids.push(doc.id);
    }
    orbit_store::workspace::set_archived(&store, ids[2], true)
        .await
        .unwrap();
    assert_eq!(
        store.vaults().live_files(vault.id).await.unwrap(),
        vec![
            (ids[1], "Inbox.md".to_owned()),
            (ids[0], "Projets/Plan.md".to_owned())
        ]
    );
}

#[tokio::test]
async fn writes_queue_blocks_for_indexing_and_skip_archived_ones() {
    use orbit_store::workspace::take_index_batch;
    let store = Store::in_memory().await.unwrap();
    let doc = block(&store, BlockKind::Doc, "Plan").await;
    let gone = block(&store, BlockKind::Doc, "Archivé").await;
    let tag = Tag::new("work", "#0000ff").unwrap();
    store.tags().insert(&tag).await.unwrap();
    store
        .tags()
        .set_block_tags(doc.id, &[tag.id])
        .await
        .unwrap();
    store
        .docs()
        .save(&content(&doc, "Corps du plan", None), &[])
        .await
        .unwrap();
    store
        .blocks()
        .set_archived(gone.id, true, now())
        .await
        .unwrap();

    let (sources, removed) = take_index_batch(&store, 100).await.unwrap();
    assert_eq!(sources.len(), 1);
    assert_eq!(sources[0].body, "Corps du plan");
    assert_eq!(sources[0].tags, vec!["work"]);
    assert_eq!(removed, vec![gone.id]);
    assert_eq!(
        take_index_batch(&store, 100).await.unwrap(),
        (vec![], vec![]),
        "queue drained"
    );

    store.blocks().delete(doc.id).await.unwrap();
    let (_, removed) = take_index_batch(&store, 100).await.unwrap();
    assert_eq!(removed, vec![doc.id]);
}

#[tokio::test]
async fn home_feed_shows_open_work_with_unread_state() {
    use orbit_core::TaskStatus;
    use orbit_store::workspace::{home_feed, set_archived, set_task_status, ReadFilter};
    let store = Store::in_memory().await.unwrap();
    let doc = block(&store, BlockKind::Doc, "Plan").await;
    block(&store, BlockKind::Task, "Ship").await;
    let done = block(&store, BlockKind::Task, "Done").await;
    let archived = block(&store, BlockKind::Doc, "Old").await;
    set_task_status(&store, done.id, TaskStatus::Done)
        .await
        .unwrap();
    set_archived(&store, archived.id, true).await.unwrap();
    store.mark_read(doc.id).await.unwrap();

    let titles = |items: Vec<(orbit_core::BlockSummary, bool)>| {
        let mut titles: Vec<(String, bool)> = items
            .into_iter()
            .map(|(s, unread)| (s.block.title, unread))
            .collect();
        titles.sort();
        titles
    };
    let all = home_feed(&store, ReadFilter::All, &[], 100).await.unwrap();
    assert_eq!(
        titles(all),
        vec![("Plan".into(), false), ("Ship".into(), true)]
    );
    let unread = home_feed(&store, ReadFilter::Unread, &[], 100)
        .await
        .unwrap();
    assert_eq!(titles(unread), vec![("Ship".into(), true)]);
    let docs = home_feed(&store, ReadFilter::All, &[BlockKind::Doc], 100)
        .await
        .unwrap();
    assert_eq!(titles(docs), vec![("Plan".into(), false)]);

    // A change after reading makes it unread again; unarchiving brings it back.
    std::thread::sleep(std::time::Duration::from_millis(5));
    orbit_store::workspace::touch(&store, doc.id).await.unwrap();
    set_archived(&store, archived.id, false).await.unwrap();
    let unread = home_feed(&store, ReadFilter::Unread, &[], 100)
        .await
        .unwrap();
    assert_eq!(
        titles(unread),
        vec![
            ("Old".into(), true),
            ("Plan".into(), true),
            ("Ship".into(), true)
        ]
    );
}

#[tokio::test]
async fn notifications_are_created_once_until_resolved() {
    let store = Store::in_memory().await.unwrap();
    let task = block(&store, BlockKind::Task, "Ship").await;
    let notifications = store.notifications();
    let due = NewNotification {
        source: "task.due",
        block_id: Some(task.id),
        dedupe_key: "task_due:x:2026-12-08",
    };
    assert!(notifications.create_once(due).await.unwrap().is_some());
    assert!(notifications.create_once(due).await.unwrap().is_none());
    let other = notifications
        .create_once(NewNotification {
            block_id: None,
            dedupe_key: "other",
            ..due
        })
        .await
        .unwrap();
    assert!(other.is_some());

    assert!(notifications.resolve("other").await.unwrap());
    assert!(notifications
        .create_once(NewNotification {
            dedupe_key: "other",
            ..due
        })
        .await
        .unwrap()
        .is_some());

    let cutoff = OffsetDateTime::now_utc() + time::Duration::seconds(1);
    assert_eq!(
        notifications
            .prune_before(cutoff - time::Duration::days(90))
            .await
            .unwrap(),
        0
    );
    assert_eq!(notifications.prune_before(cutoff).await.unwrap(), 2);
    assert!(notifications.create_once(due).await.unwrap().is_some());

    #[derive(serde::Serialize, serde::Deserialize, Default, PartialEq, Debug)]
    struct Rules {
        dnd: bool,
    }
    assert_eq!(
        store.setting::<Rules>("rules").await.unwrap(),
        Rules::default()
    );
    store
        .set_setting("rules", &Rules { dnd: true })
        .await
        .unwrap();
    assert_eq!(
        store.setting::<Rules>("rules").await.unwrap(),
        Rules { dnd: true }
    );
}

#[tokio::test]
async fn a_task_reminder_keeps_its_time_of_day() {
    let store = Store::in_memory().await.unwrap();
    let task = block(&store, BlockKind::Task, "Call Camille").await;
    let at = orbit_core::OffsetDateTime::from_unix_timestamp(1_765_200_600).unwrap();
    orbit_store::workspace::set_task_reminder(&store, task.id, Some(at))
        .await
        .unwrap();
    let summary = orbit_store::workspace::summarize(&store, vec![task.clone()])
        .await
        .unwrap()
        .remove(0);
    assert_eq!(summary.remind_at.as_deref(), Some("2025-12-08T13:30:00Z"));
    orbit_store::workspace::set_task_reminder(&store, task.id, None)
        .await
        .unwrap();
    let summary = orbit_store::workspace::summarize(&store, vec![task])
        .await
        .unwrap()
        .remove(0);
    assert_eq!(summary.remind_at, None);
}

#[tokio::test]
async fn assignees_and_favourites_show_in_summaries() {
    use orbit_store::workspace::{list_favorites, set_favorite, set_task_assignees, summarize};
    let store = Store::in_memory().await.unwrap();
    let task = block(&store, BlockKind::Task, "Ship it").await;
    let doc = block(&store, BlockKind::Doc, "Plan").await;
    set_task_assignees(
        &store,
        task.id,
        &["Maya".into(), " maya".into(), "Sam".into()],
    )
    .await
    .unwrap();
    let summary = summarize(&store, vec![task.clone()])
        .await
        .unwrap()
        .remove(0);
    assert_eq!(summary.assignees, ["Maya", "Sam"]);
    set_task_assignees(&store, task.id, &[]).await.unwrap();
    let summary = summarize(&store, vec![task]).await.unwrap().remove(0);
    assert!(summary.assignees.is_empty());

    assert!(list_favorites(&store).await.unwrap().is_empty());
    set_favorite(&store, doc.id, true).await.unwrap();
    let favorites = list_favorites(&store).await.unwrap();
    assert_eq!(favorites.len(), 1);
    assert!(favorites[0].favorite);
    set_favorite(&store, doc.id, false).await.unwrap();
    assert!(list_favorites(&store).await.unwrap().is_empty());
}

#[tokio::test]
async fn notes_folder_docs_are_orbit_docs_and_sync_as_blocks() {
    use orbit_store::workspace::summarize;
    let store = Store::in_memory().await.unwrap();
    let notes = Vault {
        id: Uuid::now_v7(),
        path: "/Orbit".into(),
        name: "orbit/notes".into(),
        notes: true,
    };
    store.vaults().insert(&notes).await.unwrap();
    assert_eq!(
        store.vaults().notes_folder().await.unwrap(),
        Some(notes.clone())
    );
    let second = Vault {
        id: Uuid::now_v7(),
        path: "/Other".into(),
        ..notes.clone()
    };
    assert!(
        store.vaults().insert(&second).await.is_err(),
        "one notes folder"
    );

    let doc = block(&store, BlockKind::Doc, "Plan").await;
    let file = VaultFile {
        block_id: doc.id,
        vault_id: notes.id,
        rel_path: "Plan.md".into(),
        modified_ms: 1,
    };
    store.vaults().upsert_file(&file).await.unwrap();
    let summary = summarize(&store, vec![doc.clone()]).await.unwrap();
    assert!(
        !summary[0].in_vault,
        "mentioned as an orbit:// link, renamable"
    );
    assert!(store.docs().docs_without_file().await.unwrap().is_empty());
    let pending = store.sync().changes(500).await.unwrap();
    assert!(
        pending
            .iter()
            .any(|c| c.entity == "block" && c.key == doc.id.to_string()),
        "unlike vault notes, the block syncs"
    );

    store
        .vaults()
        .set_path(notes.id, "/Moved/Orbit")
        .await
        .unwrap();
    assert_eq!(
        store.vaults().notes_folder().await.unwrap().unwrap().path,
        "/Moved/Orbit"
    );
}

#[tokio::test]
async fn a_file_edit_is_taken_only_while_orbit_has_not_written_the_file_since() {
    let store = Store::in_memory().await.unwrap();
    let notes = Vault {
        id: Uuid::now_v7(),
        path: "/Orbit".into(),
        name: "orbit/notes".into(),
        notes: true,
    };
    store.vaults().insert(&notes).await.unwrap();
    let doc = block(&store, BlockKind::Doc, "Plan").await;
    let saved = content(&doc, "Plan", Some(vec![1]));
    store.docs().save(&saved, &[]).await.unwrap();
    let file = |modified_ms| VaultFile {
        block_id: doc.id,
        vault_id: notes.id,
        rel_path: "Plan.md".into(),
        modified_ms,
    };
    store.vaults().upsert_file(&file(1)).await.unwrap();

    // The scan read the file at time 2, but an editor save wrote it at time 3 meanwhile.
    store.vaults().upsert_file(&file(3)).await.unwrap();
    let edit = Some(("Plan two", Some("4@1")));
    assert!(!store
        .docs()
        .take_file(&file(2), 1, edit, None)
        .await
        .unwrap());
    let state = store.docs().render_state(doc.id).await.unwrap().unwrap();
    assert_eq!((state.file_edit, state.file_version), (None, None));
    let recorded = store.vaults().file_of_block(doc.id).await.unwrap().unwrap();
    assert_eq!(recorded.modified_ms, 3);

    // Nothing written since: the edit and the file's new time are taken together.
    assert!(store
        .docs()
        .take_file(&file(4), 3, edit, None)
        .await
        .unwrap());
    let state = store.docs().render_state(doc.id).await.unwrap().unwrap();
    assert_eq!(state.file_edit.as_deref(), Some("Plan two"));
    assert_eq!(state.file_version.as_deref(), Some("4@1"));
    let recorded = store.vaults().file_of_block(doc.id).await.unwrap().unwrap();
    assert_eq!(recorded.modified_ms, 4);
}
