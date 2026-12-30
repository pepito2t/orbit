#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

use orbit_core::ports::BlockRepository;
use orbit_core::{BlockKind, MailQuery, OffsetDateTime, Uuid};
use orbit_store::mail::{
    Endpoint, FolderCursor, Gone, HeldCounts, IncomingMail, MailAccount, MailAddress, MailFolder,
    MailInvite, Mailbox, MissingBody, Outcome, Place, ServerState, ThreadSearch, UnreadCount,
    ACTION_ANSWERED, ACTION_MOVE, ACTION_SEEN, ACTION_STAR, ACTION_UNSTAR, ROLE_ARCHIVE,
    ROLE_INBOX, ROLE_JUNK, ROLE_TRASH,
};
use orbit_store::workspace::{home_feed, take_index_batch, ReadFilter};
use orbit_store::Store;

async fn setup() -> (Store, Uuid) {
    with_account(Store::in_memory().await.unwrap()).await
}

async fn with_account(store: Store) -> (Store, Uuid) {
    let endpoint = |host: &str| Endpoint {
        host: host.into(),
        port: 993,
        security: "tls".into(),
    };
    let account = MailAccount {
        id: Uuid::now_v7(),
        name: "Thomas".into(),
        email: "me@orbit.test".into(),
        username: "me@orbit.test".into(),
        imap: endpoint("imap.orbit.test"),
        smtp: endpoint("smtp.orbit.test"),
        created_at: OffsetDateTime::now_utc(),
        last_sync_at: None,
        last_error: None,
        auth: "password".into(),
        avatar: None,
        scopes: String::new(),
        provider: "imap".into(),
        has_mail: true,
        caldav: None,
    };
    store.mail().add_account(&account).await.unwrap();
    with_folders(&store, account.id, &[]).await;
    (store, account.id)
}

fn folder(name: &str, role: Option<&str>) -> MailFolder {
    MailFolder {
        name: name.into(),
        display: name.into(),
        delimiter: Some("/".into()),
        role: role.map(str::to_owned),
        selectable: true,
        cursor: FolderCursor::default(),
    }
}

/// The usual special folders, plus `extra` user folders.
async fn with_folders(store: &Store, account: Uuid, extra: &[&str]) {
    let mut folders = vec![
        folder("INBOX", Some("inbox")),
        folder("Archive", Some("archive")),
        folder("Sent", Some("sent")),
        folder("Drafts", Some("drafts")),
        folder("Junk", Some("junk")),
        folder("Trash", Some("trash")),
    ];
    folders.extend(extra.iter().map(|name| folder(name, None)));
    store.mail().set_folders(account, &folders).await.unwrap();
}

const MOVED: Outcome = Outcome::Done { keep_source: false };

fn listed(uid: u32, seen: bool) -> ServerState {
    ServerState {
        uid,
        seen,
        flagged: false,
        labels: None,
    }
}

const EVERY_UID: Gone<'static> = Gone::Unlisted { from_uid: 1 };

fn mail(uid: u32, id: &str, key: &str, from: &str, minutes: i64) -> IncomingMail {
    IncomingMail {
        folder: Some("INBOX".into()),
        uid: Some(uid),
        message_id: Some(id.into()),
        thread_key: key.into(),
        thread_title: "Budget".into(),
        subject: "Budget".into(),
        from: MailAddress {
            name: None,
            address: from.into(),
        },
        reply_to: Vec::new(),
        to: vec![MailAddress {
            name: None,
            address: "me@orbit.test".into(),
        }],
        cc: Vec::new(),
        references: Vec::new(),
        sent_at: OffsetDateTime::from_unix_timestamp(1_796_634_000 + minutes * 60).unwrap(),
        body: format!("message {id}"),
        html: None,
        attachments: Vec::new(),
        truncated: false,
        seen: false,
        outgoing: false,
        category: "signal".into(),
        draft: false,
        flagged: false,
        labels: Vec::new(),
        unsubscribe: None,
        unsubscribe_one_click: false,
        invite: None,
    }
}

#[tokio::test]
async fn replies_join_their_thread_and_duplicates_are_skipped() {
    let (store, account) = setup().await;
    let first = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap();
    let reply = store
        .mail()
        .ingest(account, &mail(2, "b@x", "a@x", "ana@x.com", 5))
        .await
        .unwrap()
        .unwrap();
    assert!(first.new_thread);
    assert!(!reply.new_thread);
    assert_eq!(reply.thread_id, first.thread_id);
    assert!(store
        .mail()
        .ingest(account, &mail(2, "b@x", "a@x", "ana@x.com", 5))
        .await
        .unwrap()
        .is_none());

    let block = store.blocks().get(first.thread_id).await.unwrap().unwrap();
    assert_eq!(block.kind, BlockKind::MailThread);
    assert_eq!(block.title, "Budget");
    let threads = store
        .mail()
        .threads("signal", false, None, 10)
        .await
        .unwrap();
    assert_eq!(threads.len(), 1);
    assert_eq!(threads[0].messages, 2);
    assert_eq!(threads[0].unread, 2);
    assert_eq!(threads[0].people, vec!["camille@x.com", "ana@x.com"]);
    assert_eq!(threads[0].sender.as_deref(), Some("camille@x.com"));
    assert_eq!(threads[0].snippet, "message b@x");
    assert_eq!(
        store
            .mail()
            .thread_messages(first.thread_id)
            .await
            .unwrap()
            .len(),
        2
    );
}

#[tokio::test]
async fn keeps_the_html_body() {
    let (store, account) = setup().await;
    let mut newsletter = mail(1, "n@x", "n@x", "news@x.com", 0);
    newsletter.html = Some("<p>Hello</p>".into());
    let stored = store
        .mail()
        .ingest(account, &newsletter)
        .await
        .unwrap()
        .unwrap();
    let plain = store
        .mail()
        .ingest(account, &mail(2, "p@x", "p@x", "ana@x.com", 1))
        .await
        .unwrap()
        .unwrap();
    let html_of = |mail: Vec<orbit_store::mail::StoredMail>| mail[0].html.clone();
    let thread = store
        .mail()
        .thread_messages(stored.thread_id)
        .await
        .unwrap();
    assert_eq!(html_of(thread).as_deref(), Some("<p>Hello</p>"));
    let thread = store.mail().thread_messages(plain.thread_id).await.unwrap();
    assert_eq!(html_of(thread).as_deref(), Some(""));
}

#[tokio::test]
async fn mail_stored_before_html_bodies_is_looked_up_once() {
    let dir = std::env::temp_dir().join(format!("orbit-html-{}", Uuid::now_v7()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("orbit.db");
    let (store, account) = with_account(Store::open(&path).await.unwrap()).await;
    let old = store
        .mail()
        .ingest(account, &mail(7, "old@x", "old@x", "news@x.com", 0))
        .await
        .unwrap()
        .unwrap();
    assert!(store
        .mail()
        .missing_bodies(old.thread_id)
        .await
        .unwrap()
        .is_empty());

    // As a row stored before migration 0038 reads.
    let raw = sqlx::SqlitePool::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    sqlx::query("UPDATE mail_messages SET html = NULL, body = ' ' WHERE id = ?")
        .bind(old.message_id.to_string())
        .execute(&raw)
        .await
        .unwrap();
    raw.close().await;

    let missing = store.mail().missing_bodies(old.thread_id).await.unwrap();
    assert_eq!(
        missing,
        vec![MissingBody {
            message: old.message_id,
            account,
            place: Some(("INBOX".into(), 7)),
        }]
    );
    store
        .mail()
        .set_body(old.message_id, "Hello", "<p>Hello</p>")
        .await
        .unwrap();
    let stored = store.mail().message(old.message_id).await.unwrap();
    assert_eq!(stored.html.as_deref(), Some("<p>Hello</p>"));
    assert_eq!(stored.body, "Hello");
    assert!(store
        .mail()
        .missing_bodies(old.thread_id)
        .await
        .unwrap()
        .is_empty());
    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test]
async fn read_state_follows_the_seen_flag_and_noise_stays_out_of_home() {
    let (store, account) = setup().await;
    let mut seen = mail(1, "a@x", "a@x", "camille@x.com", 0);
    seen.seen = true;
    let read_thread = store
        .mail()
        .ingest(account, &seen)
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let unread_thread = store
        .mail()
        .ingest(account, &mail(2, "b@x", "b@x", "ana@x.com", 1))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let mut promo = mail(3, "c@x", "c@x", "news@shop.com", 2);
    promo.category = "noise".into();
    let noise_thread = store
        .mail()
        .ingest(account, &promo)
        .await
        .unwrap()
        .unwrap()
        .thread_id;

    let unread = store.unread_ids().await.unwrap();
    assert!(
        !unread.contains(&read_thread),
        "mail already read elsewhere is not unread"
    );
    assert!(unread.contains(&unread_thread));

    let home: Vec<Uuid> = home_feed(&store, ReadFilter::All, &[], 50)
        .await
        .unwrap()
        .into_iter()
        .map(|(s, _)| s.block.id)
        .collect();
    assert!(home.contains(&unread_thread));
    assert!(!home.contains(&noise_thread), "Noise never reaches Home");
    let found: Vec<Uuid> = store
        .blocks()
        .search_title("budget", 50)
        .await
        .unwrap()
        .into_iter()
        .map(|b| b.id)
        .collect();
    assert!(found.contains(&unread_thread));
    assert!(
        !found.contains(&noise_thread),
        "newsletters never fill @ mentions or the palette"
    );
    let recent = store.blocks().recent_without_mail(50).await.unwrap();
    assert!(recent.iter().all(|b| b.kind != BlockKind::MailThread));

    assert_eq!(store.mail().unread_threads("signal").await.unwrap(), 1);
    assert_eq!(
        store.mail().mark_thread_seen(unread_thread).await.unwrap(),
        1
    );
    assert!(!store.unread_ids().await.unwrap().contains(&unread_thread));
    assert_eq!(store.mail().unread_threads("signal").await.unwrap(), 0);
    let pending = store.mail().pending(account).await.unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].action, ACTION_SEEN);
    assert_eq!(pending[0].uid, Some(2));
}

