#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

//! Upgrading a populated workspace: nothing lost, every trigger still fires.

use std::path::{Path, PathBuf};

use orbit_store::Store;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::SqlitePool;

fn temp_db() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("orbit-migrate-{}", orbit_core::Uuid::now_v7()));
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("orbit.db")
}

async fn raw(path: &Path) -> SqlitePool {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(true);
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap()
}

async fn count(pool: &SqlitePool, table: &str) -> i64 {
    let (n,): (i64,) = sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
        .fetch_one(pool)
        .await
        .unwrap();
    n
}

/// A workspace stopped at migration 13, with data in every table hanging off `blocks`.
async fn populated_v13(path: &Path) {
    let pool = raw(path).await;
    let mut migrator = sqlx::migrate!("./migrations");
    let all: Vec<_> = migrator
        .migrations
        .iter()
        .filter(|m| m.version <= 13)
        .cloned()
        .collect();
    migrator.migrations = std::borrow::Cow::Owned(all);
    migrator.run(&pool).await.unwrap();
    for statement in [
        "INSERT INTO blocks (id, kind, title, search_title, created_at, updated_at) VALUES
            ('b1', 'task', 'Livrer', 'livrer', 1, 1), ('b2', 'doc', 'Plan', 'plan', 1, 2)",
        "INSERT INTO properties VALUES ('b1', 'status', '\"todo\"')",
        "INSERT INTO tags VALUES ('t1', 'Urgent', '#e66b5b')",
        "INSERT INTO block_tags VALUES ('b1', 't1')",
        "INSERT INTO links VALUES ('b2', 'b1', 'voir', 1)",
        "INSERT INTO doc_contents VALUES ('b2', NULL, 'Plan', 1)",
        "INSERT INTO block_reads VALUES ('b1', 1)",
    ] {
        sqlx::query(statement).execute(&pool).await.unwrap();
    }
    pool.close().await;
}

const CHILDREN: &[&str] = &[
    "blocks",
    "properties",
    "tags",
    "block_tags",
    "links",
    "doc_contents",
    "block_reads",
];

