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

async fn migrate_to(pool: &SqlitePool, version: i64) {
    let mut migrator = sqlx::migrate!("./migrations");
    let all: Vec<_> = migrator
        .migrations
        .iter()
        .filter(|m| m.version <= version)
        .cloned()
        .collect();
    migrator.migrations = std::borrow::Cow::Owned(all);
    migrator.run(pool).await.unwrap();
}

/// A workspace stopped at migration 13, with data in every table hanging off `blocks`.
async fn populated_v13(path: &Path) {
    let pool = raw(path).await;
    migrate_to(&pool, 13).await;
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
    let mut schema_before = schema_of_blocks(&before).await;
    // Migration 51 drops the triggers of the former sync.
    schema_before.retain(|(_, name)| !name.ends_with("_synced"));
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

    // Writes still reach the change counter, and the search queue.
    let (version,): (i64,) = sqlx::query_as("SELECT version FROM change_counter")
        .fetch_one(&after)
        .await
        .unwrap();
    sqlx::query("DELETE FROM index_queue")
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
async fn dropping_the_former_sync_keeps_the_workspace() {
    let path = temp_db();
    populated_v13(&path).await;
    let before = raw(&path).await;
    migrate_to(&before, 50).await;
    sqlx::query("UPDATE blocks SET title = 'Livrer v2' WHERE id = 'b1'")
        .execute(&before)
        .await
        .unwrap();
    assert!(count(&before, "sync_outbox").await > 0);
    let mut counts = Vec::new();
    for table in CHILDREN {
        counts.push(count(&before, table).await);
    }
    before.close().await;

    drop(Store::open(&path).await.unwrap());

    let after = raw(&path).await;
    for (table, expected) in CHILDREN.iter().zip(&counts) {
        assert_eq!(count(&after, table).await, *expected, "{table}");
    }
    let left: Vec<(String,)> = sqlx::query_as(
        "SELECT name FROM sqlite_master WHERE name GLOB 'sync_*' OR name GLOB '*_synced'
            OR name = 'vault_sync_base'",
    )
    .fetch_all(&after)
    .await
    .unwrap();
    assert!(left.is_empty(), "{left:?}");
    for statement in [
        "UPDATE blocks SET title = 'Livrer v3' WHERE id = 'b1'",
        "UPDATE doc_contents SET markdown = 'Plan v2' WHERE block_id = 'b2'",
        "DELETE FROM block_tags WHERE block_id = 'b1'",
    ] {
        sqlx::query(statement).execute(&after).await.unwrap();
    }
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

/// Mail as Orbit 0027 stored it: one server position per message, and moves named by action.
async fn populated_mail_v27(path: &Path) {
    let pool = raw(path).await;
    let mut migrator = sqlx::migrate!("./migrations");
    let before: Vec<_> = migrator
        .migrations
        .iter()
        .filter(|m| m.version <= 27)
        .cloned()
        .collect();
    migrator.migrations = std::borrow::Cow::Owned(before);
    migrator.run(&pool).await.unwrap();
    for statement in [
        "INSERT INTO mail_accounts (id, name, email, username, imap_host, imap_port,
             imap_security, smtp_host, smtp_port, smtp_security, created_at)
         VALUES ('01900000-0000-7000-8000-00000000000a', 'Me', 'me@x.ch', 'me@x.ch', 'imap.x.ch',
                 993, 'tls', 'smtp.x.ch', 465, 'tls', 1)",
        "INSERT INTO mail_folders VALUES
             ('01900000-0000-7000-8000-00000000000a', 'inbox', 'INBOX', 7, 30),
             ('01900000-0000-7000-8000-00000000000a', 'sent', 'Sent', 3, 4),
             ('01900000-0000-7000-8000-00000000000a', 'archive', 'Archive', 0, 0),
             ('01900000-0000-7000-8000-00000000000a', 'trash', 'Trash', 0, 0)",
    ] {
        sqlx::query(statement).execute(&pool).await.unwrap();
    }
    // (thread, archived, trashed, message folder, uid, pending action)
    type Old = (
        u8,
        bool,
        bool,
        Option<&'static str>,
        Option<i64>,
        Option<&'static str>,
    );
    let threads: [Old; 7] = [
        (1, false, false, Some("INBOX"), Some(10), None),
        (2, true, false, Some("INBOX"), Some(11), Some("archive")),
        (3, true, false, Some("Archive"), None, None),
        (4, true, false, None, None, None),
        (5, true, true, Some("INBOX"), Some(12), Some("trash")),
        (6, true, false, Some("INBOX"), Some(13), None),
        (7, false, false, Some("INBOX"), Some(14), Some("star")),
    ];
    for (n, archived, trashed, folder, uid, action) in threads {
        let thread = format!("01900000-0000-7000-8000-0000000001{n:02}");
        let message = format!("01900000-0000-7000-8000-0000000002{n:02}");
        sqlx::query(
            "INSERT INTO blocks (id, kind, title, search_title, created_at, updated_at, archived_at)
             VALUES (?, 'mail_thread', ?, '', 1, 1, ?)",
        )
        .bind(&thread)
        .bind(format!("Thread {n}"))
        .bind(archived.then_some(5))
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO mail_threads (block_id, account_id, thread_key, category, last_at, trashed)
             VALUES (?, '01900000-0000-7000-8000-00000000000a', ?, 'signal', 1, ?)",
        )
        .bind(&thread)
        .bind(format!("key-{n}"))
        .bind(trashed)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO mail_messages (id, thread_id, account_id, folder, uid, message_id,
                 subject, from_address, to_json, cc_json, references_json, sent_at, body,
                 attachments_json, truncated, seen, outgoing)
             VALUES (?, ?, '01900000-0000-7000-8000-00000000000a', ?, ?, ?, 'S', 'a@x.ch',
                     '[]', '[]', '[]', 1, 'body', '[]', 0, 0, 0)",
        )
        .bind(&message)
        .bind(&thread)
        .bind(folder)
        .bind(uid)
        .bind(format!("m{n}@x.ch"))
        .execute(&pool)
        .await
        .unwrap();
        if let Some(action) = action {
            sqlx::query(
                "INSERT INTO mail_pending (message_id, action, created_at) VALUES (?, ?, 1)",
            )
            .bind(&message)
            .bind(action)
            .execute(&pool)
            .await
            .unwrap();
        }
    }
    pool.close().await;
}

