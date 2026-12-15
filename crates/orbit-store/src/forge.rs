//! GitHub / GitLab accounts and the details of their issues and pull requests. Each item is a
//! block (searchable, mentionable, synced); its live state is per device, in `forge_items`.

use orbit_core::{OffsetDateTime, Uuid};
use sqlx::SqlitePool;

use crate::blocks::fold;
use crate::codec::{from_millis, parse_uuid, to_millis};
use crate::StoreError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgeAccount {
    pub id: Uuid,
    /// "github" or "gitlab".
    pub kind: String,
    pub api: String,
    pub host: String,
    pub login: String,
    pub name: Option<String>,
    pub avatar: Option<String>,
    pub created_at: OffsetDateTime,
    pub last_sync_at: Option<OffsetDateTime>,
    pub last_error: Option<String>,
    /// The token is the `gh` / `glab` CLI's, read when needed; nothing is in the keychain.
    pub from_cli: bool,
}

/// One item as the forge describes it now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ItemRecord {
    /// Stable: derived from host, repo, kind and number.
    pub block_id: Uuid,
    /// "issue" or "pull_request".
    pub kind: String,
    pub title: String,
    pub repo: String,
    pub number: i64,
    pub state: String,
    pub url: String,
    pub author: String,
    pub author_avatar: Option<String>,
    pub involvement: String,
    pub ci: Option<String>,
    pub additions: Option<i64>,
    pub deletions: Option<i64>,
    pub labels: Vec<String>,
    pub updated_at: OffsetDateTime,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredItem {
    pub account_id: Uuid,
    pub account_login: String,
    pub host: String,
    pub in_inbox: bool,
    pub item: ItemRecord,
}

#[derive(sqlx::FromRow)]
struct AccountRow {
    id: String,
    kind: String,
    api: String,
    host: String,
    login: String,
    name: Option<String>,
    avatar: Option<String>,
    created_at: i64,
    last_sync_at: Option<i64>,
    last_error: Option<String>,
    from_cli: i64,
}

impl AccountRow {
    fn into_account(self) -> Result<ForgeAccount, StoreError> {
        Ok(ForgeAccount {
            id: parse_uuid(&self.id)?,
            kind: self.kind,
            api: self.api,
            host: self.host,
            login: self.login,
            name: self.name,
            avatar: self.avatar,
            created_at: from_millis(self.created_at)?,
            last_sync_at: self.last_sync_at.map(from_millis).transpose()?,
            last_error: self.last_error,
            from_cli: self.from_cli != 0,
        })
    }
}

#[derive(sqlx::FromRow)]
struct ItemRow {
    block_id: String,
    kind: String,
    title: String,
    account_id: String,
    account_login: String,
    host: String,
    repo: String,
    number: i64,
    state: String,
    url: String,
    author: String,
    author_avatar: Option<String>,
    involvement: String,
    ci: Option<String>,
    additions: Option<i64>,
    deletions: Option<i64>,
    labels_json: String,
    updated_at: i64,
    in_inbox: i64,
}

impl ItemRow {
    fn into_item(self) -> Result<StoredItem, StoreError> {
        Ok(StoredItem {
            account_id: parse_uuid(&self.account_id)?,
            account_login: self.account_login,
            host: self.host,
            in_inbox: self.in_inbox != 0,
            item: ItemRecord {
                block_id: parse_uuid(&self.block_id)?,
                kind: self.kind,
                title: self.title,
                repo: self.repo,
                number: self.number,
                state: self.state,
                url: self.url,
                author: self.author,
                author_avatar: self.author_avatar,
                involvement: self.involvement,
                ci: self.ci,
                additions: self.additions,
                deletions: self.deletions,
                labels: serde_json::from_str(&self.labels_json)?,
                updated_at: from_millis(self.updated_at)?,
            },
        })
    }
}

macro_rules! item_query {
    ($rest:literal) => {
        concat!(
            "SELECT f.block_id, b.kind, b.title, f.account_id, a.login AS account_login, a.host,
                    f.repo, f.number, f.state, f.url, f.author, f.author_avatar, f.involvement, f.ci,
                    f.additions, f.deletions, f.labels_json, f.updated_at, f.in_inbox
             FROM forge_items f JOIN blocks b ON b.id = f.block_id
             JOIN forge_accounts a ON a.id = f.account_id ",
            $rest
        )
    };
}

#[derive(Clone)]
pub struct SqliteForge {
    pool: SqlitePool,
}

