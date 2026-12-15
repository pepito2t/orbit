//! The messages kept on disk: one SQLite file per linked account, beside its chat list, read only
//! by the user (0600 on unix). Text, sender, time, id, the media's kind, a link's preview, the
//! quoted message, the reactions, a photo's small preview and where to download the media;
//! never the media itself.

use std::path::Path;

use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};

use crate::{Delivery, LinkPreview, MediaKind, MediaRef, Message, Quote, Reaction, Voice};

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("WhatsApp message store: {0}")]
    Sql(#[from] sqlx::Error),
    #[error("WhatsApp message store file: {0}")]
    File(#[from] std::io::Error),
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS messages (
    chat TEXT NOT NULL,
    id TEXT NOT NULL,
    outgoing INTEGER NOT NULL,
    sender TEXT,
    sender_id TEXT,
    text TEXT NOT NULL,
    media TEXT,
    at INTEGER NOT NULL,
    preview TEXT,
    reply TEXT,
    reactions TEXT,
    thumbnail TEXT,
    media_ref TEXT,
    PRIMARY KEY (chat, id)
);
CREATE INDEX IF NOT EXISTS messages_by_time ON messages (chat, at, id);
CREATE INDEX IF NOT EXISTS messages_by_id ON messages (id);
CREATE TABLE IF NOT EXISTS complete (chat TEXT PRIMARY KEY);
";

/// The words of the messages, for search: case and accents ignored. Kept in step by triggers;
/// keyed by chat and id rather than rowid, which `INSERT OR REPLACE` would change unseen.
const TEXT_INDEX: &str = "
CREATE VIRTUAL TABLE messages_text USING fts5(
    text, chat UNINDEXED, id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER messages_text_insert AFTER INSERT ON messages BEGIN
    INSERT INTO messages_text (text, chat, id) VALUES (NEW.text, NEW.chat, NEW.id);
END;
CREATE TRIGGER messages_text_delete AFTER DELETE ON messages BEGIN
    DELETE FROM messages_text WHERE chat = OLD.chat AND id = OLD.id;
END;
CREATE TRIGGER messages_text_update AFTER UPDATE OF text ON messages BEGIN
    DELETE FROM messages_text WHERE chat = OLD.chat AND id = OLD.id;
    INSERT INTO messages_text (text, chat, id) VALUES (NEW.text, NEW.chat, NEW.id);
END;
INSERT INTO messages_text (text, chat, id) SELECT text, chat, id FROM messages;
";

/// Every word of `text` as a prefix (`"budg"*`): what the caller then narrows down.
fn prefix_query(text: &str) -> Option<String> {
    let words: Vec<String> = text
        .split(|letter: char| !letter.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(|word| format!("\"{word}\"*"))
        .collect();
    (!words.is_empty()).then(|| words.join(" "))
}

type Row = (
    String,
    String,
    bool,
    Option<String>,
    Option<String>,
    String,
    Option<String>,
    i64,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<i64>,
    Option<String>,
);

/// Columns added after the first release: older files get them at opening.
const ADDED_COLUMNS: [(&str, &str); 7] = [
    ("preview", "ALTER TABLE messages ADD COLUMN preview TEXT"),
    ("reply", "ALTER TABLE messages ADD COLUMN reply TEXT"),
    (
        "reactions",
        "ALTER TABLE messages ADD COLUMN reactions TEXT",
    ),
    (
        "thumbnail",
        "ALTER TABLE messages ADD COLUMN thumbnail TEXT",
    ),
    (
        "media_ref",
        "ALTER TABLE messages ADD COLUMN media_ref TEXT",
    ),
    ("status", "ALTER TABLE messages ADD COLUMN status INTEGER"),
    ("voice", "ALTER TABLE messages ADD COLUMN voice TEXT"),
];

/// A query reading [`Row`]s; a macro so the SQL stays a `&'static str`, as sqlx asks.
macro_rules! select {
    ($rest:literal) => {
        concat!(
            "SELECT id, chat, outgoing, sender, sender_id, text, media, at, preview, reply, ",
            "reactions, thumbnail, media_ref, status, voice ",
            $rest
        )
    };
}

fn message(row: Row) -> Message {
    let (
        id,
        chat,
        outgoing,
        sender,
        sender_id,
        text,
        media,
        at,
        preview,
        reply,
        reactions,
        thumbnail,
        media_ref,
        status,
        voice,
    ) = row;
    Message {
        id,
        chat,
        outgoing,
        sender,
        sender_id,
        mentioned: false,
        text,
        media: media.and_then(|media| serde_json::from_str::<MediaKind>(&media).ok()),
        preview: preview
            .and_then(|preview| serde_json::from_str::<Box<LinkPreview>>(&preview).ok()),
        reply: reply.and_then(|reply| serde_json::from_str::<Box<Quote>>(&reply).ok()),
        reactions: reactions
            .and_then(|reactions| serde_json::from_str(&reactions).ok())
            .unwrap_or_default(),
        thumbnail,
        media_ref: media_ref.and_then(|media| serde_json::from_str::<Box<MediaRef>>(&media).ok()),
        status: status.and_then(delivery),
        voice: voice.and_then(|voice| serde_json::from_str::<Voice>(&voice).ok()),
        at,
    }
}

/// Stored as a number, so a later step can be kept with `MAX`.
fn delivery_rank(status: Delivery) -> i64 {
    match status {
        Delivery::Sent => 1,
        Delivery::Delivered => 2,
        Delivery::Read => 3,
    }
}

fn delivery(rank: i64) -> Option<Delivery> {
    match rank {
        1 => Some(Delivery::Sent),
        2 => Some(Delivery::Delivered),
        3 => Some(Delivery::Read),
        _ => None,
    }
}

fn json<T: serde::Serialize + ?Sized>(value: Option<&T>) -> Option<String> {
    value.and_then(|value| serde_json::to_string(value).ok())
}

fn reactions_text(reactions: &[Reaction]) -> Option<String> {
    json((!reactions.is_empty()).then_some(reactions))
}

fn media_text(media: Option<MediaKind>) -> Option<String> {
    media.and_then(|media| serde_json::to_string(&media).ok())
}

/// Rows come newest first, so `LIMIT` keeps the newest; they are shown oldest first.
fn oldest_first(rows: Vec<Row>) -> Vec<Message> {
    rows.into_iter().rev().map(message).collect()
}

#[derive(Debug, Clone)]
pub struct MessageStore {
    pool: SqlitePool,
}

impl MessageStore {
    /// Opens the file, created when missing.
    pub async fn open(path: &Path) -> Result<MessageStore, StoreError> {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true);
        // One connection: writes come one at a time anyway, and SQLite then needs no WAL files.
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
        sqlx::raw_sql(SCHEMA).execute(&pool).await?;
        for (column, add) in ADDED_COLUMNS {
            let present: Option<(String,)> =
                sqlx::query_as("SELECT name FROM pragma_table_info('messages') WHERE name = ?")
                    .bind(column)
                    .fetch_optional(&pool)
                    .await?;
            if present.is_none() {
                sqlx::raw_sql(add).execute(&pool).await?;
            }
        }
        let has_text_index: Option<(String,)> =
            sqlx::query_as("SELECT name FROM sqlite_master WHERE name = 'messages_text'")
                .fetch_optional(&pool)
                .await?;
        if has_text_index.is_none() {
            // One transaction: a failure halfway would leave the table and skip the rest forever.
            let mut transaction = pool.begin().await?;
            sqlx::raw_sql(TEXT_INDEX).execute(&mut *transaction).await?;
            transaction.commit().await?;
        }
        Ok(MessageStore { pool })
    }

    /// Keeps the messages not stored yet; returns how many were new.
    pub async fn insert(&self, messages: &[Message]) -> Result<u64, StoreError> {
        if messages.is_empty() {
            return Ok(0);
        }
        let mut transaction = self.pool.begin().await?;
        let mut added = 0;
        for message in messages {
            added += sqlx::query(
                "INSERT OR IGNORE INTO messages
                 (chat, id, outgoing, sender, sender_id, text, media, at, preview, reply, reactions,
                  thumbnail, media_ref, status, voice)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&message.chat)
            .bind(&message.id)
            .bind(message.outgoing)
            .bind(&message.sender)
            .bind(&message.sender_id)
            .bind(&message.text)
            .bind(media_text(message.media))
            .bind(message.at)
            .bind(json(message.preview.as_deref()))
            .bind(json(message.reply.as_deref()))
            .bind(reactions_text(&message.reactions))
            .bind(&message.thumbnail)
            .bind(json(message.media_ref.as_deref()))
            .bind(message.status.map(delivery_rank))
            .bind(json(message.voice.as_ref()))
            .execute(&mut *transaction)
            .await?
            .rows_affected();
        }
        transaction.commit().await?;
        Ok(added)
    }

    /// The chat's latest messages, oldest first.
    pub async fn latest(&self, chat: &str, limit: u32) -> Result<Vec<Message>, StoreError> {
        let rows: Vec<Row> = sqlx::query_as(select!(
            "FROM messages WHERE chat = ? ORDER BY at DESC, id DESC LIMIT ?"
        ))
        .bind(chat)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        Ok(oldest_first(rows))
    }

    /// Each chat's latest message, in one query: the chat list's previews.
    pub async fn last_of_each(&self) -> Result<Vec<Message>, StoreError> {
        let rows: Vec<Row> = sqlx::query_as(select!(
            "FROM messages WHERE (chat, id) IN (
                 SELECT chat, id FROM (
                     SELECT chat, id,
                     ROW_NUMBER() OVER (PARTITION BY chat ORDER BY at DESC, id DESC) AS newest
                     FROM messages
                 ) WHERE newest = 1
             )"
        ))
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(message).collect())
    }

    /// Up to `limit` messages just before the message `id`, oldest first; none when it isn't
    /// stored.
    pub async fn before(
        &self,
        chat: &str,
        id: &str,
        limit: u32,
    ) -> Result<Vec<Message>, StoreError> {
        let rows: Vec<Row> = sqlx::query_as(
            select!("FROM messages
                 WHERE chat = ?1 AND (at, id) < (SELECT at, id FROM messages WHERE chat = ?1 AND id = ?2)
                 ORDER BY at DESC, id DESC LIMIT ?3"),
        )
        .bind(chat)
        .bind(id)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        Ok(oldest_first(rows))
    }

    /// The newest `limit` messages, oldest first, of one chat or all, sent from `since` and
    /// before `until` (Unix seconds), whose words start with `words` (any case or accent).
    pub async fn find(
        &self,
        chat: Option<&str>,
        words: Option<&str>,
        since: Option<i64>,
        until: Option<i64>,
        limit: u32,
    ) -> Result<Vec<Message>, StoreError> {
        let words = match words.map(prefix_query) {
            Some(None) => return Ok(Vec::new()),
            Some(Some(query)) => Some(query),
            None => None,
        };
        let rows: Vec<Row> = sqlx::query_as(select!(
            "FROM messages
             WHERE (?1 IS NULL OR chat = ?1)
               AND (?2 IS NULL OR (chat, id) IN
                    (SELECT chat, id FROM messages_text WHERE messages_text MATCH ?2))
               AND (?3 IS NULL OR at >= ?3)
               AND (?4 IS NULL OR at < ?4)
             ORDER BY at DESC, id DESC LIMIT ?5"
        ))
        .bind(chat)
        .bind(words)
        .bind(since)
        .bind(until)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        Ok(oldest_first(rows))
    }

    pub async fn oldest(&self, chat: &str) -> Result<Option<Message>, StoreError> {
        let row: Option<Row> = sqlx::query_as(select!(
            "FROM messages WHERE chat = ? ORDER BY at ASC, id ASC LIMIT 1"
        ))
        .bind(chat)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(message))
    }

    /// Messages holding every word of `text`, each as a prefix, newest first. Accents and case
    /// are ignored.
    pub async fn search(&self, text: &str, limit: u32) -> Result<Vec<Message>, StoreError> {
        let Some(query) = prefix_query(text) else {
            return Ok(Vec::new());
        };
        let rows: Vec<Row> = sqlx::query_as(select!(
            "FROM messages
             WHERE (chat, id) IN (SELECT chat, id FROM messages_text WHERE messages_text MATCH ?)
             ORDER BY at DESC, id DESC LIMIT ?"
        ))
        .bind(query)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(message).collect())
    }

    pub async fn message_by_id(&self, chat: &str, id: &str) -> Result<Option<Message>, StoreError> {
        let row: Option<Row> = sqlx::query_as(select!("FROM messages WHERE chat = ? AND id = ?"))
            .bind(chat)
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row.map(message))
    }

    /// Sets `sender`'s reaction to a stored message (see [`Message::react`]); a message not
    /// stored is left alone.
    pub async fn react(
        &self,
        chat: &str,
        id: &str,
        sender: Option<&str>,
        emoji: &str,
    ) -> Result<(), StoreError> {
        let Some(mut message) = self.message_by_id(chat, id).await? else {
            return Ok(());
        };
        message.react(sender, emoji);
        sqlx::query("UPDATE messages SET reactions = ? WHERE chat = ? AND id = ?")
            .bind(reactions_text(&message.reactions))
            .bind(chat)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Moves the user's stored messages up to `status`, whichever chat holds them (a receipt
    /// may name the person by another id than the chat's); one already further along stays.
    /// Returns how many messages it found.
    pub async fn set_status(&self, ids: &[String], status: Delivery) -> Result<u64, StoreError> {
        let mut transaction = self.pool.begin().await?;
        let mut found = 0;
        for id in ids {
            found += sqlx::query(
                "UPDATE messages SET status = MAX(COALESCE(status, 0), ?)
                 WHERE id = ? AND outgoing = 1",
            )
            .bind(delivery_rank(status))
            .bind(id)
            .execute(&mut *transaction)
            .await?
            .rows_affected();
        }
        transaction.commit().await?;
        Ok(found)
    }

    /// The phone said it has nothing older than what is stored.
    pub async fn mark_complete(&self, chat: &str) -> Result<(), StoreError> {
        sqlx::query("INSERT OR IGNORE INTO complete (chat) VALUES (?)")
            .bind(chat)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn is_complete(&self, chat: &str) -> Result<bool, StoreError> {
        let row: Option<(String,)> = sqlx::query_as("SELECT chat FROM complete WHERE chat = ?")
            .bind(chat)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row.is_some())
    }

    /// Lets go of the file, so its folder can be deleted.
    pub async fn close(&self) {
        self.pool.close().await;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};

    use super::*;

    pub const ANA: &str = "33600000001@s.whatsapp.net";

    pub fn message(chat: &str, id: &str, at: i64) -> Message {
        Message {
            id: id.into(),
            chat: chat.into(),
            outgoing: false,
            sender: Some("Ana".into()),
            sender_id: None,
            mentioned: false,
            text: format!("message {id}"),
            media: None,
            preview: None,
            reply: None,
            thumbnail: None,
            media_ref: None,
            reactions: Vec::new(),
            status: None,
            voice: None,
            at,
        }
    }

    /// A fresh folder per test, under the system's temporary folder.
    pub fn folder() -> PathBuf {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "orbit-whatsapp-store-{}-{nanos}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn ids(messages: &[Message]) -> Vec<&str> {
        messages.iter().map(|message| message.id.as_str()).collect()
    }

    #[tokio::test]
    async fn messages_are_kept_once_in_time_order_across_a_reopen() {
        let dir = folder();
        let file = dir.join("messages.db");
        let store = MessageStore::open(&file).await.unwrap();
        let mut photo = message(ANA, "m2", 20);
        photo.media = Some(MediaKind::Photo);
        photo.sender_id = Some("33600000002@s.whatsapp.net".into());
        photo.preview = Some(Box::new(LinkPreview {
            url: "https://example.org".into(),
            title: Some("Example".into()),
            description: None,
            thumbnail: Some("AQID".into()),
        }));
        photo.reply = Some(Box::new(Quote {
            id: "m1".into(),
            mine: true,
            text: "message m1".into(),
            media: None,
        }));
        photo.react(Some(ANA), "👍");
        photo.thumbnail = Some("AQID".into());
        photo.media_ref = Some(Box::new(MediaRef {
            direct_path: "/v/t62/abc".into(),
            media_key: "AQID".into(),
            file_sha256: "AQID".into(),
            file_enc_sha256: "AQID".into(),
            file_length: 3,
            mime: Some("image/jpeg".into()),
            file_name: None,
        }));
        let batch = [
            message(ANA, "m3", 30),
            photo.clone(),
            message(ANA, "m1", 10),
        ];
        assert_eq!(store.insert(&batch).await.unwrap(), 3);
        assert_eq!(store.insert(&batch[..2]).await.unwrap(), 0);
        store.close().await;

        let store = MessageStore::open(&file).await.unwrap();
        let latest = store.latest(ANA, 2).await.unwrap();
        assert_eq!(ids(&latest), ["m2", "m3"]);
        assert_eq!(latest[0], photo);
        assert_eq!(
            ids(&store.before(ANA, "m3", 10).await.unwrap()),
            ["m1", "m2"]
        );
        assert!(store.before(ANA, "m1", 10).await.unwrap().is_empty());
        assert!(store.before(ANA, "unknown", 10).await.unwrap().is_empty());
        assert_eq!(store.oldest(ANA).await.unwrap().unwrap().id, "m1");
        assert!(store
            .latest("other@s.whatsapp.net", 5)
            .await
            .unwrap()
            .is_empty());
        store.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn finds_messages_by_their_words_newest_first_even_from_an_older_file() {
        let dir = folder();
        let file = dir.join("messages.db");
        let old = SqlitePoolOptions::new()
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&file)
                    .create_if_missing(true),
            )
            .await
            .unwrap();
        sqlx::raw_sql(
            "CREATE TABLE messages (chat TEXT NOT NULL, id TEXT NOT NULL, outgoing INTEGER NOT NULL,
             sender TEXT, sender_id TEXT, text TEXT NOT NULL, media TEXT, at INTEGER NOT NULL,
             preview TEXT, PRIMARY KEY (chat, id));
             INSERT INTO messages VALUES ('c', 'old', 0, NULL, NULL, 'Réunion demain', NULL, 1, NULL);",
        )
        .execute(&old)
        .await
        .unwrap();
        old.close().await;

        let store = MessageStore::open(&file).await.unwrap();
        let mut newer = message(ANA, "new", 50);
        newer.text = "La reunion est déplacée".into();
        let mut other = message(ANA, "other", 60);
        other.text = "Rien à voir".into();
        store.insert(&[newer, other]).await.unwrap();

        assert_eq!(
            ids(&store.search("REUNI", 10).await.unwrap()),
            ["new", "old"]
        );
        assert_eq!(
            ids(&store.search("reunion deplac", 10).await.unwrap()),
            ["new"]
        );
        assert!(store.search("\" ?!", 10).await.unwrap().is_empty());
        store.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn find_keeps_the_newest_matches_of_a_period_in_one_chat_or_all() {
        let dir = folder();
        let store = MessageStore::open(&dir.join("messages.db")).await.unwrap();
        let club = "120363000000001@g.us";
        let mut lunch = message(club, "c1", 25);
        lunch.text = "Lunch at NOON?".into();
        store
            .insert(&[
                message(ANA, "m1", 10),
                message(ANA, "m2", 20),
                message(ANA, "m3", 30),
                lunch,
            ])
            .await
            .unwrap();
        let found = |chat, words, since, until, limit| {
            let store = store.clone();
            async move {
                let found = store.find(chat, words, since, until, limit).await.unwrap();
                found.iter().map(|m| m.id.clone()).collect::<Vec<_>>()
            }
        };
        assert_eq!(
            found(Some(ANA), None, Some(20), None, 10).await,
            ["m2", "m3"]
        );
        assert_eq!(found(Some(ANA), None, None, Some(30), 1).await, ["m2"]);
        assert_eq!(
            found(None, None, None, None, 10).await,
            ["m1", "m2", "c1", "m3"]
        );
        assert_eq!(found(None, Some("noon"), None, None, 10).await, ["c1"]);
        let mut cafe = message(ANA, "m4", 40);
        cafe.text = "Un Café à l'École".into();
        store.insert(&[cafe]).await.unwrap();
        assert_eq!(found(None, Some("cafe ecol"), None, None, 10).await, ["m4"]);
        assert_eq!(found(None, Some("ÉCOLE"), None, None, 10).await, ["m4"]);
        assert!(found(Some(ANA), Some("noon"), None, None, 10)
            .await
            .is_empty());
        store.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_file_made_before_previews_is_upgraded_and_keeps_its_messages() {
        let dir = folder();
        let file = dir.join("messages.db");
        let old = SqlitePoolOptions::new()
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&file)
                    .create_if_missing(true),
            )
            .await
            .unwrap();
        sqlx::raw_sql(
            "CREATE TABLE messages (chat TEXT NOT NULL, id TEXT NOT NULL, outgoing INTEGER NOT NULL,
             sender TEXT, sender_id TEXT, text TEXT NOT NULL, media TEXT, at INTEGER NOT NULL,
             PRIMARY KEY (chat, id));
             INSERT INTO messages VALUES ('c', 'm1', 0, NULL, NULL, 'old', NULL, 1);",
        )
        .execute(&old)
        .await
        .unwrap();
        old.close().await;

        let store = MessageStore::open(&file).await.unwrap();
        let kept = store.latest("c", 5).await.unwrap();
        assert_eq!(ids(&kept), ["m1"]);
        assert_eq!(kept[0].preview, None);
        assert_eq!(kept[0].reply, None);
        assert!(kept[0].reactions.is_empty());
        assert_eq!(kept[0].media_ref, None);
        store.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_reaction_updates_the_stored_message_and_survives_a_reopen() {
        let dir = folder();
        let file = dir.join("messages.db");
        let store = MessageStore::open(&file).await.unwrap();
        store.insert(&[message(ANA, "m1", 10)]).await.unwrap();
        store.react(ANA, "m1", Some(ANA), "❤️").await.unwrap();
        store.react(ANA, "m1", None, "👍").await.unwrap();
        store.react(ANA, "unknown", None, "👍").await.unwrap();
        store.close().await;

        let store = MessageStore::open(&file).await.unwrap();
        let mut expected = message(ANA, "m1", 10);
        expected.react(Some(ANA), "❤️");
        expected.react(None, "👍");
        assert_eq!(
            store.message_by_id(ANA, "m1").await.unwrap(),
            Some(expected)
        );
        store.react(ANA, "m1", None, "").await.unwrap();
        let kept = store.message_by_id(ANA, "m1").await.unwrap().unwrap();
        assert_eq!(kept.reactions.len(), 1);
        assert_eq!(store.message_by_id(ANA, "unknown").await.unwrap(), None);
        store.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_sent_messages_status_only_moves_forward_and_its_voice_is_kept() {
        let dir = folder();
        let store = MessageStore::open(&dir.join("messages.db")).await.unwrap();
        let mut sent = message(ANA, "s1", 10);
        sent.outgoing = true;
        sent.status = Some(Delivery::Sent);
        let voice = Voice {
            seconds: 7,
            waveform: vec![0, 40, 100],
        };
        sent.voice = Some(voice.clone());
        store.insert(&[sent, message(ANA, "r1", 11)]).await.unwrap();
        let ids = ["s1".to_owned(), "r1".to_owned()];
        assert_eq!(store.set_status(&ids, Delivery::Read).await.unwrap(), 1);
        store.set_status(&ids, Delivery::Delivered).await.unwrap();
        let status = |id: &'static str| {
            let store = store.clone();
            async move { store.message_by_id(ANA, id).await.unwrap().unwrap().status }
        };
        assert_eq!(status("s1").await, Some(Delivery::Read));
        let kept = store.message_by_id(ANA, "s1").await.unwrap().unwrap();
        assert_eq!(kept.voice, Some(voice));
        assert_eq!(status("r1").await, None);
        store.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn each_chat_gives_its_latest_message() {
        let dir = folder();
        let store = MessageStore::open(&dir.join("messages.db")).await.unwrap();
        let other = "33600000002@s.whatsapp.net";
        store
            .insert(&[
                message(ANA, "a2", 20),
                message(ANA, "a1", 10),
                message(other, "o1", 5),
                message(other, "o2", 5),
            ])
            .await
            .unwrap();

        let mut last = store.last_of_each().await.unwrap();
        last.sort_by(|a, b| a.chat.cmp(&b.chat));
        assert_eq!(ids(&last), ["a2", "o2"]);
        assert_eq!(last[0], message(ANA, "a2", 20));
        store.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn the_file_is_the_users_alone_and_remembers_complete_chats() {
        let dir = folder();
        let file = dir.join("messages.db");
        let store = MessageStore::open(&file).await.unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(!store.is_complete(ANA).await.unwrap());
        store.mark_complete(ANA).await.unwrap();
        store.mark_complete(ANA).await.unwrap();
        assert!(store.is_complete(ANA).await.unwrap());
        store.close().await;
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
