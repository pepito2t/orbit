#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

use orbit_core::{OffsetDateTime, Uuid};
use orbit_store::mail::{
    DraftSave, Endpoint, FolderCursor, IncomingMail, MailAccount, MailAddress, MailFolder,
};
use orbit_store::Store;

async fn account(store: &Store, email: &str) -> Uuid {
    let endpoint = |host: &str| Endpoint {
        host: host.into(),
        port: 993,
        security: "tls".into(),
    };
    let account = MailAccount {
        id: Uuid::now_v7(),
        name: "Thomas".into(),
        email: email.into(),
        username: email.into(),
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
    let folder = |name: &str, role: &str| MailFolder {
        name: name.into(),
        display: name.into(),
        delimiter: Some("/".into()),
        role: Some(role.into()),
        selectable: true,
        cursor: FolderCursor::default(),
    };
    store
        .mail()
        .set_folders(
            account.id,
            &[folder("INBOX", "inbox"), folder("Sent", "sent")],
        )
        .await
        .unwrap();
    account.id
}

fn save(id: Uuid, account: Uuid, text: &str) -> DraftSave<'_> {
    DraftSave {
        id,
        account_id: account,
        inline: false,
        state: text,
        draft: "{}",
        message_id: "<d1@orbit.test>",
    }
}

#[tokio::test]
async fn a_saved_draft_is_pushed_once_until_saved_again() {
    let store = Store::in_memory().await.unwrap();
    let me = account(&store, "me@orbit.test").await;
    let id = Uuid::now_v7();
    store.mail().save_draft(save(id, me, "one")).await.unwrap();

    let draft = store.mail().local_draft(id).await.unwrap().unwrap();
    assert_eq!(draft.message_id, "d1@orbit.test");
    let pending = store.mail().drafts_to_push(me).await.unwrap();
    assert_eq!(pending.len(), 1);

    // Saved again while the copy was on its way: still behind.
    store.mail().save_draft(save(id, me, "two")).await.unwrap();
    store
        .mail()
        .draft_pushed(id, me, draft.version)
        .await
        .unwrap();
    assert_eq!(store.mail().drafts_to_push(me).await.unwrap().len(), 1);
    let latest = store.mail().local_draft(id).await.unwrap().unwrap();
    store
        .mail()
        .draft_pushed(id, me, latest.version)
        .await
        .unwrap();
    assert!(store.mail().drafts_to_push(me).await.unwrap().is_empty());
    assert_eq!(latest.state, "two");
}