impl SqliteForge {
    pub(crate) fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn add_account(&self, account: &ForgeAccount) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO forge_accounts
                 (id, kind, api, host, login, name, avatar, created_at, from_cli)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (api, login) DO UPDATE SET name = excluded.name,
                 avatar = coalesce(excluded.avatar, forge_accounts.avatar), last_error = NULL,
                 from_cli = excluded.from_cli",
        )
        .bind(account.id.to_string())
        .bind(&account.kind)
        .bind(&account.api)
        .bind(&account.host)
        .bind(&account.login)
        .bind(&account.name)
        .bind(&account.avatar)
        .bind(to_millis(account.created_at))
        .bind(account.from_cli)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// The account already known for this instance and login (re-adding updates its token).
    pub async fn account_by_login(
        &self,
        api: &str,
        login: &str,
    ) -> Result<Option<ForgeAccount>, StoreError> {
        let row: Option<AccountRow> =
            sqlx::query_as("SELECT * FROM forge_accounts WHERE api = ? AND login = ?")
                .bind(api)
                .bind(login)
                .fetch_optional(&self.pool)
                .await?;
        row.map(AccountRow::into_account).transpose()
    }

    pub async fn accounts(&self) -> Result<Vec<ForgeAccount>, StoreError> {
        let rows: Vec<AccountRow> =
            sqlx::query_as("SELECT * FROM forge_accounts ORDER BY created_at")
                .fetch_all(&self.pool)
                .await?;
        rows.into_iter().map(AccountRow::into_account).collect()
    }

    pub async fn account(&self, id: Uuid) -> Result<ForgeAccount, StoreError> {
        let row: Option<AccountRow> = sqlx::query_as("SELECT * FROM forge_accounts WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?;
        row.ok_or_else(|| StoreError::NotFound(format!("forge account {id}")))?
            .into_account()
    }

    /// The items' blocks stay (they may be mentioned); only this device's details go.
    pub async fn remove_account(&self, id: Uuid) -> Result<(), StoreError> {
        sqlx::query("DELETE FROM forge_accounts WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn set_status(&self, id: Uuid, error: Option<&str>) -> Result<(), StoreError> {
        sqlx::query("UPDATE forge_accounts SET last_sync_at = ?, last_error = ? WHERE id = ?")
            .bind(to_millis(OffsetDateTime::now_utc()))
            .bind(error)
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Records items as the forge describes them. `inbox`: the account's current inbox, so
    /// whatever is not in it any more leaves it (its block and details stay).
    pub async fn record(
        &self,
        account: Uuid,
        items: &[ItemRecord],
        inbox: bool,
    ) -> Result<(), StoreError> {
        let mut transaction = crate::begin_write(&self.pool).await?;
        let account_text = account.to_string();
        if inbox {
            sqlx::query("UPDATE forge_items SET in_inbox = 0 WHERE account_id = ?")
                .bind(&account_text)
                .execute(&mut *transaction)
                .await?;
        }
        for item in items {
            let updated = to_millis(item.updated_at);
            sqlx::query(
                "INSERT INTO blocks (id, kind, title, search_title, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT (id) DO UPDATE SET title = excluded.title,
                     search_title = excluded.search_title,
                     updated_at = max(blocks.updated_at, excluded.updated_at)
                 WHERE blocks.title <> excluded.title OR blocks.updated_at < excluded.updated_at",
            )
            .bind(item.block_id.to_string())
            .bind(&item.kind)
            .bind(&item.title)
            .bind(fold(&item.title))
            .bind(updated)
            .bind(updated)
            .execute(&mut *transaction)
            .await?;
            sqlx::query(
                "INSERT INTO forge_items (block_id, account_id, repo, number, state, url, author,
                     author_avatar, involvement, ci, additions, deletions, labels_json, updated_at,
                     in_inbox)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (block_id) DO UPDATE SET
                     account_id = CASE WHEN forge_items.in_inbox = 1 AND NOT EXISTS (
                                           SELECT 1 FROM forge_muted_repos m
                                           WHERE m.account_id = forge_items.account_id
                                             AND m.repo = forge_items.repo)
                                       THEN forge_items.account_id
                                       ELSE excluded.account_id END,
                     repo = excluded.repo, number = excluded.number, state = excluded.state,
                     url = excluded.url, author = excluded.author,
                     author_avatar = excluded.author_avatar,
                     involvement = CASE WHEN excluded.in_inbox = 1 AND (forge_items.in_inbox = 0
                                            OR EXISTS (
                                                SELECT 1 FROM forge_muted_repos m
                                                WHERE m.account_id = forge_items.account_id
                                                  AND m.repo = forge_items.repo))
                                        THEN excluded.involvement
                                        ELSE forge_items.involvement END,
                     ci = excluded.ci, additions = excluded.additions,
                     deletions = excluded.deletions, labels_json = excluded.labels_json,
                     updated_at = excluded.updated_at,
                     in_inbox = max(forge_items.in_inbox, excluded.in_inbox)",
            )
            .bind(item.block_id.to_string())
            .bind(&account_text)
            .bind(&item.repo)
            .bind(item.number)
            .bind(&item.state)
            .bind(&item.url)
            .bind(&item.author)
            .bind(&item.author_avatar)
            .bind(&item.involvement)
            .bind(&item.ci)
            .bind(item.additions)
            .bind(item.deletions)
            .bind(serde_json::to_string(&item.labels)?)
            .bind(updated)
            .bind(inbox)
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// Whether an account has ever had items recorded (in its inbox or not).
    pub async fn knows_items(&self, account: Uuid) -> Result<bool, StoreError> {
        let (known,): (i64,) =
            sqlx::query_as("SELECT EXISTS (SELECT 1 FROM forge_items WHERE account_id = ?)")
                .bind(account.to_string())
                .fetch_one(&self.pool)
                .await?;
        Ok(known != 0)
    }

    /// The inbox of one account or all, newest first, without the repositories turned off.
    pub async fn inbox(&self, account: Option<Uuid>) -> Result<Vec<StoredItem>, StoreError> {
        let rows: Vec<ItemRow> = sqlx::query_as(item_query!(
            "WHERE f.in_inbox = 1 AND (?1 IS NULL OR f.account_id = ?1)
               AND NOT EXISTS (SELECT 1 FROM forge_muted_repos m
                               WHERE m.account_id = f.account_id AND m.repo = f.repo)
             ORDER BY f.updated_at DESC"
        ))
        .bind(account.map(|id| id.to_string()))
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(ItemRow::into_item).collect()
    }

    /// An account's inbox with the repositories turned off too: what a sync pass compares with,
    /// so that turning one back on brings no old news.
    pub async fn whole_inbox(&self, account: Uuid) -> Result<Vec<StoredItem>, StoreError> {
        let rows: Vec<ItemRow> =
            sqlx::query_as(item_query!("WHERE f.in_inbox = 1 AND f.account_id = ?"))
                .bind(account.to_string())
                .fetch_all(&self.pool)
                .await?;
        rows.into_iter().map(ItemRow::into_item).collect()
    }

    /// The repositories turned off for an account.
    pub async fn muted_repos(&self, account: Uuid) -> Result<Vec<String>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT repo FROM forge_muted_repos WHERE account_id = ? ORDER BY repo",
        )
        .bind(account.to_string())
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn set_repo_muted(
        &self,
        account: Uuid,
        repo: &str,
        muted: bool,
    ) -> Result<(), StoreError> {
        sqlx::query(if muted {
            "INSERT INTO forge_muted_repos (account_id, repo) VALUES (?, ?) ON CONFLICT DO NOTHING"
        } else {
            "DELETE FROM forge_muted_repos WHERE account_id = ? AND repo = ?"
        })
        .bind(account.to_string())
        .bind(repo)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn item(&self, block: Uuid) -> Result<Option<StoredItem>, StoreError> {
        let row: Option<ItemRow> = sqlx::query_as(item_query!("WHERE f.block_id = ?"))
            .bind(block.to_string())
            .fetch_optional(&self.pool)
            .await?;
        row.map(ItemRow::into_item).transpose()
    }

    /// Items of `account` out of the inbox but mentioned somewhere: their state is still
    /// shown, so it is refreshed one by one (at most `limit`).
    pub async fn mentioned_outside_inbox(
        &self,
        account: Uuid,
        limit: u32,
    ) -> Result<Vec<StoredItem>, StoreError> {
        let rows: Vec<ItemRow> = sqlx::query_as(item_query!(
            "WHERE f.account_id = ? AND f.in_inbox = 0
               AND EXISTS (SELECT 1 FROM links l WHERE l.target_block = f.block_id)
             ORDER BY f.updated_at DESC LIMIT ?"
        ))
        .bind(account.to_string())
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(ItemRow::into_item).collect()
    }
}
