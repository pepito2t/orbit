//! SQLite adapter: implements the `orbit_core::ports` traits on top of sqlx.

mod apple_notes;
mod blocks;
pub mod calendar;
mod codec;
mod docs;
mod error;
mod links;
pub mod mail;
mod notifications;
mod properties;
pub mod snapshots;
mod tags;
mod vaults;
pub mod workspace;

use std::path::Path;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use sqlx::sqlite::{
    SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous,
};

pub use apple_notes::SqliteAppleNotes;
pub use blocks::SqliteBlocks;
pub use codec::{from_millis, to_millis};
pub use docs::SqliteDocs;
pub use error::StoreError;
pub use links::SqliteLinks;
pub use mail::SqliteMail;
pub use notifications::{NewNotification, SqliteNotifications};
pub use properties::SqliteProperties;
pub use tags::SqliteTags;
pub use vaults::SqliteVaults;

/// Every write transaction takes the write lock at `BEGIN`. A deferred one that reads first
/// fails at its first write with SQLITE_BUSY, busy_timeout or not, when another connection
/// wrote since its read (WAL cannot move its snapshot forward): this one waits its turn.
pub(crate) async fn begin_write(
    pool: &SqlitePool,
) -> Result<sqlx::Transaction<'static, sqlx::Sqlite>, sqlx::Error> {
    pool.begin_with("BEGIN IMMEDIATE").await
}

fn latest_known(migrator: &sqlx::migrate::Migrator) -> i64 {
    migrator
        .iter()
        .map(|migration| migration.version)
        .max()
        .unwrap_or(0)
}

async fn has_table(pool: &SqlitePool, name: &str) -> Result<bool, StoreError> {
    let (count,): (i64,) =
        sqlx::query_as("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?")
            .bind(name)
            .fetch_one(pool)
            .await?;
    Ok(count > 0)
}

async fn applied_version(pool: &SqlitePool) -> Result<i64, StoreError> {
    if !has_table(pool, "_sqlx_migrations").await? {
        return Ok(0);
    }
    let (version,): (Option<i64>,) =
        sqlx::query_as("SELECT max(version) FROM _sqlx_migrations WHERE success = 1")
            .fetch_one(pool)
            .await?;
    Ok(version.unwrap_or(0))
}

/// A workspace migrated before the floor existed has no table: only an Orbit that knows every
/// applied migration may open it.
async fn schema_floor(pool: &SqlitePool) -> Result<i64, StoreError> {
    if !has_table(pool, "schema_floor").await? {
        return applied_version(pool).await;
    }
    let (floor,): (Option<i64>,) = sqlx::query_as("SELECT max(version) FROM schema_floor")
        .fetch_one(pool)
        .await?;
    Ok(floor.unwrap_or(0))
}

/// Before a new version changes the schema of an existing workspace, keep a consistent copy
/// next to it (`orbit.db.before-v14.db`): a failed or faulty migration never costs the data.
async fn backup_before_migrating(pool: &SqlitePool, path: &Path) -> Result<(), StoreError> {
    let latest = latest_known(&sqlx::migrate!());
    if !has_table(pool, "_sqlx_migrations").await? {
        return Ok(()); // A new workspace: nothing to protect.
    }
    if applied_version(pool).await? >= latest {
        return Ok(());
    }
    let mut name = path.as_os_str().to_owned();
    name.push(format!(".before-v{latest}.db"));
    let target = std::path::PathBuf::from(name);
    if target.exists() {
        return Ok(());
    }
    // VACUUM INTO writes a consistent copy, WAL included.
    sqlx::query("VACUUM INTO ?")
        .bind(target.to_string_lossy().into_owned())
        .execute(pool)
        .await?;
    Ok(())
}

/// Each pre-migration copy is a whole database: keep only the newest one. Best effort, as a
/// leftover copy must not stop the workspace from opening.
fn prune_backups(path: &Path) {
    let Some(name) = path.file_name() else {
        return;
    };
    let dir = match path.parent() {
        Some(dir) if !dir.as_os_str().is_empty() => dir,
        _ => Path::new("."),
    };
    let prefix = format!("{}.before-v", name.to_string_lossy());
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) => {
            tracing::warn!(%error, "cannot list old database copies");
            return;
        }
    };
    // By version number: as text, `before-v9` would sort after `before-v14`.
    let mut backups: Vec<(i64, std::path::PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let file_name = entry.file_name();
            let version = file_name
                .to_str()?
                .strip_prefix(&prefix)?
                .strip_suffix(".db")?
                .parse()
                .ok()?;
            Some((version, entry.path()))
        })
        .collect();
    backups.sort();
    backups.pop();
    for (_, old) in backups {
        if let Err(error) = std::fs::remove_file(&old) {
            tracing::warn!(%error, path = %old.display(), "cannot remove an old database copy");
        }
    }
}