async fn schema_of_blocks(pool: &SqlitePool) -> Vec<(String, String)> {
    sqlx::query_as(
        "SELECT type, name FROM sqlite_master WHERE tbl_name = 'blocks' ORDER BY type, name",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn rebuilding_blocks_keeps_every_row_link_and_trigger() {
    let path = temp_db();
    populated_v13(&path).await;
    let before = raw(&path).await;
    let mut counts = Vec::new();
    for table in CHILDREN {
        counts.push(count(&before, table).await);
    }
    let schema_before = schema_of_blocks(&before).await;
    before.close().await;

    let store = Store::open(&path).await.unwrap();
    drop(store);
    let kept = std::fs::read_dir(path.parent().unwrap())
        .unwrap()
        .filter_map(Result::ok)
        .any(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("orbit.db.before-v")
        });
    assert!(kept, "a copy was kept before migrating");

    let after = raw(&path).await;
    for (table, expected) in CHILDREN.iter().zip(&counts) {
        assert_eq!(count(&after, table).await, *expected, "{table}");
    }
    let broken: Vec<(String, i64, String, i64)> = sqlx::query_as("PRAGMA foreign_key_check")
        .fetch_all(&after)
        .await
        .unwrap();
    assert!(broken.is_empty(), "{broken:?}");
    assert_eq!(
        schema_of_blocks(&after).await,
        schema_before,
        "same indexes and triggers"
    );
    let (sql,): (String,) = sqlx::query_as("SELECT sql FROM sqlite_master WHERE name = 'blocks'")
        .fetch_one(&after)
        .await
        .unwrap();
    assert!(!sql.contains("CHECK"));

    // Writes still reach the change counter, the search queue and the sync outbox.
    let (version,): (i64,) = sqlx::query_as("SELECT version FROM change_counter")
        .fetch_one(&after)
        .await
        .unwrap();
    sqlx::query("DELETE FROM index_queue")
        .execute(&after)
        .await
        .unwrap();
    sqlx::query("DELETE FROM sync_outbox")
        .execute(&after)
        .await
        .unwrap();
    sqlx::query("UPDATE blocks SET title = 'Livrer v2' WHERE id = 'b1'")
        .execute(&after)
        .await
        .unwrap();
    let (bumped,): (i64,) = sqlx::query_as("SELECT version FROM change_counter")
        .fetch_one(&after)
        .await
        .unwrap();
    assert!(bumped > version);
    assert_eq!(count(&after, "index_queue").await, 1);
    assert_eq!(count(&after, "sync_outbox").await, 1);
    // A new kind is accepted; deleting a block still cascades to its children.
    sqlx::query("INSERT INTO blocks (id, kind, title, created_at, updated_at) VALUES ('b3', 'pull_request', 'PR', 1, 1)")
        .execute(&after)
        .await
        .unwrap();
    sqlx::query("DELETE FROM blocks WHERE id = 'b1'")
        .execute(&after)
        .await
        .unwrap();
    assert_eq!(count(&after, "properties").await, 0);
    assert_eq!(count(&after, "links").await, 0);
    std::fs::remove_dir_all(path.parent().unwrap()).ok();
}

#[tokio::test]
async fn only_the_newest_copy_before_migrating_is_kept() {
    let path = temp_db();
    populated_v13(&path).await;
    let dir = path.parent().unwrap();
    for old in ["orbit.db.before-v9.db", "orbit.db.before-v14.db"] {
        std::fs::write(dir.join(old), "old copy").unwrap();
    }
    std::fs::write(dir.join("notes.db.before-v2.db"), "not ours").unwrap();

    let store = Store::open(&path).await.unwrap();
    drop(store);
    let mut copies: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".before-v"))
        .collect();
    copies.sort();
    let latest = sqlx::migrate!("./migrations")
        .iter()
        .map(|m| m.version)
        .max()
        .unwrap();
    assert_eq!(
        copies,
        vec![
            "notes.db.before-v2.db".to_owned(),
            format!("orbit.db.before-v{latest}.db")
        ]
    );
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test]
async fn titles_with_ligatures_are_refolded() {
    let path = temp_db();
    populated_v13(&path).await;
    let pool = raw(&path).await;
    sqlx::query(
        "INSERT INTO blocks (id, kind, title, search_title, created_at, updated_at)
         VALUES (?, 'doc', 'Sœur', 'sœur', 1, 1)",
    )
    .bind(orbit_core::Uuid::now_v7().to_string())
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;

    let store = Store::open(&path).await.unwrap();
    let (folded,): (String,) =
        sqlx::query_as("SELECT search_title FROM blocks WHERE title = 'Sœur'")
            .fetch_one(&raw(&path).await)
            .await
            .unwrap();
    drop(store);
    assert_eq!(folded, "soeur");
    std::fs::remove_dir_all(path.parent().unwrap()).ok();
}

#[tokio::test]
async fn existing_accounts_get_their_provider() {
    let path = temp_db();
    let pool = raw(&path).await;
    let mut migrator = sqlx::migrate!("./migrations");
    let before: Vec<_> = migrator
        .migrations
        .iter()
        .filter(|m| m.version < 25)
        .cloned()
        .collect();
    migrator.migrations = std::borrow::Cow::Owned(before);
    migrator.run(&pool).await.unwrap();
    for (id, email, host, auth) in [
        (
            "01900000-0000-7000-8000-000000000001",
            "me@gmail.com",
            "imap.gmail.com",
            "google",
        ),
        (
            "01900000-0000-7000-8000-000000000002",
            "me@icloud.com",
            "imap.mail.me.com",
            "password",
        ),
        (
            "01900000-0000-7000-8000-000000000003",
            "me@ik.me",
            "mail.infomaniak.com",
            "password",
        ),
    ] {
        sqlx::query(
            "INSERT INTO mail_accounts (id, name, email, username, imap_host, imap_port,
                 imap_security, smtp_host, smtp_port, smtp_security, created_at, auth)
             VALUES (?, 'Me', ?, ?, ?, 993, 'tls', 'smtp', 465, 'tls', 1, ?)",
        )
        .bind(id)
        .bind(email)
        .bind(email)
        .bind(host)
        .bind(auth)
        .execute(&pool)
        .await
        .unwrap();
    }
    pool.close().await;

    let store = Store::open(&path).await.unwrap();
    let providers: Vec<(String, bool)> = store
        .mail()
        .accounts()
        .await
        .unwrap()
        .into_iter()
        .map(|account| (account.provider, account.has_mail))
        .collect();
    assert_eq!(
        providers,
        [
            ("google".to_owned(), true),
            ("icloud".to_owned(), true),
            ("imap".to_owned(), true)
        ]
    );
}
