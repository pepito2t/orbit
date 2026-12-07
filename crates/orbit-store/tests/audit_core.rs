#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

//! Targeted block writes, home feed filters, index queue recovery, title folding, backups.

use orbit_core::ports::{BlockRepository, DocRepository};
use orbit_core::{Block, BlockKind, DocContent, OffsetDateTime, TaskStatus, Uuid};
use orbit_store::workspace::{
    home_feed, set_archived, set_task_status, take_index_batch, touch, ReadFilter,
};
use orbit_store::Store;

async fn block(store: &Store, kind: BlockKind, title: &str) -> Block {
    let block = Block::new(kind, title, OffsetDateTime::now_utc());
    store.blocks().insert(&block).await.unwrap();
    block
}

fn markdown_only(block: Uuid, markdown: &str) -> DocContent {
    DocContent {
        block_id: block,
        snapshot: None,
        markdown: markdown.into(),
        updated_at: OffsetDateTime::now_utc(),
    }
}

#[tokio::test]
async fn targeted_writes_keep_the_columns_they_do_not_own() {
    let store = Store::in_memory().await.unwrap();
    let task = block(&store, BlockKind::Task, "Livrer").await;
    // Claude closes the task while the user archives it from another pane.
    set_task_status(&store, task.id, TaskStatus::Done)
        .await
        .unwrap();
    set_archived(&store, task.id, true).await.unwrap();
    touch(&store, task.id).await.unwrap();
    store
        .blocks()
        .set_title(task.id, "Livrer v2", OffsetDateTime::now_utc())
        .await
        .unwrap();
    let stored = store.blocks().get(task.id).await.unwrap().unwrap();
    assert!(stored.done_at.is_some(), "archiving kept the closing");
    assert!(stored.archived_at.is_some(), "touch kept the archiving");
    assert_eq!(stored.title, "Livrer v2");

    let first_done = stored.done_at;
    set_task_status(&store, task.id, TaskStatus::Done)
        .await
        .unwrap();
    let again = store.blocks().get(task.id).await.unwrap().unwrap();
    assert_eq!(
        again.done_at, first_done,
        "closing twice keeps the first time"
    );
    assert!(store
        .blocks()
        .touch(Uuid::now_v7(), OffsetDateTime::now_utc())
        .await
        .is_err());
}

#[tokio::test]
async fn home_feed_filters_before_the_limit() {
    let store = Store::in_memory().await.unwrap();
    let doc = block(&store, BlockKind::Doc, "Plan").await;
    store.mark_read(doc.id).await.unwrap();
    std::thread::sleep(std::time::Duration::from_millis(2));
    for index in 0..2_100 {
        block(&store, BlockKind::MailThread, &format!("Fil {index}")).await;
    }
    let docs = home_feed(&store, ReadFilter::All, &[BlockKind::Doc], 2_000)
        .await
        .unwrap();
    assert_eq!(docs.len(), 1);
    assert_eq!(docs[0].0.block.id, doc.id);
    assert!(!docs[0].1, "read");
    let read = home_feed(&store, ReadFilter::Read, &[], 2_000)
        .await
        .unwrap();
    assert_eq!(
        read.len(),
        1,
        "the only read block, behind 2,100 unread ones"
    );
    let unread = home_feed(&store, ReadFilter::Unread, &[BlockKind::MailThread], 2_000)
        .await
        .unwrap();
    assert_eq!(unread.len(), 2_000);
    assert!(unread.iter().all(|(_, unread)| *unread));
}

#[tokio::test]
async fn markdown_only_saves_keep_the_last_snapshot() {
    let store = Store::in_memory().await.unwrap();
    let doc = block(&store, BlockKind::Doc, "Plan").await;
    let mut saved = markdown_only(doc.id, "v1");
    saved.snapshot = Some(vec![1, 2, 3]);
    store.docs().save(&saved, &[]).await.unwrap();
    assert_eq!(store.docs().base_snapshot(doc.id).await.unwrap(), None);

    // Claude writes twice through MCP: the editor's last snapshot stays available.
    for markdown in ["v2", "v3"] {
        store
            .docs()
            .save(&markdown_only(doc.id, markdown), &[])
            .await
            .unwrap();
        assert_eq!(
            store.docs().base_snapshot(doc.id).await.unwrap(),
            Some(vec![1, 2, 3])
        );
        let stored = store.docs().get(doc.id).await.unwrap().unwrap();
        assert_eq!(stored.snapshot, None, "sync still sees Markdown only");
    }

    saved.snapshot = Some(vec![4]);
    store.docs().save(&saved, &[]).await.unwrap();
    assert_eq!(store.docs().base_snapshot(doc.id).await.unwrap(), None);
}

#[tokio::test]
async fn titles_fold_ligatures_like_the_full_text_index() {
    let store = Store::in_memory().await.unwrap();
    block(&store, BlockKind::Doc, "Cœur de l'Ægée, Straße").await;
    for query in ["coeur", "aegee", "strasse", "cœur"] {
        let found = store.blocks().search_title(query, 10).await.unwrap();
        assert_eq!(found.len(), 1, "{query}");
    }
}

#[tokio::test]
async fn requeued_ids_are_taken_again() {
    let store = Store::in_memory().await.unwrap();
    let doc = block(&store, BlockKind::Doc, "Plan").await;
    let taken = store.take_index_queue(10).await.unwrap();
    assert_eq!(taken, vec![doc.id]);
    assert!(store.take_index_queue(10).await.unwrap().is_empty());
    store.requeue_index(&taken).await.unwrap();
    store.requeue_index(&taken).await.unwrap();
    assert_eq!(store.take_index_queue(10).await.unwrap(), vec![doc.id]);
}

#[tokio::test]
async fn a_failed_index_batch_goes_back_to_the_queue() {
    let dir = std::env::temp_dir().join(format!("orbit-index-{}", Uuid::now_v7()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("orbit.db");
    let store = Store::open(&path).await.unwrap();
    let doc = block(&store, BlockKind::Doc, "Plan").await;
    // A row this version cannot read makes loading the batch fail after the ids were taken.
    let raw = sqlx::SqlitePool::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    sqlx::query("UPDATE blocks SET created_at = 9000000000000000000 WHERE id = ?")
        .bind(doc.id.to_string())
        .execute(&raw)
        .await
        .unwrap();
    raw.close().await;

    assert!(take_index_batch(&store, 10).await.is_err());
    assert_eq!(store.take_index_queue(10).await.unwrap(), vec![doc.id]);
    std::fs::remove_dir_all(&dir).ok();
}