/// Settings kept outside the database (the desktop app's settings.json). Each call answers
/// `None` for a key it does not own: that key stays in `app_settings`.
pub trait SettingsSource: Send + Sync {
    /// `Some(None)`: the key is owned but has no value yet.
    fn get(&self, key: &str) -> Option<Option<serde_json::Value>>;
    fn set(&self, key: &str, value: serde_json::Value) -> Option<Result<(), String>>;
}

/// Handle to the workspace database. Cloning is cheap: the pool is reference-counted.
#[derive(Clone)]
pub struct Store {
    pool: SqlitePool,
    outside: Option<Arc<dyn SettingsSource>>,
}

impl Store {
    pub async fn open(path: &Path) -> Result<Self, StoreError> {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5));
        // Migrate on one connection, then open the pool: a connection opened before a migration
        // can keep the old columns of a table, and sqlx then panics reading its rows.
        let migrating = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options.clone())
            .await?;
        backup_before_migrating(&migrating, path).await?;
        Self::migrate(&migrating).await?;
        migrating.close().await;
        prune_backups(path);
        let pool = SqlitePoolOptions::new()
            .max_connections(8)
            .connect_with(options)
            .await?;
        Ok(Self {
            pool,
            outside: None,
        })
    }

    pub async fn in_memory() -> Result<Self, StoreError> {
        // Every `:memory:` connection is a separate database, so keep exactly one, forever.
        let options = SqliteConnectOptions::from_str("sqlite::memory:")?.foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .min_connections(1)
            .idle_timeout(None)
            .max_lifetime(None)
            .connect_with(options)
            .await?;
        Self::migrate(&pool).await?;
        Ok(Self {
            pool,
            outside: None,
        })
    }

    async fn migrate(pool: &SqlitePool) -> Result<(), StoreError> {
        let mut migrator = sqlx::migrate!();
        let knows = latest_known(&migrator);
        if applied_version(pool).await? > knows {
            let needs = schema_floor(pool).await?;
            if needs > knows {
                return Err(StoreError::NewerWorkspace { needs, knows });
            }
            // A newer Orbit added only what older code can ignore: open it as it is.
            migrator.set_ignore_missing(true);
        }
        migrator.run(pool).await?;
        blocks::backfill_search_titles(pool).await?;
        Ok(())
    }

    /// Records that this device opened the block now.
    pub async fn mark_read(&self, id: orbit_core::Uuid) -> Result<(), StoreError> {
        let now = codec::to_millis(orbit_core::OffsetDateTime::now_utc());
        sqlx::query(
            "INSERT INTO block_reads (block_id, read_at) VALUES (?, ?)
             ON CONFLICT (block_id) DO UPDATE SET read_at = excluded.read_at",
        )
        .bind(id.to_string())
        .bind(now)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Blocks never opened, or changed since they were last opened.
    pub async fn unread_ids(
        &self,
    ) -> Result<std::collections::HashSet<orbit_core::Uuid>, StoreError> {
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT b.id FROM blocks b LEFT JOIN block_reads r ON r.block_id = b.id
             WHERE b.archived_at IS NULL AND (r.read_at IS NULL OR r.read_at < b.updated_at)",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(|(id,)| codec::parse_uuid(id)).collect()
    }

    /// Takes up to `limit` ids from the search index queue (filled by triggers). They stay noted
    /// as taken until `finish_index`, so that a stop in between loses none.
    pub async fn take_index_queue(&self, limit: u32) -> Result<Vec<orbit_core::Uuid>, StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        let ids: Vec<(String,)> = sqlx::query_as("SELECT block_id FROM index_queue LIMIT ?")
            .bind(limit)
            .fetch_all(&mut *transaction)
            .await?;
        for (id,) in &ids {
            sqlx::query("INSERT OR IGNORE INTO index_taken (block_id) VALUES (?)")
                .bind(id)
                .execute(&mut *transaction)
                .await?;
            sqlx::query("DELETE FROM index_queue WHERE block_id = ?")
                .bind(id)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        ids.iter().map(|(id,)| codec::parse_uuid(id)).collect()
    }

    /// The ids taken are in the search index.
    pub async fn finish_index(&self) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM index_taken")
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Puts the ids taken back in the search index queue, when indexing them failed or was cut
    /// short.
    pub async fn requeue_index(&self) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        sqlx::query(
            "INSERT OR IGNORE INTO index_queue (block_id) SELECT block_id FROM index_taken",
        )
        .execute(&mut *transaction)
        .await?;
        sqlx::query("DELETE FROM index_taken")
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Queues every block, to rebuild the search index from scratch.
    pub async fn queue_full_reindex(&self) -> Result<(), StoreError> {
        sqlx::query("INSERT OR IGNORE INTO index_queue (block_id) SELECT id FROM blocks")
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Grows on every write to the workspace, whichever process made it.
    pub async fn change_version(&self) -> Result<i64, StoreError> {
        let (version,): (i64,) = sqlx::query_as("SELECT version FROM change_counter WHERE id = 1")
            .fetch_one(&self.pool)
            .await?;
        Ok(version)
    }

    pub fn blocks(&self) -> SqliteBlocks {
        SqliteBlocks::new(self.pool.clone())
    }

    pub fn apple_notes(&self) -> SqliteAppleNotes {
        SqliteAppleNotes::new(self.pool.clone())
    }

    pub fn links(&self) -> SqliteLinks {
        SqliteLinks::new(self.pool.clone())
    }

    pub fn tags(&self) -> SqliteTags {
        SqliteTags::new(self.pool.clone())
    }

    pub fn properties(&self) -> SqliteProperties {
        SqliteProperties::new(self.pool.clone())
    }

    pub fn notifications(&self) -> SqliteNotifications {
        SqliteNotifications::new(self.pool.clone())
    }

    /// A device setting; a missing or unreadable value gives the default.
    /// Routes the keys `source` owns to it, from now on, for this handle and its clones.
    pub fn with_settings_source(mut self, source: Arc<dyn SettingsSource>) -> Self {
        self.outside = Some(source);
        self
    }

    pub async fn setting<T: serde::de::DeserializeOwned + Default>(
        &self,
        key: &str,
    ) -> Result<T, StoreError> {
        if let Some(found) = self.outside.as_ref().and_then(|source| source.get(key)) {
            return Ok(found
                .and_then(|value| serde_json::from_value(value).ok())
                .unwrap_or_default());
        }
        let row: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = ?")
            .bind(key)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row
            .and_then(|(value,)| serde_json::from_str(&value).ok())
            .unwrap_or_default())
    }

    pub async fn set_setting<T: serde::Serialize>(
        &self,
        key: &str,
        value: &T,
    ) -> Result<(), StoreError> {
        if let Some(source) = &self.outside {
            if let Some(written) = source.set(key, serde_json::to_value(value)?) {
                return written.map_err(StoreError::Settings);
            }
        }
        sqlx::query(
            "INSERT INTO app_settings (key, value) VALUES (?, ?)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        )
        .bind(key)
        .bind(serde_json::to_string(value)?)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// A consistent copy of the whole workspace at `target`, which must not exist yet.
    pub async fn copy_to(&self, target: &Path) -> Result<(), StoreError> {
        sqlx::query("VACUUM INTO ?")
            .bind(target.to_string_lossy().into_owned())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Bytes each table takes in the file, its indexes included, largest first.
    pub async fn table_sizes(&self) -> Result<Vec<(String, i64)>, StoreError> {
        Ok(sqlx::query_as(
            "SELECT m.tbl_name, SUM(d.pgsize) AS bytes FROM dbstat d
             JOIN sqlite_master m ON m.name = d.name
             GROUP BY m.tbl_name ORDER BY bytes DESC",
        )
        .fetch_all(&self.pool)
        .await?)
    }

    pub fn docs(&self) -> SqliteDocs {
        SqliteDocs::new(self.pool.clone())
    }

    pub fn calendar(&self) -> calendar::SqliteCalendar {
        calendar::SqliteCalendar::new(self.pool.clone())
    }

    pub fn mail(&self) -> SqliteMail {
        SqliteMail::new(self.pool.clone())
    }

    pub fn vaults(&self) -> SqliteVaults {
        SqliteVaults::new(self.pool.clone())
    }
}

#[cfg(test)]
mod write_lock_tests {
    use super::*;

    #[tokio::test(flavor = "multi_thread")]
    async fn a_transaction_that_reads_then_writes_waits_for_another_writer_instead_of_failing() {
        let path =
            std::env::temp_dir().join(format!("orbit-busy-{}.db", orbit_core::Uuid::new_v4()));
        let here = Store::open(&path).await.unwrap();
        let elsewhere = Store::open(&path).await.unwrap();

        let mut transaction = begin_write(&here.pool).await.unwrap();
        sqlx::query("SELECT count(*) FROM index_queue")
            .fetch_one(&mut *transaction)
            .await
            .unwrap();
        let other = tokio::spawn(async move { elsewhere.set_setting("other", &1).await });
        // Leaves the other connection time to commit if nothing holds it back.
        std::thread::sleep(Duration::from_millis(300));
        sqlx::query("DELETE FROM index_queue")
            .execute(&mut *transaction)
            .await
            .unwrap();
        transaction.commit().await.unwrap();
        other.await.unwrap().unwrap();

        here.pool.close().await;
        for suffix in ["", "-wal", "-shm"] {
            let mut name = path.as_os_str().to_owned();
            name.push(suffix);
            let _ = std::fs::remove_file(name);
        }
    }
}

#[cfg(test)]
mod size_tests {
    use super::*;

    #[tokio::test]
    async fn sizes_every_table_and_copies_the_workspace() {
        let file = |name: &str| {
            std::env::temp_dir().join(format!("orbit-{name}-{}.db", orbit_core::Uuid::new_v4()))
        };
        let (source, target) = (file("source"), file("copy"));
        let store = Store::open(&source).await.unwrap();
        store
            .set_setting("probe", &"x".repeat(10_000))
            .await
            .unwrap();
        let sizes = store.table_sizes().await.unwrap();
        let settings = sizes
            .iter()
            .find(|(table, _)| table == "app_settings")
            .map(|(_, bytes)| *bytes)
            .unwrap();
        assert!(settings >= 10_000);

        store.copy_to(&target).await.unwrap();
        let copy = Store::open(&target).await.unwrap();
        assert_eq!(copy.setting::<String>("probe").await.unwrap().len(), 10_000);
        store.pool.close().await;
        copy.pool.close().await;
        for path in [source, target] {
            for suffix in ["", "-wal", "-shm"] {
                let mut name = path.as_os_str().to_owned();
                name.push(suffix);
                let _ = std::fs::remove_file(name);
            }
        }
    }
}

#[cfg(test)]
mod settings_tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    /// Owns the keys starting with `file.`, like the desktop's settings.json.
    #[derive(Default)]
    struct FileKeys(Mutex<HashMap<String, serde_json::Value>>);

    impl SettingsSource for FileKeys {
        fn get(&self, key: &str) -> Option<Option<serde_json::Value>> {
            let values = self.0.lock().ok()?;
            key.starts_with("file.").then(|| values.get(key).cloned())
        }
        fn set(&self, key: &str, value: serde_json::Value) -> Option<Result<(), String>> {
            let mut values = self.0.lock().ok()?;
            key.starts_with("file.").then(|| {
                values.insert(key.to_owned(), value);
                Ok(())
            })
        }
    }

    #[tokio::test]
    async fn owned_keys_go_to_the_source_and_the_rest_to_sqlite() {
        let source = Arc::new(FileKeys::default());
        let store = Store::in_memory()
            .await
            .unwrap()
            .with_settings_source(source.clone());
        store.set_setting("file.theme", &"https://a").await.unwrap();
        store.set_setting("db.only", &3).await.unwrap();
        assert_eq!(
            store.setting::<String>("file.theme").await.unwrap(),
            "https://a"
        );
        assert_eq!(store.setting::<i32>("db.only").await.unwrap(), 3);
        assert_eq!(store.setting::<String>("file.unset").await.unwrap(), "");
        assert!(source.0.lock().unwrap().get("db.only").is_none());
    }
}
