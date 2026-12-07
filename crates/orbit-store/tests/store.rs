#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

use orbit_core::ports::{BlockRepository, LinkRepository, PropertyRepository, TagRepository};
use orbit_core::{Block, BlockKind, Link, OffsetDateTime, Property, PropertyValue, Tag, Uuid};
use orbit_store::{Store, StoreError};

/// The store keeps millisecond precision, so fixtures must too.
fn now() -> OffsetDateTime {
    let nanos = OffsetDateTime::now_utc().unix_timestamp_nanos();
    OffsetDateTime::from_unix_timestamp_nanos(nanos / 1_000_000 * 1_000_000).unwrap()
}

async fn store() -> Store {
    Store::in_memory().await.unwrap()
}

async fn insert_block(store: &Store, kind: BlockKind, title: &str) -> Block {
    let block = Block::new(kind, title, now());
    store.blocks().insert(&block).await.unwrap();
    block
}

#[tokio::test]
async fn block_round_trips() {
    let store = store().await;
    let block = insert_block(&store, BlockKind::Task, "Write ADR").await;

    assert_eq!(store.blocks().get(block.id).await.unwrap(), Some(block));
    assert_eq!(store.blocks().get(Uuid::now_v7()).await.unwrap(), None);
}

#[tokio::test]
async fn update_persists_archive_and_done() {
    let store = store().await;
    let mut block = insert_block(&store, BlockKind::Task, "Ship").await;

    block.mark_done(now());
    block.archive(now());
    block.rename("Shipped", now());
    store.blocks().update(&block).await.unwrap();

    assert_eq!(store.blocks().get(block.id).await.unwrap(), Some(block));
}

#[tokio::test]
async fn update_of_missing_block_fails() {
    let store = store().await;
    let ghost = Block::new(BlockKind::Doc, "ghost", now());

    let result = store.blocks().update(&ghost).await;
    assert!(matches!(result, Err(StoreError::NotFound(_))));
}

#[tokio::test]
async fn links_are_readable_from_both_ends() {
    let store = store().await;
    let doc = insert_block(&store, BlockKind::Doc, "Plan").await;
    let task = insert_block(&store, BlockKind::Task, "Do it").await;
    let link = Link::new(doc.id, task.id, "see @Do it", now()).unwrap();
    store.links().upsert(&link).await.unwrap();

    assert_eq!(
        store.links().outgoing(doc.id).await.unwrap(),
        vec![link.clone()]
    );
    assert_eq!(store.links().backlinks(task.id).await.unwrap(), vec![link]);
    assert!(store.links().backlinks(doc.id).await.unwrap().is_empty());
}

#[tokio::test]
async fn re_mentioning_replaces_context() {
    let store = store().await;
    let doc = insert_block(&store, BlockKind::Doc, "Plan").await;
    let task = insert_block(&store, BlockKind::Task, "Do it").await;
    let first = Link::new(doc.id, task.id, "first", now()).unwrap();
    let second = Link::new(doc.id, task.id, "second", now()).unwrap();
    store.links().upsert(&first).await.unwrap();
    store.links().upsert(&second).await.unwrap();

    let backlinks = store.links().backlinks(task.id).await.unwrap();
    assert_eq!(backlinks.len(), 1);
    assert_eq!(backlinks[0].context, "second");
    assert_eq!(backlinks[0].created_at, first.created_at);

    store.links().remove(doc.id, task.id).await.unwrap();
    assert!(store.links().backlinks(task.id).await.unwrap().is_empty());
}

#[tokio::test]
async fn deleting_a_block_cascades() {
    let store = store().await;
    let doc = insert_block(&store, BlockKind::Doc, "Plan").await;
    let task = insert_block(&store, BlockKind::Task, "Do it").await;
    let tag = Tag::new("work", "#3366ff").unwrap();
    store.tags().insert(&tag).await.unwrap();
    store.tags().attach(task.id, tag.id).await.unwrap();
    store
        .links()
        .upsert(&Link::new(doc.id, task.id, "", now()).unwrap())
        .await
        .unwrap();
    let priority = Property::new(task.id, "priority", PropertyValue::Number(1.0)).unwrap();
    store.properties().set(&priority).await.unwrap();

    store.blocks().delete(task.id).await.unwrap();

    assert!(store.links().outgoing(doc.id).await.unwrap().is_empty());
    assert!(store.tags().tags_of(task.id).await.unwrap().is_empty());
    assert!(store.properties().list(task.id).await.unwrap().is_empty());
    assert_eq!(store.tags().list().await.unwrap(), vec![tag]);
}