#[tokio::test]
async fn a_discarded_draft_waits_for_its_server_copy_to_go() {
    let store = Store::in_memory().await.unwrap();
    let me = account(&store, "me@orbit.test").await;
    let local_only = Uuid::now_v7();
    store
        .mail()
        .save_draft(save(local_only, me, "a"))
        .await
        .unwrap();
    store.mail().discard_draft(local_only).await.unwrap();
    assert!(store.mail().drafts_to_push(me).await.unwrap().is_empty());
    assert!(
        !store.mail().draft_pushed(local_only, me, 1).await.unwrap(),
        "discarded while its copy was on the way: that copy must be deleted"
    );

    let pushed = Uuid::now_v7();
    store
        .mail()
        .save_draft(save(pushed, me, "b"))
        .await
        .unwrap();
    let version = store
        .mail()
        .local_draft(pushed)
        .await
        .unwrap()
        .unwrap()
        .version;
    assert!(store
        .mail()
        .draft_pushed(pushed, me, version)
        .await
        .unwrap());
    store.mail().discard_draft(pushed).await.unwrap();
    assert!(store.mail().local_draft(pushed).await.unwrap().is_none());
    assert!(store.mail().local_drafts(None).await.unwrap().is_empty());
    let to_delete = store.mail().drafts_to_push(me).await.unwrap();
    assert!(to_delete[0].discarded);

    store.mail().draft_removed_from(pushed, me).await.unwrap();
    assert!(store.mail().drafts_to_push(me).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_draft_moved_to_another_account_leaves_the_first_one_first() {
    let store = Store::in_memory().await.unwrap();
    let work = account(&store, "me@work.test").await;
    let home = account(&store, "me@home.test").await;
    let id = Uuid::now_v7();
    store.mail().save_draft(save(id, work, "a")).await.unwrap();
    store.mail().draft_pushed(id, work, 1).await.unwrap();
    store.mail().save_draft(save(id, home, "a")).await.unwrap();

    assert!(store.mail().drafts_to_push(home).await.unwrap().is_empty());
    assert_eq!(store.mail().drafts_to_push(work).await.unwrap().len(), 1);
    store.mail().draft_removed_from(id, work).await.unwrap();
    assert_eq!(store.mail().drafts_to_push(home).await.unwrap().len(), 1);
    assert_eq!(
        store.mail().local_drafts(Some(home)).await.unwrap().len(),
        1
    );
    assert!(store
        .mail()
        .local_drafts(Some(work))
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn inline_replies_are_never_listed_or_pushed() {
    let store = Store::in_memory().await.unwrap();
    let me = account(&store, "me@orbit.test").await;
    let thread = Uuid::now_v7();
    store
        .mail()
        .save_draft(DraftSave {
            inline: true,
            ..save(thread, me, "Thanks!")
        })
        .await
        .unwrap();
    assert!(store.mail().local_drafts(None).await.unwrap().is_empty());
    assert!(store.mail().drafts_to_push(me).await.unwrap().is_empty());
    assert!(
        store
            .mail()
            .local_draft(thread)
            .await
            .unwrap()
            .unwrap()
            .inline
    );
    assert_eq!(store.mail().held_counts().await.unwrap().drafts, 0);

    store
        .mail()
        .save_draft(save(Uuid::now_v7(), me, "Plan"))
        .await
        .unwrap();
    assert_eq!(store.mail().held_counts().await.unwrap().drafts, 1);
}

fn person(name: Option<&str>, address: &str) -> MailAddress {
    MailAddress {
        name: name.map(str::to_owned),
        address: address.into(),
    }
}

fn message(
    id: &str,
    from: MailAddress,
    to: Vec<MailAddress>,
    outgoing: bool,
    minutes: i64,
) -> IncomingMail {
    IncomingMail {
        folder: Some(if outgoing { "Sent" } else { "INBOX" }.into()),
        uid: None,
        message_id: Some(id.into()),
        thread_key: id.into(),
        thread_title: "Hello".into(),
        subject: "Hello".into(),
        from,
        reply_to: Vec::new(),
        to,
        cc: Vec::new(),
        references: Vec::new(),
        sent_at: OffsetDateTime::from_unix_timestamp(1_796_634_000 + minutes * 60).unwrap(),
        body: String::new(),
        html: None,
        attachments: Vec::new(),
        truncated: false,
        seen: true,
        outgoing,
        draft: false,
        category: "signal".into(),
        flagged: false,
        labels: Vec::new(),
        unsubscribe: None,
        unsubscribe_one_click: false,
        invite: None,
    }
}

#[tokio::test]
async fn contacts_rank_people_written_to_before_people_heard_from() {
    let store = Store::in_memory().await.unwrap();
    let me = account(&store, "me@orbit.test").await;
    let mine = || person(Some("Me"), "me@orbit.test");
    let mail = store.mail();
    for (n, (from, to, outgoing)) in [
        (person(Some("News"), "news@shop.test"), vec![mine()], false),
        (person(Some("News"), "news@shop.test"), vec![mine()], false),
        (person(None, "news@shop.test"), vec![mine()], false),
        (
            mine(),
            vec![person(Some("Camille"), "Camille@X.test")],
            true,
        ),
        (mine(), vec![person(None, "ana@y.test")], true),
        (mine(), vec![person(None, "ana@y.test")], true),
    ]
    .into_iter()
    .enumerate()
    {
        let minutes = i64::try_from(n).unwrap();
        mail.ingest(
            me,
            &message(&format!("m{n}@x"), from, to, outgoing, minutes),
        )
        .await
        .unwrap();
    }
    let contacts = mail.contacts(10).await.unwrap();
    let order: Vec<&str> = contacts.iter().map(|c| c.address.as_str()).collect();
    assert_eq!(order, ["ana@y.test", "camille@x.test", "news@shop.test"]);
    assert_eq!(contacts[1].name.as_deref(), Some("Camille"));
    assert_eq!(
        contacts[2].name.as_deref(),
        Some("News"),
        "a later nameless one keeps the name"
    );
    assert_eq!((contacts[0].sent, contacts[2].received), (2, 3));
}