#[tokio::test]
async fn archiving_queues_a_move_and_undo_cancels_it() {
    let (store, account) = setup().await;
    let thread = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;

    store
        .mail()
        .set_thread_archived(thread, true)
        .await
        .unwrap();
    assert!(store
        .mail()
        .threads("signal", false, None, 10)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        store
            .mail()
            .threads("signal", true, None, 10)
            .await
            .unwrap()
            .len(),
        1
    );
    let pending = store.mail().pending(account).await.unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].action, ACTION_MOVE);
    assert_eq!(pending[0].target.as_deref(), Some("Archive"));

    store
        .mail()
        .set_thread_archived(thread, false)
        .await
        .unwrap();
    assert!(
        store.mail().pending(account).await.unwrap().is_empty(),
        "undo before sync: nothing to send"
    );

    store
        .mail()
        .set_thread_archived(thread, true)
        .await
        .unwrap();
    let archive = store.mail().pending(account).await.unwrap().remove(0);
    store.mail().finish_pending(&archive, MOVED).await.unwrap();
    store
        .mail()
        .set_thread_archived(thread, false)
        .await
        .unwrap();
    let back = store.mail().pending(account).await.unwrap();
    assert_eq!(back.len(), 1, "undo after sync moves it back from Archive");
    assert_eq!(back[0].folder.as_deref(), Some("Archive"));
    assert_eq!(back[0].uid, None);
}

#[tokio::test]
async fn reconcile_applies_changes_made_on_other_devices() {
    let (store, account) = setup().await;
    let kept = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let moved = store
        .mail()
        .ingest(account, &mail(2, "b@x", "b@x", "ana@x.com", 1))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let waiting = store
        .mail()
        .ingest(account, &mail(3, "c@x", "c@x", "leo@x.com", 2))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    // Read in Orbit, not sent yet: the server listing must not undo it.
    store.mail().mark_thread_seen(waiting).await.unwrap();

    // Another device read message 1 and archived message 2; message 3 still unread there.
    store
        .mail()
        .reconcile(
            account,
            "INBOX",
            &[listed(1, true), listed(3, false)],
            EVERY_UID,
        )
        .await
        .unwrap();

    let unread = store.unread_ids().await.unwrap();
    assert!(!unread.contains(&kept));
    assert!(!unread.contains(&waiting));
    assert!(store
        .blocks()
        .get(moved)
        .await
        .unwrap()
        .unwrap()
        .is_archived());
    assert!(!store
        .blocks()
        .get(kept)
        .await
        .unwrap()
        .unwrap()
        .is_archived());

    // New mail in an archived conversation brings it back.
    store
        .mail()
        .ingest(account, &mail(4, "d@x", "b@x", "ana@x.com", 3))
        .await
        .unwrap();
    assert!(!store
        .blocks()
        .get(moved)
        .await
        .unwrap()
        .unwrap()
        .is_archived());
}

#[tokio::test]
async fn sender_rules_refile_existing_threads_except_conversations() {
    let (store, account) = setup().await;
    store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "Deals@Shop.com", 0))
        .await
        .unwrap();
    let mut answered = mail(2, "b@x", "b@x", "deals@shop.com", 1);
    answered.outgoing = false;
    let conversation = store
        .mail()
        .ingest(account, &answered)
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let mut mine = mail(3, "c@x", "b@x", "me@orbit.test", 2);
    mine.outgoing = true;
    store.mail().ingest(account, &mine).await.unwrap();

    store
        .mail()
        .set_sender_rule("DEALS@shop.com", "noise")
        .await
        .unwrap();
    assert_eq!(
        store
            .mail()
            .sender_rule("deals@shop.com")
            .await
            .unwrap()
            .as_deref(),
        Some("noise")
    );
    let noise = store
        .mail()
        .threads("noise", false, None, 10)
        .await
        .unwrap();
    assert_eq!(noise.len(), 1);
    assert_eq!(
        store
            .mail()
            .thread_category(conversation)
            .await
            .unwrap()
            .as_deref(),
        Some("signal")
    );
}

#[tokio::test]
async fn mail_text_is_indexed_and_removing_an_account_removes_its_threads() {
    let (store, account) = setup().await;
    let thread = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let (sources, _) = take_index_batch(&store, 100).await.unwrap();
    let source = sources.iter().find(|s| s.block.id == thread).unwrap();
    assert!(source.body.contains("camille@x.com"));
    assert!(source.body.contains("message a@x"));

    store.mail().remove_account(account).await.unwrap();
    assert!(store.blocks().get(thread).await.unwrap().is_none());
    assert!(store.mail().accounts().await.unwrap().is_empty());
}

#[tokio::test]
async fn switching_to_google_sign_in_keeps_the_conversations() {
    let (store, account) = setup().await;
    let thread = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    store
        .mail()
        .set_sync_status(account, Some("Identifiants refusés"))
        .await
        .unwrap();

    let found = store
        .mail()
        .account_by_email("ME@orbit.test")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(found.id, account);
    store
        .mail()
        .set_account_auth(account, "google", Some("data:image/png;base64,AA"), None)
        .await
        .unwrap();
    let updated = store.mail().account(account).await.unwrap();
    assert_eq!(updated.auth, "google");
    assert_eq!(updated.avatar.as_deref(), Some("data:image/png;base64,AA"));
    assert_eq!(updated.last_error, None);
    assert_eq!(store.mail().thread_messages(thread).await.unwrap().len(), 1);
}

#[tokio::test]
async fn stars_and_labels_follow_both_sides() {
    let (store, account) = setup().await;
    let mut labelled = mail(1, "a@x", "a@x", "camille@x.com", 0);
    labelled.labels = vec!["\\Inbox".into(), "Clients".into()];
    let thread = store
        .mail()
        .ingest(account, &labelled)
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let summary = |store: Store| async move {
        store
            .mail()
            .threads("signal", false, None, 10)
            .await
            .unwrap()
            .remove(0)
    };
    assert_eq!(
        summary(store.clone()).await.labels,
        vec!["Clients"],
        "system labels hidden"
    );

    store.mail().set_thread_starred(thread, true).await.unwrap();
    assert!(summary(store.clone()).await.starred);
    assert_eq!(
        store.mail().pending(account).await.unwrap()[0].action,
        ACTION_STAR
    );
    store
        .mail()
        .set_thread_starred(thread, false)
        .await
        .unwrap();
    assert!(!summary(store.clone()).await.starred);
    assert!(
        store.mail().pending(account).await.unwrap().is_empty(),
        "unstar before sync cancels"
    );

    // Starred and relabelled on the phone.
    let remote = ServerState {
        uid: 1,
        seen: false,
        flagged: true,
        labels: Some(vec!["Perso".into()]),
    };
    store
        .mail()
        .reconcile(account, "INBOX", &[remote], EVERY_UID)
        .await
        .unwrap();
    let after = summary(store.clone()).await;
    assert!(after.starred);
    assert_eq!(after.labels, vec!["Perso"]);
    store
        .mail()
        .set_thread_starred(thread, false)
        .await
        .unwrap();
    assert_eq!(
        store.mail().pending(account).await.unwrap()[0].action,
        ACTION_UNSTAR
    );
}