#[tokio::test]
async fn links_require_existing_blocks() {
    let store = store().await;
    let doc = insert_block(&store, BlockKind::Doc, "Plan").await;
    let dangling = Link::new(doc.id, Uuid::now_v7(), "", now()).unwrap();

    assert!(store.links().upsert(&dangling).await.is_err());
}

#[tokio::test]
async fn tags_are_shared_between_blocks() {
    let store = store().await;
    let doc = insert_block(&store, BlockKind::Doc, "Plan").await;
    let mail = insert_block(&store, BlockKind::Mail, "Re: plan").await;
    let work = Tag::new("work", "#3366ff").unwrap();
    let urgent = Tag::new("urgent", "#ff3333").unwrap();
    store.tags().insert(&work).await.unwrap();
    store.tags().insert(&urgent).await.unwrap();

    store.tags().attach(doc.id, work.id).await.unwrap();
    store.tags().attach(doc.id, work.id).await.unwrap();
    store.tags().attach(doc.id, urgent.id).await.unwrap();
    store.tags().attach(mail.id, work.id).await.unwrap();

    assert_eq!(
        store.tags().tags_of(doc.id).await.unwrap(),
        vec![urgent.clone(), work.clone()]
    );
    assert_eq!(
        store.tags().tags_of(mail.id).await.unwrap(),
        vec![work.clone()]
    );

    store.tags().detach(doc.id, urgent.id).await.unwrap();
    assert_eq!(store.tags().tags_of(doc.id).await.unwrap(), vec![work]);
}

#[tokio::test]
async fn tag_names_are_unique_ignoring_case() {
    let store = store().await;
    store
        .tags()
        .insert(&Tag::new("Work", "#000000").unwrap())
        .await
        .unwrap();

    let duplicate = Tag::new("work", "#ffffff").unwrap();
    assert!(store.tags().insert(&duplicate).await.is_err());
}

#[tokio::test]
async fn typed_properties_round_trip() {
    let store = store().await;
    let task = insert_block(&store, BlockKind::Task, "Do it").await;
    let person = insert_block(&store, BlockKind::Person, "Ada").await;
    let properties = [
        Property::new(task.id, "assignee", PropertyValue::Person(person.id)).unwrap(),
        Property::new(task.id, "due", PropertyValue::Date(now())).unwrap(),
        Property::new(task.id, "estimate", PropertyValue::Number(2.5)).unwrap(),
        Property::new(task.id, "note", PropertyValue::Text("hi".into())).unwrap(),
        Property::new(task.id, "priority", PropertyValue::Select("high".into())).unwrap(),
    ];
    for property in &properties {
        store.properties().set(property).await.unwrap();
    }

    assert_eq!(
        store.properties().list(task.id).await.unwrap(),
        properties.to_vec()
    );

    let lowered = Property::new(task.id, "priority", PropertyValue::Select("low".into())).unwrap();
    store.properties().set(&lowered).await.unwrap();
    assert_eq!(
        store.properties().get(task.id, "priority").await.unwrap(),
        Some(lowered)
    );

    store
        .properties()
        .remove(task.id, "priority")
        .await
        .unwrap();
    assert_eq!(
        store.properties().get(task.id, "priority").await.unwrap(),
        None
    );
}