#[tokio::test]
async fn mail_positions_become_memberships_without_losing_anything() {
    use orbit_store::mail::{Mailbox, ACTION_MOVE};
    let path = temp_db();
    populated_mail_v27(&path).await;
    let account = orbit_core::Uuid::parse_str("01900000-0000-7000-8000-00000000000a").unwrap();

    for _ in 0..2 {
        // Opening twice runs the migration once: nothing doubles.
        let store = Store::open(&path).await.unwrap();
        let pool = raw(&path).await;
        assert_eq!(count(&pool, "mail_messages").await, 7);
        assert_eq!(count(&pool, "mail_memberships").await, 6);
        let (positioned,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM mail_messages WHERE folder IS NOT NULL OR uid IS NOT NULL",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(positioned, 0, "the old columns are no longer used");
        let arrivals: Vec<(String, Option<i64>)> =
            sqlx::query_as("SELECT name, arrivals_from FROM mail_folders ORDER BY name")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            arrivals,
            [
                ("Archive".to_owned(), None),
                ("INBOX".to_owned(), Some(31)),
                ("Sent".to_owned(), Some(5)),
                ("Trash".to_owned(), None)
            ],
            "rules take what comes after the mail already synced"
        );
        pool.close().await;

        let inbox = store
            .mail()
            .folder(account, "inbox")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (
                inbox.name.as_str(),
                inbox.cursor.uid_validity,
                inbox.cursor.last_uid
            ),
            ("INBOX", 7, 30),
            "download cursors kept"
        );
        let pending = store.mail().pending(account).await.unwrap();
        let moves: Vec<(Option<&str>, Option<u32>, Option<&str>)> = pending
            .iter()
            .filter(|action| action.action == ACTION_MOVE)
            .map(|action| {
                (
                    action.folder.as_deref(),
                    action.uid,
                    action.target.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            moves,
            [
                (Some("INBOX"), Some(11), Some("Archive")),
                (Some("INBOX"), Some(12), Some("Trash")),
            ],
            "waiting moves converted; nothing new is sent to the server"
        );
        assert!(pending.iter().any(|action| action.action == "star"));

        let titles = |mailbox| {
            let store = store.clone();
            async move {
                let mut titles: Vec<String> = store
                    .mail()
                    .mailbox_threads(mailbox, None, None, 50)
                    .await
                    .unwrap()
                    .into_iter()
                    .map(|thread| thread.subject)
                    .collect();
                titles.sort();
                titles
            }
        };
        assert_eq!(
            titles(Mailbox::Inbox).await,
            ["Thread 1", "Thread 6", "Thread 7"],
            "archived in Orbit only, still in the server's INBOX: the server wins"
        );
        assert_eq!(
            titles(Mailbox::Archive).await,
            ["Thread 2", "Thread 3", "Thread 4"],
            "archived elsewhere (no folder) still shows under Archive"
        );
        assert_eq!(titles(Mailbox::Trash).await, ["Thread 5"]);
    }
    std::fs::remove_dir_all(path.parent().unwrap()).ok();
}

/// What a newer Orbit leaves behind: one more migration applied, and maybe a raised floor.
async fn migrated_by_a_newer_orbit(path: &Path, floor: Option<i64>) {
    drop(Store::open(path).await.unwrap());
    let pool = raw(path).await;
    sqlx::query(
        "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
         VALUES (9999, 'from the future', 1, x'00', 0)",
    )
    .execute(&pool)
    .await
    .unwrap();
    if let Some(floor) = floor {
        sqlx::query("UPDATE schema_floor SET version = ?")
            .bind(floor)
            .execute(&pool)
            .await
            .unwrap();
    }
    pool.close().await;
}

#[tokio::test]
async fn an_older_orbit_opens_a_workspace_a_newer_one_only_added_to() {
    let path = temp_db();
    migrated_by_a_newer_orbit(&path, None).await;

    let store = Store::open(&path).await.unwrap();

    assert!(store
        .blocks()
        .recent_without_mail(10)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn an_older_orbit_refuses_a_workspace_it_would_misread() {
    let path = temp_db();
    migrated_by_a_newer_orbit(&path, Some(9999)).await;

    let error = Store::open(&path).await.err().unwrap();

    assert!(matches!(
        error,
        orbit_store::StoreError::NewerWorkspace { needs: 9999, .. }
    ));
}

#[tokio::test]
async fn threads_titled_sans_objet_lose_that_title() {
    let path = temp_db();
    let pool = raw(&path).await;
    let mut migrator = sqlx::migrate!("./migrations");
    let before: Vec<_> = migrator
        .migrations
        .iter()
        .filter(|m| m.version < 39)
        .cloned()
        .collect();
    migrator.migrations = std::borrow::Cow::Owned(before);
    migrator.run(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, kind, title, search_title, created_at, updated_at) VALUES
            ('t1', 'mail_thread', '(sans objet)', '(sans objet)', 1, 1),
            ('d1', 'doc', '(sans objet)', '(sans objet)', 1, 1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;

    drop(Store::open(&path).await.unwrap());
    let pool = raw(&path).await;
    let titles: Vec<(String, String, String)> =
        sqlx::query_as("SELECT id, title, search_title FROM blocks ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        titles,
        [
            (
                "d1".to_owned(),
                "(sans objet)".to_owned(),
                "(sans objet)".to_owned()
            ),
            ("t1".to_owned(), String::new(), String::new()),
        ]
    );
}

#[tokio::test]
async fn mail_search_pages_through_the_sent_index() {
    let path = temp_db();
    drop(Store::open(&path).await.unwrap());
    let pool = raw(&path).await;
    let plan: Vec<(i64, i64, i64, String)> = sqlx::query_as(
        "EXPLAIN QUERY PLAN SELECT m.id FROM mail_messages m
         WHERE (?1 IS NULL OR m.sent_at < ?1 OR (m.sent_at = ?1 AND m.id > ?2))
         ORDER BY m.sent_at DESC, m.id LIMIT 500",
    )
    .bind(None::<i64>)
    .bind(None::<String>)
    .fetch_all(&pool)
    .await
    .unwrap();
    let plan: Vec<&str> = plan
        .iter()
        .map(|(_, _, _, detail)| detail.as_str())
        .collect();
    assert!(
        plan.iter().any(|step| step.contains("mail_messages_sent")),
        "{plan:?}"
    );
    assert!(
        !plan.iter().any(|step| step.contains("TEMP B-TREE")),
        "{plan:?}"
    );
}