#[tokio::test]
async fn trash_hides_everywhere_and_restore_works_before_and_after_sync() {
    let (store, account) = setup().await;
    let thread = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;

    store.mail().trash_thread(thread).await.unwrap();
    assert!(store
        .mail()
        .threads("signal", false, None, 10)
        .await
        .unwrap()
        .is_empty());
    assert!(
        store
            .mail()
            .threads("signal", true, None, 10)
            .await
            .unwrap()
            .is_empty(),
        "not in Archive either"
    );
    let pending = store.mail().pending(account).await.unwrap();
    assert_eq!(pending[0].target.as_deref(), Some("Trash"));

    store.mail().untrash_thread(thread).await.unwrap();
    assert_eq!(
        store
            .mail()
            .threads("signal", false, None, 10)
            .await
            .unwrap()
            .len(),
        1
    );
    assert!(store.mail().pending(account).await.unwrap().is_empty());

    store.mail().trash_thread(thread).await.unwrap();
    let pending = store.mail().pending(account).await.unwrap().remove(0);
    store.mail().finish_pending(&pending, MOVED).await.unwrap();
    store.mail().untrash_thread(thread).await.unwrap();
    let restore = store.mail().pending(account).await.unwrap();
    assert_eq!(restore.len(), 1, "restored from the server's trash");
    assert_eq!(restore[0].folder.as_deref(), Some("Trash"));
    assert_eq!(restore[0].target.as_deref(), Some("INBOX"));
}

#[tokio::test]
async fn threads_can_be_listed_for_one_account() {
    let (store, account) = setup().await;
    store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap();
    assert_eq!(
        store
            .mail()
            .threads("signal", false, Some(account), 10)
            .await
            .unwrap()
            .len(),
        1
    );
    assert!(store
        .mail()
        .threads("signal", false, Some(Uuid::now_v7()), 10)
        .await
        .unwrap()
        .is_empty());
}

async fn second_account(store: &Store) -> Uuid {
    let mut account = store.mail().accounts().await.unwrap().remove(0);
    account.id = Uuid::now_v7();
    account.email = "perso@orbit.test".into();
    store.mail().add_account(&account).await.unwrap();
    with_folders(store, account.id, &[]).await;
    account.id
}

async fn subjects(store: &Store, mailbox: Mailbox, account: Option<Uuid>) -> Vec<String> {
    let mut found: Vec<String> = store
        .mail()
        .mailbox_threads(mailbox, account, None, 10)
        .await
        .unwrap()
        .into_iter()
        .map(|thread| thread.snippet)
        .collect();
    found.sort();
    found
}

#[tokio::test]
async fn mailboxes_list_inbox_archive_sent_and_trash_per_account() {
    let (store, work) = setup().await;
    let home = second_account(&store).await;
    let ingest = |account: Uuid, mail: IncomingMail| {
        let store = store.clone();
        async move {
            store
                .mail()
                .ingest(account, &mail)
                .await
                .unwrap()
                .unwrap()
                .thread_id
        }
    };
    ingest(
        work,
        mail(1, "important@x", "important@x", "camille@x.com", 0),
    )
    .await;
    let mut newsletter = mail(2, "news@x", "news@x", "news@x.com", 1);
    newsletter.category = "noise".into();
    ingest(work, newsletter).await;
    let archived = ingest(work, mail(3, "old@x", "old@x", "ana@x.com", 2)).await;
    store
        .mail()
        .set_thread_archived(archived, true)
        .await
        .unwrap();
    let trashed = ingest(work, mail(4, "spam@x", "spam@x", "spam@x.com", 3)).await;
    store.mail().trash_thread(trashed).await.unwrap();
    let mut mine = mail(5, "mine@x", "mine@x", "me@orbit.test", 4);
    mine.folder = Some("Sent".into());
    mine.outgoing = true;
    mine.seen = true;
    ingest(work, mine).await;
    ingest(home, mail(6, "home@x", "home@x", "lea@x.com", 5)).await;

    assert_eq!(
        subjects(&store, Mailbox::Inbox, None).await,
        ["message home@x", "message important@x", "message news@x"],
        "mail only in Sent stays out of the inbox"
    );
    assert_eq!(
        subjects(&store, Mailbox::Inbox, Some(work)).await,
        ["message important@x", "message news@x"]
    );
    assert_eq!(
        subjects(&store, Mailbox::Noise, None).await,
        ["message news@x"]
    );
    assert_eq!(
        subjects(&store, Mailbox::Archive, Some(work)).await,
        ["message old@x"]
    );
    assert_eq!(
        subjects(&store, Mailbox::Sent, None).await,
        ["message mine@x"]
    );
    assert_eq!(
        subjects(&store, Mailbox::Trash, None).await,
        ["message spam@x"]
    );
    assert!(subjects(&store, Mailbox::Trash, Some(home))
        .await
        .is_empty());
}