#[tokio::test]
async fn file_database_uses_wal() {
    let dir = std::env::temp_dir().join(format!("orbit-store-{}", Uuid::now_v7()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("orbit.db");

    let store = Store::open(&path).await.unwrap();
    insert_block(&store, BlockKind::Doc, "persisted").await;
    assert!(dir.join("orbit.db-wal").exists());
    drop(store);

    let reopened = Store::open(&path).await.unwrap();
    let blocks = reopened.blocks().list(None, 10).await.unwrap();
    assert_eq!(blocks.len(), 1);

    drop(reopened);
    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test]
async fn lists_recent_unarchived_blocks_by_kind() {
    let store = store().await;
    let old_doc = insert_block(&store, BlockKind::Doc, "old").await;
    let task = insert_block(&store, BlockKind::Task, "task").await;
    let mut archived = insert_block(&store, BlockKind::Doc, "archived").await;
    archived.archive(now());
    store.blocks().update(&archived).await.unwrap();
    let mut fresh_doc = old_doc.clone();
    fresh_doc.rename("renamed", now() + time::Duration::seconds(1));
    store.blocks().update(&fresh_doc).await.unwrap();

    let all = store.blocks().list(None, 10).await.unwrap();
    assert_eq!(
        all.iter().map(|b| b.id).collect::<Vec<_>>(),
        vec![old_doc.id, task.id]
    );

    let docs = store.blocks().list(Some(BlockKind::Doc), 10).await.unwrap();
    assert_eq!(docs, vec![fresh_doc]);

    assert_eq!(store.blocks().list(None, 1).await.unwrap().len(), 1);
}

#[tokio::test]
async fn title_search_is_case_insensitive_and_literal() {
    let store = store().await;
    let plan = insert_block(&store, BlockKind::Doc, "Launch Plan").await;
    let percent = insert_block(&store, BlockKind::Doc, "100% done").await;
    insert_block(&store, BlockKind::Doc, "1000 things").await;
    let underscore = insert_block(&store, BlockKind::Doc, "snake_case").await;
    insert_block(&store, BlockKind::Doc, "snakeXcase").await;

    let found = |query: &'static str| {
        let store = store.clone();
        async move {
            let blocks = store.blocks().search_title(query, 10).await.unwrap();
            blocks.into_iter().map(|b| b.id).collect::<Vec<_>>()
        }
    };

    assert_eq!(found("launch plan").await, vec![plan.id]);
    assert_eq!(found("0%").await, vec![percent.id]);
    assert_eq!(found("e_c").await, vec![underscore.id]);
}

#[tokio::test]
async fn title_search_ignores_accents_and_case() {
    let store = store().await;
    let mut school = insert_block(&store, BlockKind::Doc, "École d'été").await;
    insert_block(&store, BlockKind::Doc, "Ecosystème").await;

    for query in ["école", "ECOLE", "ecole d'ete"] {
        let found = store.blocks().search_title(query, 10).await.unwrap();
        assert_eq!(
            found.iter().map(|b| b.id).collect::<Vec<_>>(),
            vec![school.id],
            "{query}"
        );
    }

    school.rename("Réunion", now());
    store.blocks().update(&school).await.unwrap();
    let found = store.blocks().search_title("reunion", 10).await.unwrap();
    assert_eq!(found.len(), 1);
    assert!(store
        .blocks()
        .search_title("ecole", 10)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn reopening_backfills_search_titles_of_older_rows() {
    let dir = std::env::temp_dir().join(format!("orbit-backfill-{}", Uuid::now_v7()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("orbit.db");
    let store = Store::open(&path).await.unwrap();
    insert_block(&store, BlockKind::Doc, "Évaluation").await;
    drop(store);

    // Simulates a row written before migration 0002 added the folded column.
    let pool = sqlx::SqlitePool::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    sqlx::query("UPDATE blocks SET search_title = ''")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;

    let reopened = Store::open(&path).await.unwrap();
    let found = reopened
        .blocks()
        .search_title("evaluation", 10)
        .await
        .unwrap();
    assert_eq!(found.len(), 1);

    drop(reopened);
    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test]
async fn every_write_bumps_the_change_version() {
    let store = store().await;
    let start = store.change_version().await.unwrap();
    let mut block = insert_block(&store, BlockKind::Doc, "Plan").await;
    let after_insert = store.change_version().await.unwrap();
    assert!(after_insert > start);

    block.rename("Plan v2", now());
    store.blocks().update(&block).await.unwrap();
    assert!(store.change_version().await.unwrap() > after_insert);

    let before_read = store.change_version().await.unwrap();
    store.blocks().list(None, 10).await.unwrap();
    assert_eq!(
        store.change_version().await.unwrap(),
        before_read,
        "reads do not count"
    );
}
