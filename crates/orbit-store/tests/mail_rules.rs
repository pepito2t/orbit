#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

use orbit_core::{OffsetDateTime, Uuid};
use orbit_store::mail::{
    Endpoint, FolderCursor, IncomingMail, MailAccount, MailAddress, MailAttachment, MailFolder,
    MailRule, Mailbox, ACTION_MOVE, ACTION_SEEN, ACTION_STAR,
};
use orbit_store::Store;

async fn add_account(store: &Store, email: &str) -> Uuid {
    let endpoint = Endpoint {
        host: "mail.orbit.test".into(),
        port: 993,
        security: "tls".into(),
    };
    let account = MailAccount {
        id: Uuid::now_v7(),
        name: "Me".into(),
        email: email.into(),
        username: email.into(),
        imap: endpoint.clone(),
        smtp: endpoint,
        created_at: OffsetDateTime::UNIX_EPOCH,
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
    let folder = |name: &str, role: Option<&str>| MailFolder {
        name: name.into(),
        display: name.into(),
        delimiter: Some("/".into()),
        role: role.map(str::to_owned),
        selectable: true,
        cursor: FolderCursor::default(),
    };
    let folders = [
        folder("INBOX", Some("inbox")),
        folder("Archive", Some("archive")),
        folder("Sent", Some("sent")),
        folder("Trash", Some("trash")),
        folder("Work", None),
        folder("Shops", None),
    ];
    store
        .mail()
        .set_folders(account.id, &folders)
        .await
        .unwrap();
    for name in ["INBOX", "Archive"] {
        store
            .mail()
            .set_arrivals_from(account.id, name, 1)
            .await
            .unwrap();
    }
    account.id
}

async fn setup() -> (Store, Uuid) {
    let store = Store::in_memory().await.unwrap();
    let account = add_account(&store, "me@orbit.test").await;
    (store, account)
}

fn address(address: &str) -> MailAddress {
    MailAddress {
        name: None,
        address: address.into(),
    }
}

fn mail(uid: u32, from: &str, subject: &str) -> IncomingMail {
    IncomingMail {
        folder: Some("INBOX".into()),
        uid: Some(uid),
        message_id: Some(format!("{uid}@x")),
        thread_key: format!("{uid}@x"),
        thread_title: subject.into(),
        subject: subject.into(),
        from: address(from),
        reply_to: Vec::new(),
        to: vec![address("me@orbit.test")],
        cc: Vec::new(),
        references: Vec::new(),
        sent_at: OffsetDateTime::now_utc(),
        body: String::new(),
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

fn rule() -> MailRule {
    MailRule {
        id: Uuid::now_v7(),
        enabled: true,
        account: None,
        sender: String::new(),
        recipient: String::new(),
        subject: String::new(),
        has_attachment: false,
        archive: false,
        folder: None,
        mark_read: false,
        star: false,
        category: None,
    }
}

/// Stores a message as a sync pass does with new inbox mail.
async fn receive(store: &Store, account: Uuid, mail: &IncomingMail) -> Uuid {
    let stored = store.mail().ingest(account, mail).await.unwrap().unwrap();
    store
        .mail()
        .queue_for_rules(stored.message_id, "INBOX", mail.uid.unwrap())
        .await
        .unwrap();
    stored.message_id
}

async fn subjects(store: &Store, mailbox: Mailbox, folder: Option<&str>) -> Vec<String> {
    let mut subjects: Vec<String> = store
        .mail()
        .mailbox_threads(mailbox, None, folder, 50)
        .await
        .unwrap()
        .into_iter()
        .map(|thread| thread.subject)
        .collect();
    subjects.sort();
    subjects
}

#[tokio::test]
async fn every_condition_set_must_match() {
    let (store, account) = setup().await;
    let other = add_account(&store, "other@orbit.test").await;
    let full = MailRule {
        account: Some(account),
        sender: "shop.ch".into(),
        recipient: "team@orbit.test".into(),
        subject: "RÉSUMÉ".into(),
        has_attachment: true,
        archive: true,
        ..rule()
    };
    store.mail().save_rule(&full).await.unwrap();
    // Nothing set: it must never take the whole inbox.
    let empty = MailRule {
        archive: true,
        ..rule()
    };
    store.mail().save_rule(&empty).await.unwrap();
    let matching = |uid: u32, subject: &str| IncomingMail {
        cc: vec![address("Team@orbit.test")],
        attachments: vec![MailAttachment {
            name: "a.pdf".into(),
            size: None,
        }],
        ..mail(uid, "News@mail.shop.ch", subject)
    };
    receive(&store, account, &matching(1, "Votre resume 1")).await;
    let too_big = IncomingMail {
        attachments: Vec::new(),
        truncated: true,
        ..matching(2, "Resume 2, headers only")
    };
    receive(&store, account, &too_big).await;
    let sender = IncomingMail {
        from: address("news@myshop.ch"),
        ..matching(3, "resume, other sender")
    };
    receive(&store, account, &sender).await;
    let recipient = IncomingMail {
        cc: Vec::new(),
        ..matching(4, "resume, not to the team")
    };
    receive(&store, account, &recipient).await;
    receive(&store, account, &matching(5, "Other subject")).await;
    let no_file = IncomingMail {
        attachments: Vec::new(),
        ..matching(6, "resume without a file")
    };
    receive(&store, account, &no_file).await;
    receive(&store, other, &matching(7, "resume, other account")).await;

    assert_eq!(store.mail().sort_new_mail(account).await.unwrap().len(), 2);
    assert!(store.mail().sort_new_mail(other).await.unwrap().is_empty());
    assert_eq!(
        subjects(&store, Mailbox::Archive, None).await,
        ["Resume 2, headers only", "Votre resume 1"]
    );
    assert_eq!(subjects(&store, Mailbox::Inbox, None).await.len(), 5);
}

#[tokio::test]
async fn the_first_active_rule_that_matches_wins() {
    let (store, account) = setup().await;
    let to = |folder: &str, sender: &str| MailRule {
        account: Some(account),
        folder: Some(folder.into()),
        sender: sender.into(),
        ..rule()
    };
    let work = to("Work", "x.ch");
    let shops = to("Shops", "ana@x.ch");
    store.mail().save_rule(&work).await.unwrap();
    store.mail().save_rule(&shops).await.unwrap();
    receive(&store, account, &mail(1, "ana@x.ch", "One")).await;
    store.mail().sort_new_mail(account).await.unwrap();

    store
        .mail()
        .order_rules(&[shops.id, work.id])
        .await
        .unwrap();
    receive(&store, account, &mail(2, "ana@x.ch", "Two")).await;
    store.mail().sort_new_mail(account).await.unwrap();

    let off = MailRule {
        enabled: false,
        ..shops.clone()
    };
    store.mail().save_rule(&off).await.unwrap();
    assert_eq!(
        store.mail().rules().await.unwrap(),
        [off, work.clone()],
        "an edited rule keeps its place"
    );
    receive(&store, account, &mail(3, "ana@x.ch", "Three")).await;
    store.mail().sort_new_mail(account).await.unwrap();

    store.mail().delete_rule(work.id).await.unwrap();
    receive(&store, account, &mail(4, "ana@x.ch", "Four")).await;
    store.mail().sort_new_mail(account).await.unwrap();
    let in_folder = |name: &'static str| subjects(&store, Mailbox::Folder, Some(name));
    assert_eq!(in_folder("Work").await, ["One", "Three"]);
    assert_eq!(in_folder("Shops").await, ["Two"]);
    assert_eq!(subjects(&store, Mailbox::Inbox, None).await, ["Four"]);
}

#[tokio::test]
async fn a_rule_does_all_its_actions_on_the_matching_message_only() {
    let (store, account) = setup().await;
    let all = MailRule {
        account: Some(account),
        sender: "ana@x.ch".into(),
        folder: Some("Work".into()),
        mark_read: true,
        star: true,
        category: Some("noise".into()),
        ..rule()
    };
    store.mail().save_rule(&all).await.unwrap();
    let first = receive(&store, account, &mail(1, "leo@x.ch", "Plan")).await;
    let answer = IncomingMail {
        thread_key: "1@x".into(),
        ..mail(2, "ana@x.ch", "Re: Plan")
    };
    let second = receive(&store, account, &answer).await;
    let sorted = store.mail().sort_new_mail(account).await.unwrap();
    assert_eq!(sorted.len(), 1);
    assert_eq!(sorted[0].message, second);
    assert!(sorted[0].silent);

    let read = store.mail().message(second).await.unwrap();
    assert!(read.seen && read.flagged);
    let untouched = store.mail().message(first).await.unwrap();
    assert!(!untouched.seen && !untouched.flagged);
    let pending = store.mail().pending(account).await.unwrap();
    let actions: Vec<(Uuid, &str)> = pending
        .iter()
        .map(|action| (action.message, action.action.as_str()))
        .collect();
    assert_eq!(
        actions,
        [
            (second, ACTION_SEEN),
            (second, ACTION_STAR),
            (second, ACTION_MOVE)
        ]
    );
    assert_eq!(
        store
            .mail()
            .thread_category(untouched.thread_id)
            .await
            .unwrap()
            .as_deref(),
        Some("noise")
    );
    assert_eq!(
        subjects(&store, Mailbox::Inbox, None).await,
        ["Plan"],
        "the rest of the conversation stays in the inbox"
    );
}

#[tokio::test]
async fn a_rule_has_the_last_word_over_the_senders_category() {
    let (store, account) = setup().await;
    store
        .mail()
        .set_sender_rule("ana@x.ch", "noise")
        .await
        .unwrap();
    let important = MailRule {
        subject: "urgent".into(),
        category: Some("signal".into()),
        ..rule()
    };
    store.mail().save_rule(&important).await.unwrap();
    // As the sync stores mail from a sender kept in Other.
    for (uid, subject) in [(1, "Urgent: budget"), (2, "Newsletter")] {
        let noise = IncomingMail {
            category: "noise".into(),
            ..mail(uid, "ana@x.ch", subject)
        };
        receive(&store, account, &noise).await;
    }
    store.mail().sort_new_mail(account).await.unwrap();
    assert_eq!(
        subjects(&store, Mailbox::Signal, None).await,
        ["Urgent: budget"]
    );
    assert_eq!(subjects(&store, Mailbox::Noise, None).await, ["Newsletter"]);
}

#[tokio::test]
async fn the_users_own_mail_and_mail_orbit_cannot_recognise_are_never_sorted() {
    let (store, account) = setup().await;
    let everything = MailRule {
        subject: "note".into(),
        archive: true,
        ..rule()
    };
    store.mail().save_rule(&everything).await.unwrap();
    let sent = IncomingMail {
        folder: Some("Sent".into()),
        outgoing: true,
        ..mail(1, "alias@orbit.test", "Sent with an alias")
    };
    store.mail().ingest(account, &sent).await.unwrap();
    receive(
        &store,
        account,
        &mail(2, "alias@orbit.test", "Note to self"),
    )
    .await;
    let unknown = IncomingMail {
        message_id: None,
        ..mail(3, "cron@x.ch", "Note without an id")
    };
    receive(&store, account, &unknown).await;
    assert!(store
        .mail()
        .sort_new_mail(account)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(subjects(&store, Mailbox::Inbox, None).await.len(), 2);
}

#[tokio::test]
async fn existing_mail_is_sorted_on_request_only_and_respects_the_order() {
    let (store, account) = setup().await;
    receive(&store, account, &mail(1, "ana@x.ch", "Old one")).await;
    receive(&store, account, &mail(2, "leo@x.ch", "Old two")).await;
    receive(&store, account, &mail(3, "boss@x.ch", "From the boss")).await;
    store.mail().sort_new_mail(account).await.unwrap();

    let boss = MailRule {
        sender: "boss@x.ch".into(),
        star: true,
        ..rule()
    };
    let archive = MailRule {
        sender: "x.ch".into(),
        archive: true,
        ..rule()
    };
    store.mail().save_rule(&boss).await.unwrap();
    store.mail().save_rule(&archive).await.unwrap();
    store.mail().sort_new_mail(account).await.unwrap();
    assert_eq!(
        store.mail().count_rule_matches(archive.id).await.unwrap(),
        2
    );
    assert_eq!(
        subjects(&store, Mailbox::Inbox, None).await.len(),
        3,
        "counting changes nothing"
    );
    assert_eq!(store.mail().apply_rule(archive.id).await.unwrap(), 2);
    assert_eq!(
        subjects(&store, Mailbox::Inbox, None).await,
        ["From the boss"]
    );
    assert_eq!(store.mail().apply_rule(archive.id).await.unwrap(), 0);
}

#[tokio::test]
async fn a_rule_never_files_in_a_special_or_missing_folder() {
    let (store, account) = setup().await;
    let folders = store.mail().folders(account).await.unwrap();
    let to = |folder: &str| MailRule {
        account: Some(account),
        sender: "x.ch".into(),
        folder: Some(folder.into()),
        ..rule()
    };
    assert_eq!(to("Work").destination(&folders), Ok(Some("Work")));
    for (uid, folder) in [(1, "Trash"), (2, "Gone")] {
        let broken = to(folder);
        assert!(broken.destination(&folders).is_err(), "{folder}");
        store.mail().save_rule(&broken).await.unwrap();
        receive(&store, account, &mail(uid, "ana@x.ch", "Hello")).await;
        assert!(store
            .mail()
            .sort_new_mail(account)
            .await
            .unwrap()
            .is_empty());
        assert_eq!(store.mail().apply_rule(broken.id).await.unwrap(), 0);
        store.mail().delete_rule(broken.id).await.unwrap();
    }
    assert_eq!(subjects(&store, Mailbox::Inbox, None).await.len(), 2);
}