#[tokio::test]
async fn unread_conversations_are_counted_per_account_and_mailbox() {
    let (store, work) = setup().await;
    let home = second_account(&store).await;
    let mail_store = store.mail();
    for uid in 1..=2 {
        let id = format!("w{uid}@x");
        mail_store
            .ingest(work, &mail(uid, &id, &id, "camille@x.com", 0))
            .await
            .unwrap();
    }
    let mut news = mail(3, "n@x", "n@x", "news@x.com", 0);
    news.category = "noise".into();
    mail_store.ingest(work, &news).await.unwrap();
    let archived = mail_store
        .ingest(work, &mail(4, "a@x", "a@x", "ana@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    mail_store
        .set_thread_archived(archived, true)
        .await
        .unwrap();
    let mut read = mail(5, "r@x", "r@x", "ana@x.com", 0);
    read.seen = true;
    mail_store.ingest(work, &read).await.unwrap();
    let trashed = mail_store
        .ingest(home, &mail(6, "t@x", "t@x", "spam@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    mail_store.trash_thread(trashed).await.unwrap();
    mail_store
        .ingest(home, &mail(7, "h@x", "h@x", "lea@x.com", 0))
        .await
        .unwrap();

    let mut counts = mail_store.unread_counts().await.unwrap();
    let key = |count: &UnreadCount| (count.account, count.folder.clone(), count.category.clone());
    counts.sort_by_key(key);
    let count = |account, folder: &str, role: &str, category: Option<&str>, unread| UnreadCount {
        account,
        folder: folder.into(),
        role: Some(role.into()),
        category: category.map(str::to_owned),
        unread,
    };
    let mut expected = vec![
        count(work, "INBOX", ROLE_INBOX, Some("signal"), 2),
        count(work, "INBOX", ROLE_INBOX, Some("noise"), 1),
        count(work, "Archive", ROLE_ARCHIVE, None, 1),
        count(home, "INBOX", ROLE_INBOX, Some("signal"), 1),
        count(home, "Trash", ROLE_TRASH, None, 1),
    ];
    expected.sort_by_key(key);
    assert_eq!(counts, expected);
}

#[tokio::test]
async fn messages_are_found_by_sender_period_and_words() {
    let (store, account) = setup().await;
    let mut camille = mail(1, "c1@x", "c1@x", "Camille.Roy@x.com", 0);
    camille.from.name = Some("Camille Roy".into());
    camille.body = "Le budget est à valider".into();
    store.mail().ingest(account, &camille).await.unwrap();
    store
        .mail()
        .ingest(
            account,
            &mail(2, "c2@x", "c2@x", "camille.roy@x.com", 60 * 24 * 10),
        )
        .await
        .unwrap();
    store
        .mail()
        .ingest(account, &mail(3, "o@x", "o@x", "other@x.com", 5))
        .await
        .unwrap();
    let at = |minutes: i64| {
        Some(OffsetDateTime::from_unix_timestamp(1_796_634_000 + minutes * 60).unwrap())
    };

    let by_name = store
        .mail()
        .search_messages(Some("camille"), None, None, None, false, 10)
        .await
        .unwrap();
    assert_eq!(by_name.len(), 2, "name or address, any case");
    let week = store
        .mail()
        .search_messages(Some("CAMILLE"), at(-1), at(60 * 24 * 7), None, false, 10)
        .await
        .unwrap();
    assert_eq!(
        week.iter()
            .map(|m| m.message_id.clone().unwrap())
            .collect::<Vec<_>>(),
        ["c1@x"]
    );
    let unread = || async {
        let found = store
            .mail()
            .search_messages(None, None, None, None, true, 10)
            .await
            .unwrap();
        found
            .into_iter()
            .filter_map(|mail| mail.message_id)
            .collect::<Vec<_>>()
    };
    let before = unread().await;
    assert!(before.contains(&"c1@x".to_owned()));
    store
        .mail()
        .mark_thread_seen(week[0].thread_id)
        .await
        .unwrap();
    let after = unread().await;
    assert_eq!(after.len(), before.len() - 1);
    assert!(!after.contains(&"c1@x".to_owned()), "read mail is left out");
    let words = store
        .mail()
        .search_messages(None, None, None, Some("BUDGET est"), false, 10)
        .await
        .unwrap();
    assert_eq!(words.len(), 1);
    store.mail().trash_thread(week[0].thread_id).await.unwrap();
    assert!(store
        .mail()
        .search_messages(None, None, None, Some("budget est"), false, 10)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn searching_mail_pages_through_ties_without_duplicates_or_misses() {
    let (store, account) = setup().await;
    // Ten messages share each minute, so page boundaries fall inside a tie.
    for i in 0..1001u32 {
        let id = format!("m{i}@x");
        let mut message = mail(i + 1, &id, &id, "camille@x.com", i64::from(i / 10));
        if i == 0 {
            message.body = "the oldest needle".into();
        }
        store.mail().ingest(account, &message).await.unwrap();
    }

    let all = store
        .mail()
        .search_messages(None, None, None, None, false, 5000)
        .await
        .unwrap();
    let ids: std::collections::HashSet<_> = all.iter().map(|m| m.id).collect();
    assert_eq!(all.len(), 1001);
    assert_eq!(ids.len(), 1001, "no message twice");
    assert!(all
        .windows(2)
        .all(|pair| pair[0].sent_at >= pair[1].sent_at));

    let needle = store
        .mail()
        .search_messages(None, None, None, Some("needle"), false, 10)
        .await
        .unwrap();
    assert_eq!(needle.len(), 1, "a match past the first pages is found");
    assert_eq!(needle[0].message_id.as_deref(), Some("m0@x"));
}

#[tokio::test]
async fn undoing_the_trash_of_an_archived_thread_keeps_it_archived() {
    let (store, account) = setup().await;
    let thread = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    store
        .mail()
        .set_thread_archived(thread, true)
        .await
        .unwrap();
    store.mail().trash_thread(thread).await.unwrap();
    // The undo puts it back where the list showed it.
    store
        .mail()
        .move_thread(
            thread,
            Some(Place::Role(ROLE_TRASH)),
            Place::Role(ROLE_ARCHIVE),
        )
        .await
        .unwrap();
    let archived = store
        .mail()
        .threads("signal", true, None, 10)
        .await
        .unwrap();
    assert_eq!(archived.len(), 1, "back in Archive, not in the inbox");
    assert!(store
        .mail()
        .threads("signal", false, None, 10)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn an_undo_landing_while_the_pass_sends_the_action_is_followed() {
    let (store, account) = setup().await;
    let ingest = |uid, id: &'static str| {
        let store = store.clone();
        async move {
            store
                .mail()
                .ingest(account, &mail(uid, id, id, "camille@x.com", 0))
                .await
                .unwrap()
                .unwrap()
                .thread_id
        }
    };
    let inbox = |archived| {
        let store = store.clone();
        async move {
            store
                .mail()
                .threads("signal", archived, None, 10)
                .await
                .unwrap()
                .len()
        }
    };

    // Trash: the pass loaded it, the undo lands, then the server's move completes.
    let trashed = ingest(1, "a@x").await;
    store.mail().trash_thread(trashed).await.unwrap();
    let sending = store.mail().pending(account).await.unwrap().remove(0);
    store.mail().untrash_thread(trashed).await.unwrap();
    assert_eq!(inbox(false).await, 1);
    store.mail().finish_pending(&sending, MOVED).await.unwrap();
    assert_eq!(inbox(false).await, 1, "still where the undo put it");
    let back = store.mail().pending(account).await.unwrap();
    assert_eq!(back.len(), 1, "the server's trash gives it back");
    assert_eq!(back[0].folder.as_deref(), Some("Trash"));
    assert_eq!(back[0].target.as_deref(), Some("INBOX"));
    store.mail().finish_pending(&back[0], MOVED).await.unwrap();

    // Archive: the server archived it anyway, so it is brought back to the inbox.
    let archived = ingest(2, "b@x").await;
    store
        .mail()
        .set_thread_archived(archived, true)
        .await
        .unwrap();
    let sending = store.mail().pending(account).await.unwrap().remove(0);
    store
        .mail()
        .set_thread_archived(archived, false)
        .await
        .unwrap();
    store.mail().finish_pending(&sending, MOVED).await.unwrap();
    let back = store.mail().pending(account).await.unwrap();
    assert_eq!(back.len(), 1);
    assert_eq!(back[0].action, ACTION_MOVE);
    assert_eq!(back[0].folder.as_deref(), Some("Archive"));
    assert_eq!(inbox(false).await, 2);
    store.mail().finish_pending(&back[0], MOVED).await.unwrap();

    // Undone then redone before the server answered: nothing more to send.
    store
        .mail()
        .set_thread_archived(archived, true)
        .await
        .unwrap();
    let sending = store.mail().pending(account).await.unwrap().remove(0);
    store
        .mail()
        .set_thread_archived(archived, false)
        .await
        .unwrap();
    store
        .mail()
        .set_thread_archived(archived, true)
        .await
        .unwrap();
    store.mail().finish_pending(&sending, MOVED).await.unwrap();
    assert!(store.mail().pending(account).await.unwrap().is_empty());
    assert_eq!(inbox(true).await, 1);
}

#[tokio::test]
async fn mail_moved_back_to_the_inbox_elsewhere_brings_its_thread_back() {
    let (store, account) = setup().await;
    let ingest = |message: IncomingMail| {
        let store = store.clone();
        async move { store.mail().ingest(account, &message).await.unwrap() }
    };
    let shown = |archived| {
        let store = store.clone();
        async move {
            store
                .mail()
                .threads("signal", archived, None, 10)
                .await
                .unwrap()
                .len()
        }
    };
    let archived = ingest(mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .thread_id;
    store
        .mail()
        .set_thread_archived(archived, true)
        .await
        .unwrap();
    let sent = store.mail().pending(account).await.unwrap().remove(0);
    store.mail().finish_pending(&sent, MOVED).await.unwrap();
    let trashed = ingest(mail(2, "b@x", "b@x", "ana@x.com", 0))
        .await
        .unwrap()
        .thread_id;
    store.mail().trash_thread(trashed).await.unwrap();
    let sent = store.mail().pending(account).await.unwrap().remove(0);
    store.mail().finish_pending(&sent, MOVED).await.unwrap();
    assert_eq!(shown(false).await, 0);

    // Both read already, so only the move back can bring them to the inbox.
    let mut back = mail(10, "a@x", "a@x", "camille@x.com", 0);
    back.seen = true;
    assert!(ingest(back).await.is_none());
    let mut restored = mail(11, "b@x", "b@x", "ana@x.com", 0);
    restored.seen = true;
    assert!(ingest(restored).await.is_none());
    assert_eq!(shown(false).await, 2);

    // Archived in Orbit, not sent yet: a new listing of the same inbox mail leaves it archived.
    store
        .mail()
        .set_thread_archived(archived, true)
        .await
        .unwrap();
    let mut again = mail(12, "a@x", "a@x", "camille@x.com", 0);
    again.seen = true;
    ingest(again).await;
    assert_eq!(shown(true).await, 1);
}

#[tokio::test]
async fn uids_found_again_by_message_id_after_a_renumbering_work_again() {
    let (store, account) = setup().await;
    let thread = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    store
        .mail()
        .rebind_folder(
            account,
            "INBOX",
            &[(101, "a@x".into()), (102, "unknown@x".into())],
        )
        .await
        .unwrap();
    store
        .mail()
        .reconcile(account, "INBOX", &[listed(101, true)], EVERY_UID)
        .await
        .unwrap();
    assert!(!store.unread_ids().await.unwrap().contains(&thread));
    assert_eq!(
        store.mail().oldest_uid(account, "INBOX").await.unwrap(),
        Some(101)
    );
}

#[tokio::test]
async fn clearing_a_sender_rule_forgets_it_and_refiles_the_threads() {
    let (store, account) = setup().await;
    let thread = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    store
        .mail()
        .set_sender_rule("Camille@x.com", "noise")
        .await
        .unwrap();
    store
        .mail()
        .clear_sender_rule("camille@x.com", "signal")
        .await
        .unwrap();
    assert_eq!(
        store.mail().sender_rule("camille@x.com").await.unwrap(),
        None
    );
    assert_eq!(
        store
            .mail()
            .thread_category(thread)
            .await
            .unwrap()
            .as_deref(),
        Some("signal")
    );
}

#[tokio::test]
async fn undo_follows_what_actually_moved() {
    let (store, account) = setup().await;
    let thread = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    store
        .mail()
        .ingest(account, &mail(2, "b@x", "a@x", "ana@x.com", 5))
        .await
        .unwrap();

    // Half the conversation archived on the server before the undo: that half comes back.
    store
        .mail()
        .set_thread_archived(thread, true)
        .await
        .unwrap();
    let first = store.mail().pending(account).await.unwrap().remove(0);
    store.mail().finish_pending(&first, MOVED).await.unwrap();
    store
        .mail()
        .set_thread_archived(thread, false)
        .await
        .unwrap();
    let back = store.mail().pending(account).await.unwrap();
    assert_eq!(back.len(), 1);
    assert_eq!(back[0].action, ACTION_MOVE);
    assert_eq!(back[0].message, first.message);
    store.mail().finish_pending(&back[0], MOVED).await.unwrap();

    // The server refused the trash, then the undo landed: nothing to follow.
    store.mail().trash_thread(thread).await.unwrap();
    let refused = store.mail().pending(account).await.unwrap().remove(0);
    store.mail().untrash_thread(thread).await.unwrap();
    store
        .mail()
        .finish_pending(&refused, Outcome::Dropped)
        .await
        .unwrap();
    assert!(store.mail().pending(account).await.unwrap().is_empty());
    assert_eq!(
        store
            .mail()
            .threads("signal", false, None, 10)
            .await
            .unwrap()
            .len(),
        1
    );
}

fn in_folder(folder: &str, uid: u32, id: &str, key: &str, minutes: i64) -> IncomingMail {
    let mut found = mail(uid, id, key, "camille@x.com", minutes);
    found.folder = Some(folder.into());
    found
}

async fn listing(store: &Store, mailbox: Mailbox, folder: Option<&str>) -> Vec<String> {
    store
        .mail()
        .mailbox_threads(mailbox, None, folder, 10)
        .await
        .unwrap()
        .into_iter()
        .map(|thread| thread.snippet)
        .collect()
}

#[tokio::test]
async fn a_snoozed_thread_waits_out_of_the_inbox_then_comes_back_on_top_unread() {
    let (store, account) = setup().await;
    let mut read = mail(1, "a@x", "a@x", "camille@x.com", 0);
    read.seen = true;
    let snoozed = store
        .mail()
        .ingest(account, &read)
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    store
        .mail()
        .ingest(account, &mail(2, "b@x", "b@x", "ana@x.com", 10))
        .await
        .unwrap();
    let due = OffsetDateTime::from_unix_timestamp(1_796_640_000).unwrap();
    store
        .mail()
        .snooze_thread(snoozed, Some(due))
        .await
        .unwrap();

    assert_eq!(listing(&store, Mailbox::Inbox, None).await, ["message b@x"]);
    assert_eq!(
        listing(&store, Mailbox::Snoozed, None).await,
        ["message a@x"]
    );
    assert_eq!(store.mail().next_snooze_at().await.unwrap(), Some(due));
    let home = home_feed(&store, ReadFilter::All, &[], 10).await.unwrap();
    assert!(home.iter().all(|(summary, _)| summary.block.id != snoozed));

    assert!(store
        .mail()
        .wake_snoozed(due - time::Duration::minutes(1))
        .await
        .unwrap()
        .is_empty());
    let woken = store.mail().wake_snoozed(due).await.unwrap();
    assert_eq!(woken, [(snoozed, "Budget".to_owned())]);
    assert_eq!(
        listing(&store, Mailbox::Inbox, None).await,
        ["message a@x", "message b@x"],
        "back on top"
    );
    assert!(listing(&store, Mailbox::Snoozed, None).await.is_empty());
    let inbox = store
        .mail()
        .mailbox_threads(Mailbox::Inbox, None, None, 10)
        .await
        .unwrap();
    assert_eq!(inbox[0].unread, 1);
    assert_eq!(store.mail().unread_threads("signal").await.unwrap(), 2);
    assert_eq!(store.mail().next_snooze_at().await.unwrap(), None);
}

#[tokio::test]
async fn a_new_answer_wakes_a_snoozed_thread_and_unsnoozing_brings_it_back() {
    let (store, account) = setup().await;
    let thread = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let later = OffsetDateTime::from_unix_timestamp(1_900_000_000).unwrap();
    store
        .mail()
        .snooze_thread(thread, Some(later))
        .await
        .unwrap();
    assert_eq!(
        store.mail().unread_threads("signal").await.unwrap(),
        0,
        "not on the badge while snoozed"
    );
    let mut reply = mail(2, "b@x", "a@x", "camille@x.com", 5);
    reply.references = vec!["a@x".into()];
    store.mail().ingest(account, &reply).await.unwrap();
    assert_eq!(listing(&store, Mailbox::Snoozed, None).await.len(), 0);
    assert_eq!(listing(&store, Mailbox::Inbox, None).await.len(), 1);

    store
        .mail()
        .snooze_thread(thread, Some(later))
        .await
        .unwrap();
    store.mail().snooze_thread(thread, None).await.unwrap();
    assert_eq!(listing(&store, Mailbox::Inbox, None).await.len(), 1);

    store
        .mail()
        .snooze_thread(thread, Some(later))
        .await
        .unwrap();
    store
        .mail()
        .set_thread_archived(thread, true)
        .await
        .unwrap();
    assert!(
        listing(&store, Mailbox::Snoozed, None).await.is_empty(),
        "archiving ends the snooze"
    );
    assert!(store
        .mail()
        .snooze_thread(Uuid::now_v7(), None)
        .await
        .is_err());
}

#[tokio::test]
async fn spam_and_trash_stay_out_of_the_inbox_home_and_the_badge() {
    let (store, account) = setup().await;
    let spam = store
        .mail()
        .ingest(account, &in_folder("Junk", 1, "spam@x", "spam@x", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let binned = store
        .mail()
        .ingest(account, &in_folder("Trash", 1, "bin@x", "bin@x", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    assert!(listing(&store, Mailbox::Inbox, None).await.is_empty());
    assert!(listing(&store, Mailbox::Archive, None).await.is_empty());
    assert_eq!(
        listing(&store, Mailbox::Junk, None).await,
        ["message spam@x"]
    );
    assert_eq!(
        listing(&store, Mailbox::Trash, None).await,
        ["message bin@x"]
    );
    assert_eq!(store.mail().unread_threads("signal").await.unwrap(), 0);
    let home = store.unread_ids().await.unwrap();
    assert!(!home.contains(&spam) && !home.contains(&binned));

    // An inbox conversation read already, then a newsletter-looking reply lands in spam.
    let mut read = mail(2, "talk@x", "talk@x", "camille@x.com", 0);
    read.seen = true;
    let talk = store
        .mail()
        .ingest(account, &read)
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let mut junk_reply = in_folder("Junk", 3, "talk-2@x", "talk@x", 5);
    junk_reply.category = "noise".into();
    store.mail().ingest(account, &junk_reply).await.unwrap();
    assert_eq!(
        store.mail().thread_category(talk).await.unwrap().as_deref(),
        Some("signal"),
        "only inbox mail sorts a conversation"
    );
    assert_eq!(
        store.mail().unread_threads("signal").await.unwrap(),
        0,
        "unread spam never reaches the badge"
    );
    let counts = store.mail().unread_counts().await.unwrap();
    assert!(counts
        .iter()
        .all(|count| count.role.as_deref() != Some(ROLE_INBOX)));
}

#[tokio::test]
async fn a_message_in_several_folders_shows_in_each_without_a_second_download() {
    let (store, account) = setup().await;
    with_folders(&store, account, &["Projects"]).await;
    store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap();
    let known = store
        .mail()
        .attach_uids(
            account,
            "Projects",
            &[(7, "a@x".into()), (8, "new@x".into())],
        )
        .await
        .unwrap();
    let uids: Vec<u32> = known.iter().map(|found| found.uid).collect();
    assert_eq!(uids, [7], "only new@x needs downloading");
    assert!(known[0].arrived);
    assert_eq!(listing(&store, Mailbox::Inbox, None).await, ["message a@x"]);
    assert_eq!(
        listing(&store, Mailbox::Folder, Some("Projects")).await,
        ["message a@x"]
    );

    // The inbox copy speaks for the flags: Projects saying "read" does not win.
    store
        .mail()
        .reconcile(account, "Projects", &[listed(7, true)], EVERY_UID)
        .await
        .unwrap();
    assert_eq!(store.mail().unread_threads("signal").await.unwrap(), 1);

    // A changes-only listing that does not mention it leaves it there; VANISHED removes it.
    store
        .mail()
        .reconcile(account, "Projects", &[], Gone::Vanished(&[]))
        .await
        .unwrap();
    assert_eq!(
        listing(&store, Mailbox::Folder, Some("Projects"))
            .await
            .len(),
        1
    );
    store
        .mail()
        .reconcile(account, "Projects", &[], Gone::Vanished(&[7]))
        .await
        .unwrap();
    assert!(listing(&store, Mailbox::Folder, Some("Projects"))
        .await
        .is_empty());
    assert_eq!(listing(&store, Mailbox::Inbox, None).await, ["message a@x"]);
}

#[tokio::test]
async fn gmail_labels_become_folders() {
    let (store, account) = setup().await;
    let gmail = [
        folder("INBOX", Some("inbox")),
        folder("[Gmail]/All Mail", Some("archive")),
        folder("[Gmail]/Sent Mail", Some("sent")),
        folder("[Gmail]/Spam", Some("junk")),
        folder("[Gmail]/Trash", Some("trash")),
        folder("Clients", None),
        folder("Perso/Famille", None),
    ];
    store.mail().set_folders(account, &gmail).await.unwrap();
    store
        .mail()
        .ingest(account, &in_folder("[Gmail]/All Mail", 5, "a@x", "a@x", 0))
        .await
        .unwrap();
    let labelled = |labels: &[&str]| ServerState {
        uid: 5,
        seen: false,
        flagged: false,
        labels: Some(labels.iter().map(|label| (*label).to_owned()).collect()),
    };
    let all_mail = "[Gmail]/All Mail";
    store
        .mail()
        .reconcile(
            account,
            all_mail,
            &[labelled(&["Clients", "\\Sent", "\\Important"])],
            EVERY_UID,
        )
        .await
        .unwrap();
    assert_eq!(
        listing(&store, Mailbox::Folder, Some("Clients"))
            .await
            .len(),
        1
    );
    assert_eq!(listing(&store, Mailbox::Sent, None).await.len(), 1);
    assert_eq!(listing(&store, Mailbox::Archive, None).await.len(), 1);

    store
        .mail()
        .reconcile(
            account,
            all_mail,
            &[labelled(&["Perso/Famille"])],
            EVERY_UID,
        )
        .await
        .unwrap();
    assert!(listing(&store, Mailbox::Folder, Some("Clients"))
        .await
        .is_empty());
    assert_eq!(
        listing(&store, Mailbox::Folder, Some("Perso/Famille"))
            .await
            .len(),
        1
    );

    // Gone from All Mail (deleted for good): its labels go with it.
    store
        .mail()
        .reconcile(account, all_mail, &[], EVERY_UID)
        .await
        .unwrap();
    assert!(listing(&store, Mailbox::Folder, Some("Perso/Famille"))
        .await
        .is_empty());
}

#[tokio::test]
async fn moving_to_a_folder_is_undone_or_redirected_before_the_sync() {
    let (store, account) = setup().await;
    with_folders(&store, account, &["Projects"]).await;
    let thread = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let inbox = Some(Place::Role(ROLE_INBOX));
    let moved = store
        .mail()
        .move_thread(thread, inbox, Place::Folder("Projects"))
        .await
        .unwrap();
    assert_eq!(moved, 1);
    assert!(listing(&store, Mailbox::Inbox, None).await.is_empty());
    assert_eq!(
        listing(&store, Mailbox::Folder, Some("Projects"))
            .await
            .len(),
        1
    );
    assert!(store
        .blocks()
        .get(thread)
        .await
        .unwrap()
        .unwrap()
        .is_archived());

    store
        .mail()
        .move_thread(
            thread,
            Some(Place::Folder("Projects")),
            Place::Role(ROLE_INBOX),
        )
        .await
        .unwrap();
    assert!(store.mail().pending(account).await.unwrap().is_empty());
    assert_eq!(listing(&store, Mailbox::Inbox, None).await.len(), 1);

    // Moved on before the server saw the first move: one move, straight there.
    store
        .mail()
        .move_thread(thread, inbox, Place::Folder("Projects"))
        .await
        .unwrap();
    store
        .mail()
        .move_thread(
            thread,
            Some(Place::Folder("Projects")),
            Place::Role(ROLE_JUNK),
        )
        .await
        .unwrap();
    let pending = store.mail().pending(account).await.unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].folder.as_deref(), Some("INBOX"));
    assert_eq!(pending[0].uid, Some(1));
    assert_eq!(pending[0].target.as_deref(), Some("Junk"));
    assert_eq!(listing(&store, Mailbox::Junk, None).await.len(), 1);

    // A copy (Gmail's All Mail) keeps the message where it was.
    store
        .mail()
        .finish_pending(&pending[0], Outcome::Done { keep_source: true })
        .await
        .unwrap();
    assert_eq!(listing(&store, Mailbox::Inbox, None).await.len(), 1);
    assert_eq!(listing(&store, Mailbox::Junk, None).await.len(), 1);
    assert!(
        store
            .mail()
            .move_thread(thread, inbox, Place::Role("nowhere"))
            .await
            .is_err(),
        "no folder with that role"
    );
}

#[tokio::test]
async fn new_gmail_mail_gets_its_labels_and_an_unchanged_listing_writes_nothing() {
    let (store, account) = setup().await;
    let gmail = [
        folder("INBOX", Some("inbox")),
        folder("[Gmail]/All Mail", Some("archive")),
        folder("Clients", None),
    ];
    store.mail().set_folders(account, &gmail).await.unwrap();
    let all_mail = "[Gmail]/All Mail";
    let mut labelled = in_folder(all_mail, 5, "a@x", "a@x", 0);
    labelled.labels = vec!["Clients".into()];
    store.mail().ingest(account, &labelled).await.unwrap();
    assert_eq!(
        listing(&store, Mailbox::Folder, Some("Clients"))
            .await
            .len(),
        1,
        "a new message is filed under its labels without waiting for a reconcile"
    );

    let unchanged = ServerState {
        uid: 5,
        seen: false,
        flagged: false,
        labels: Some(vec!["Clients".into()]),
    };
    let before = store.change_version().await.unwrap();
    store
        .mail()
        .reconcile(account, all_mail, &[unchanged], EVERY_UID)
        .await
        .unwrap();
    assert_eq!(store.change_version().await.unwrap(), before);
    assert_eq!(
        listing(&store, Mailbox::Folder, Some("Clients"))
            .await
            .len(),
        1
    );
}

#[tokio::test]
async fn drafts_are_not_sent_mail() {
    let (store, account) = setup().await;
    let mut news = mail(1, "n@x", "n@x", "news@x.com", 0);
    news.category = "noise".into();
    let thread = store
        .mail()
        .ingest(account, &news)
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let mut draft = in_folder("Drafts", 4, "d@x", "n@x", 5);
    draft.from.address = "me@orbit.test".into();
    draft.outgoing = true;
    draft.draft = true;
    draft.seen = true;
    store.mail().ingest(account, &draft).await.unwrap();
    assert_eq!(
        store
            .mail()
            .thread_category(thread)
            .await
            .unwrap()
            .as_deref(),
        Some("noise"),
        "a draft is not a reply yet"
    );
    assert!(listing(&store, Mailbox::Sent, None).await.is_empty());
    assert_eq!(listing(&store, Mailbox::Drafts, None).await.len(), 1);
    let messages = store.mail().thread_messages(thread).await.unwrap();
    assert!(messages.iter().any(|message| message.draft));
}

#[tokio::test]
async fn folders_gone_from_the_server_are_forgotten_and_unread_can_be_set_back() {
    let (store, account) = setup().await;
    with_folders(&store, account, &["Old"]).await;
    let thread = store
        .mail()
        .ingest(account, &in_folder("Old", 1, "a@x", "a@x", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    assert_eq!(listing(&store, Mailbox::Folder, Some("Old")).await.len(), 1);
    with_folders(&store, account, &[]).await;
    assert!(store
        .mail()
        .folders(account)
        .await
        .unwrap()
        .iter()
        .all(|folder| folder.name != "Old"));
    assert!(listing(&store, Mailbox::Folder, Some("Old"))
        .await
        .is_empty());
    assert_eq!(
        listing(&store, Mailbox::Archive, None).await.len(),
        1,
        "mail in no known folder shows under Archive"
    );

    let inbox = store
        .mail()
        .ingest(account, &mail(2, "b@x", "b@x", "ana@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    store.mail().mark_thread_seen(inbox).await.unwrap();
    assert_eq!(store.mail().set_thread_seen(inbox, false).await.unwrap(), 1);
    assert!(
        store.mail().pending(account).await.unwrap().is_empty(),
        "read then unread before the sync: nothing to send"
    );
    assert!(store.unread_ids().await.unwrap().contains(&inbox));
    assert!(!store.unread_ids().await.unwrap().contains(&thread));
}

#[tokio::test]
async fn the_outbox_hands_each_due_message_out_once_and_undo_loses_to_a_send_in_progress() {
    let (store, account) = setup().await;
    let now = OffsetDateTime::now_utc().replace_nanosecond(0).unwrap();
    let soon = store
        .mail()
        .queue_outgoing(account, "{\"to\":\"a\"}", now + time::Duration::seconds(5))
        .await
        .unwrap();
    let undone = store
        .mail()
        .queue_outgoing(account, "{}", now + time::Duration::seconds(5))
        .await
        .unwrap();
    let later = store
        .mail()
        .queue_outgoing(account, "{}", now + time::Duration::hours(1))
        .await
        .unwrap();

    assert!(store.mail().cancel_outgoing(undone).await.unwrap());
    assert!(store
        .mail()
        .claim_next_outgoing(now)
        .await
        .unwrap()
        .is_none());

    let due = store
        .mail()
        .claim_next_outgoing(now + time::Duration::seconds(10))
        .await
        .unwrap()
        .unwrap();
    assert_eq!((due.id, due.draft.as_str()), (soon, "{\"to\":\"a\"}"));
    assert!(
        !store.mail().cancel_outgoing(soon).await.unwrap(),
        "undo comes too late once the send started"
    );
    assert!(store
        .mail()
        .claim_next_outgoing(now + time::Duration::seconds(10))
        .await
        .unwrap()
        .is_none());
    assert_eq!(
        store.mail().next_outgoing_at().await.unwrap(),
        Some(now + time::Duration::hours(1))
    );

    let retry = now + time::Duration::minutes(5);
    store
        .mail()
        .retry_outgoing(soon, "Server unreachable.", retry)
        .await
        .unwrap();
    let again = store.mail().claim_next_outgoing(retry).await.unwrap();
    assert_eq!(again.unwrap().error.as_deref(), Some("Server unreachable."));
    store.mail().finish_outgoing(soon).await.unwrap();
    assert!(store.mail().cancel_outgoing(later).await.unwrap());
    assert_eq!(store.mail().next_outgoing_at().await.unwrap(), None);
}

#[tokio::test]
async fn mail_that_may_have_gone_is_never_sent_again_until_the_user_says_so() {
    let (store, account) = setup().await;
    let now = OffsetDateTime::now_utc().replace_nanosecond(0).unwrap();
    let id = store
        .mail()
        .queue_outgoing(account, "{}", now)
        .await
        .unwrap();
    store.mail().claim_next_outgoing(now).await.unwrap();
    // Orbit stops here, before it knows whether the message went.
    let cut_short = store
        .mail()
        .stop_unfinished_outgoing("No answer.")
        .await
        .unwrap();
    assert_eq!(cut_short.len(), 1);
    assert!(store
        .mail()
        .stop_unfinished_outgoing("No answer.")
        .await
        .unwrap()
        .is_empty());

    let later = now + time::Duration::days(1);
    assert!(store
        .mail()
        .claim_next_outgoing(later)
        .await
        .unwrap()
        .is_none());
    assert_eq!(store.mail().next_outgoing_at().await.unwrap(), None);
    let listed = store.mail().outgoing(id).await.unwrap().unwrap();
    assert_eq!(listed.error.as_deref(), Some("No answer."));

    assert!(store.mail().reschedule_outgoing(id, now).await.unwrap());
    assert!(store
        .mail()
        .claim_next_outgoing(now)
        .await
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn scheduled_mail_is_listed_soonest_first_and_send_now_makes_it_due() {
    let (store, account) = setup().await;
    let now = OffsetDateTime::now_utc().replace_nanosecond(0).unwrap();
    let monday = store
        .mail()
        .queue_outgoing(account, "{}", now + time::Duration::days(3))
        .await
        .unwrap();
    let tomorrow = store
        .mail()
        .queue_outgoing(account, "{}", now + time::Duration::days(1))
        .await
        .unwrap();
    let listed: Vec<Uuid> = store
        .mail()
        .outgoing_mail()
        .await
        .unwrap()
        .iter()
        .map(|mail| mail.id)
        .collect();
    assert_eq!(listed, [tomorrow, monday]);

    assert!(store.mail().reschedule_outgoing(monday, now).await.unwrap());
    let due = store.mail().claim_next_outgoing(now).await.unwrap();
    assert_eq!(due.map(|mail| mail.id), Some(monday));
    assert!(
        !store.mail().reschedule_outgoing(monday, now).await.unwrap(),
        "already going"
    );
    assert_eq!(
        store
            .mail()
            .outgoing(tomorrow)
            .await
            .unwrap()
            .map(|mail| mail.send_at),
        Some(now + time::Duration::days(1))
    );
}

#[tokio::test]
async fn a_second_reply_before_the_sync_keeps_answered_queued() {
    let (store, account) = setup().await;
    let message = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap()
        .message_id;
    store.mail().mark_answered(message).await.unwrap();
    store.mail().mark_answered(message).await.unwrap();
    let pending = store.mail().pending(account).await.unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].action, ACTION_ANSWERED);
}

#[tokio::test]
async fn a_reply_with_only_in_reply_to_joins_its_parents_thread() {
    let (store, account) = setup().await;
    let first = store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 0))
        .await
        .unwrap()
        .unwrap();
    let mut reply = mail(2, "b@x", "a@x", "ana@x.com", 5);
    reply.references = vec!["a@x".into()];
    store.mail().ingest(account, &reply).await.unwrap();
    // Keyed on its parent b@x, as a reply carrying In-Reply-To but no References is.
    let mut late = mail(3, "c@x", "b@x", "camille@x.com", 10);
    late.references = vec!["b@x".into()];
    let late = store.mail().ingest(account, &late).await.unwrap().unwrap();
    assert!(!late.new_thread);
    assert_eq!(late.thread_id, first.thread_id);
}

#[tokio::test]
async fn searching_mail_ignores_case_and_accents_beyond_ascii() {
    let (store, account) = setup().await;
    let mut message = mail(1, "a@x", "a@x", "elodie@x.com", 0);
    message.from.name = Some("Élodie".into());
    message.body = "Le budget de l'École".into();
    store.mail().ingest(account, &message).await.unwrap();
    let found = |from: Option<&'static str>, text: Option<&'static str>| {
        let store = store.clone();
        async move {
            store
                .mail()
                .search_messages(from, None, None, text, false, 10)
                .await
                .unwrap()
                .len()
        }
    };
    assert_eq!(found(Some("élodie"), None).await, 1);
    assert_eq!(found(None, Some("ÉCOLE")).await, 1);
    assert_eq!(found(None, Some("ecole")).await, 1);
    assert_eq!(found(None, Some("lycée")).await, 0);
}

#[tokio::test]
async fn a_thread_without_subject_keeps_an_empty_title() {
    let (store, account) = setup().await;
    let mut message = mail(1, "a@x", "a@x", "camille@x.com", 0);
    message.thread_title = "  ".into();
    let thread = store
        .mail()
        .ingest(account, &message)
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    let block = store.blocks().get(thread).await.unwrap().unwrap();
    assert_eq!(block.title, "");
}

#[tokio::test]
async fn starred_lists_flagged_conversations_out_of_trash_and_counts_held_ones() {
    let (store, account) = setup().await;
    let ingest = |incoming: IncomingMail| {
        let store = store.clone();
        async move {
            store
                .mail()
                .ingest(account, &incoming)
                .await
                .unwrap()
                .unwrap()
                .thread_id
        }
    };
    let inbox = ingest(mail(1, "a@x", "a@x", "camille@x.com", 0)).await;
    let mut noise = mail(2, "b@x", "b@x", "promo@x.com", 10);
    noise.category = "noise".into();
    let other = ingest(noise).await;
    let archived = ingest(in_folder("Archive", 3, "c@x", "c@x", 20)).await;
    let trashed = ingest(in_folder("Trash", 4, "d@x", "d@x", 30)).await;
    let mut draft = in_folder("Drafts", 5, "e@x", "e@x", 40);
    draft.draft = true;
    ingest(draft).await;
    for thread in [inbox, archived, trashed] {
        store.mail().set_thread_starred(thread, true).await.unwrap();
    }

    assert_eq!(
        listing(&store, Mailbox::Starred, None).await,
        ["message c@x", "message a@x"],
        "every folder but Trash, newest first"
    );

    assert_eq!(
        store.mail().unread_inbox_threads().await.unwrap(),
        2,
        "both categories, as the Inbox row"
    );
    assert_eq!(store.mail().unread_threads("signal").await.unwrap(), 1);

    store
        .mail()
        .snooze_thread(other, Some(OffsetDateTime::now_utc()))
        .await
        .unwrap();
    assert_eq!(
        store.mail().held_counts().await.unwrap(),
        HeldCounts {
            snoozed: 1,
            drafts: 1
        }
    );
    assert_eq!(store.mail().unread_inbox_threads().await.unwrap(), 1);
}

fn invite(method: &str, sequence: u32, occurrence: &str) -> MailInvite {
    MailInvite {
        uid: "review@example.com".into(),
        occurrence: occurrence.into(),
        organizer: "camille@x.com".into(),
        method: method.into(),
        sequence,
        stamp: 1_000,
        ics: format!("{method} {sequence}"),
    }
}

#[tokio::test]
async fn a_later_invitation_replaces_the_earlier_one() {
    let (store, account) = setup().await;
    let mut uid = 0;
    let mut receive = async |invite: MailInvite| {
        uid += 1;
        let mut incoming = mail(uid, &format!("i{uid}@x"), "i1@x", "camille@x.com", 0);
        incoming.invite = Some(invite);
        let stored = store.mail().ingest(account, &incoming).await.unwrap();
        stored.unwrap().message_id
    };
    let newer = async |message| store.mail().invite(message).await.unwrap().unwrap().newer;

    let first = receive(invite("REQUEST", 0, "")).await;
    let occurrence = receive(invite("REQUEST", 0, "20270111T083000Z")).await;
    assert_eq!(newer(first).await, None);

    // A stranger who knows the UID, and someone's answer, change nothing.
    let mut forged = invite("CANCEL", 9, "");
    forged.organizer = "mallory@x.com".into();
    receive(forged).await;
    receive(invite("REPLY", 5, "")).await;
    assert_eq!(newer(first).await, None);

    // Cancelling one occurrence leaves the series.
    receive(invite("CANCEL", 1, "20270111T083000Z")).await;
    assert_eq!(newer(occurrence).await.as_deref(), Some("CANCEL"));
    assert_eq!(newer(first).await, None);

    let update = receive(invite("REQUEST", 1, "")).await;
    assert_eq!(newer(first).await.as_deref(), Some("REQUEST"));
    assert_eq!(newer(update).await, None);
    receive(invite("CANCEL", 1, "")).await;
    assert_eq!(
        newer(update).await.as_deref(),
        Some("CANCEL"),
        "a cancel wins a tie"
    );
}

#[tokio::test]
async fn the_answer_to_an_invitation_is_kept() {
    let (store, account) = setup().await;
    let mut incoming = mail(1, "i@x", "i@x", "camille@x.com", 0);
    incoming.invite = Some(invite("REQUEST", 0, ""));
    let ingested = store.mail().ingest(account, &incoming).await.unwrap();
    let message = ingested.unwrap().message_id;
    let stored = store.mail().invite(message).await.unwrap().unwrap();
    assert_eq!((stored.ics.as_str(), stored.answer), ("REQUEST 0", None));
    store
        .mail()
        .set_invite_answer(message, "declined")
        .await
        .unwrap();
    let stored = store.mail().invite(message).await.unwrap().unwrap();
    assert_eq!(stored.answer.as_deref(), Some("declined"));
    let plain = mail(2, "p@x", "p@x", "camille@x.com", 0);
    let plain = store.mail().ingest(account, &plain).await.unwrap().unwrap();
    assert_eq!(store.mail().invite(plain.message_id).await.unwrap(), None);
}

async fn searched(store: &Store, input: &str, text_matches: Option<&[Uuid]>) -> Vec<String> {
    let query = MailQuery::parse(input);
    let midnight = |date: Option<time::Date>| date.map(|date| date.midnight().assume_utc());
    let mut found: Vec<String> = store
        .mail()
        .search_threads(ThreadSearch {
            query: &query,
            text_matches,
            since: midnight(query.after),
            until: midnight(query.before),
            also: &[],
            limit: 50,
        })
        .await
        .unwrap()
        .into_iter()
        .map(|thread| thread.snippet.replace("message ", ""))
        .collect();
    found.sort();
    found
}

#[tokio::test]
async fn search_filters_combine_on_one_message() {
    let (store, account) = setup().await;
    with_folders(&store, account, &["Projects/Été"]).await;
    let named = |name: &str, address: &str| MailAddress {
        name: Some(name.into()),
        address: address.into(),
    };
    // 2026-12-07, then a day later each.
    let mut a = mail(1, "a@x", "a@x", "zoe@x.com", 0);
    a.from = named("Zoé Martin", "zoe@x.com");
    a.subject = "Réunion d'équipe".into();
    a.attachments = vec![orbit_store::mail::MailAttachment {
        name: "plan.pdf".into(),
        size: None,
    }];
    let mut b = in_folder("Projects/Été", 2, "b@x", "b@x", 24 * 60);
    b.cc = vec![named("Léo", "leo@x.com")];
    b.seen = true;
    b.flagged = true;
    let c = in_folder("Trash", 3, "c@x", "c@x", 48 * 60);
    let d = in_folder("Archive", 4, "d@x", "d@x", 72 * 60);
    let mut ids = Vec::new();
    for incoming in [a, b, c, d] {
        let stored = store.mail().ingest(account, &incoming).await.unwrap();
        ids.push(stored.unwrap().thread_id);
    }

    for (input, expected) in [
        ("from:zoe", &["a@x"][..]),
        ("from:\"zoé martin\" subject:REUNION", &["a@x"]),
        ("from:zoe subject:budget", &[]),
        ("to:leo", &["b@x"]),
        ("to:me@orbit.test is:unread", &["a@x", "d@x"]),
        ("has:attachment", &["a@x"]),
        ("is:starred", &["b@x"]),
        ("in:ete", &["b@x"]),
        ("in:\"projects/été\"", &["b@x"]),
        ("in:trash", &["c@x"]),
        ("in:inbox in:archive", &["a@x", "d@x"]),
        ("in:nowhere", &[]),
        ("account:thomas", &["a@x", "b@x", "d@x"]),
        ("account:other", &[]),
        ("after:2026-12-08", &["b@x", "d@x"]),
        ("after:2026-12-08 before:2026-12-09", &["b@x"]),
        ("before:2026-12-08", &["a@x"]),
        ("from:", &[]),
    ] {
        assert_eq!(searched(&store, input, None).await, expected, "{input}");
    }
    let text = [ids[0], ids[2]];
    assert_eq!(
        searched(&store, "words", Some(&text)).await,
        ["a@x"],
        "the trashed one is left out"
    );
    assert!(searched(&store, "words is:starred", Some(&text))
        .await
        .is_empty());

    let query = MailQuery::parse("in:nowhere");
    let also = store
        .mail()
        .search_threads(ThreadSearch {
            query: &query,
            text_matches: None,
            since: None,
            until: None,
            also: &ids[3..],
            limit: 50,
        })
        .await
        .unwrap();
    assert_eq!(also.len(), 1, "what the server matched is always listed");
    assert_eq!(also[0].folder.as_deref(), Some("Archive"));
}

#[tokio::test]
async fn received_mail_counts_archived_mail_and_admits_a_sync_that_stops_short() {
    let (store, account) = setup().await;
    let base = 1_796_634_000;
    let range =
        |from_minutes: i64, to_minutes: i64| (base + from_minutes * 60, base + to_minutes * 60);
    let (from, to) = range(10, 100);
    let received = || {
        let store = store.clone();
        async move {
            store
                .mail()
                .received_between(from * 1000, to * 1000)
                .await
                .unwrap()
        }
    };
    let ingest = |incoming: IncomingMail| {
        let store = store.clone();
        async move { store.mail().ingest(account, &incoming).await.unwrap() }
    };
    ingest(mail(1, "a@x", "a@x", "camille@x.com", 20)).await;
    assert_eq!(received().await, None, "nothing older: unknown");

    ingest(mail(2, "b@x", "b@x", "camille@x.com", 0)).await;
    ingest(mail(3, "c@x", "c@x", "camille@x.com", 50)).await;
    ingest(mail(4, "d@x", "d@x", "camille@x.com", 200)).await;
    let mut sent = mail(5, "e@x", "e@x", "me@orbit.test", 60);
    sent.outgoing = true;
    ingest(sent).await;
    ingest(in_folder("Trash", 6, "f@x", "f@x", 70)).await;
    ingest(in_folder("Archive", 7, "g@x", "g@x", 80)).await;
    assert_eq!(received().await, Some(3), "a, c and the archived g");
}

#[tokio::test]
async fn mail_purged_from_the_trash_is_gone_but_mail_moved_elsewhere_shows_in_archive() {
    let (store, account) = setup().await;
    let mut binned = mail(3, "bin@x", "bin@x", "spam@x.com", 0);
    binned.folder = Some("Trash".into());
    store.mail().ingest(account, &binned).await.unwrap();
    store
        .mail()
        .ingest(account, &mail(1, "a@x", "a@x", "camille@x.com", 5))
        .await
        .unwrap();

    store
        .mail()
        .reconcile(account, "Trash", &[], EVERY_UID)
        .await
        .unwrap();
    store
        .mail()
        .reconcile(account, "INBOX", &[], EVERY_UID)
        .await
        .unwrap();

    assert_eq!(
        listing(&store, Mailbox::Archive, None).await,
        ["message a@x"]
    );
    let found = store
        .mail()
        .search_messages(Some("spam"), None, None, None, false, 10)
        .await
        .unwrap();
    assert!(found.is_empty());
}

#[tokio::test]
async fn a_moved_message_without_message_id_is_not_kept_twice() {
    let (store, account) = setup().await;
    let mut bare = mail(1, "unused", "bare", "camille@x.com", 0);
    bare.message_id = None;
    let thread = store
        .mail()
        .ingest(account, &bare)
        .await
        .unwrap()
        .unwrap()
        .thread_id;
    store
        .mail()
        .set_thread_archived(thread, true)
        .await
        .unwrap();
    let archive = store.mail().pending(account).await.unwrap().remove(0);
    store.mail().finish_pending(&archive, MOVED).await.unwrap();

    // The Archive listing downloads it again at its new UID.
    bare.folder = Some("Archive".into());
    bare.uid = Some(9);
    store.mail().ingest(account, &bare).await.unwrap();
    let archived = store
        .mail()
        .mailbox_threads(Mailbox::Archive, None, None, 10)
        .await
        .unwrap();
    assert_eq!(archived.len(), 1);
    assert_eq!(archived[0].messages, 1);
}
