//! End-to-end against a local GreenMail server (IMAP 3143, SMTP 3025):
//! `docker run -d -p 3025:3025 -p 3143:3143 -e GREENMAIL_OPTS='-Dgreenmail.setup.test.smtp
//!  -Dgreenmail.setup.test.imap -Dgreenmail.hostname=0.0.0.0
//!  -Dgreenmail.users=alice:secret@orbit.test,bob:secret@orbit.test -Dgreenmail.users.login=email'
//!  greenmail/standalone:2.1.4`
//! then `cargo test -p orbit-mail -- --ignored`.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use orbit_mail::{
    append_message, batches, build_message, check_smtp, connect, fetch_batch, find_by_message_id,
    list_changes, message_ids, move_message, parse_message, send, set_flag, Address, Credential,
    Features, FetchedMessage, FolderState, ImapSession, Listing, MailError, MailFlag, Outgoing,
    RemoteMessage, Security, ServerConfig,
};

/// The folder from `from_uid` up, as sync lists it after an earlier pass left it at `known`.
async fn listing(
    session: &mut ImapSession,
    folder: &str,
    known: &FolderState,
    from_uid: u32,
) -> Listing {
    list_changes(
        session,
        folder,
        known,
        from_uid,
        &Features::default(),
        u32::MAX,
    )
    .await
    .unwrap()
    .unwrap()
}

async fn list_all(session: &mut ImapSession, folder: &str) -> Vec<RemoteMessage> {
    listing(session, folder, &FolderState::default(), 1)
        .await
        .messages
}

async fn fetch_all(session: &mut ImapSession, folder: &str) -> Vec<FetchedMessage> {
    let listed = list_all(session, folder).await;
    let mut all = Vec::new();
    for batch in batches(&listed) {
        all.extend(fetch_batch(session, folder, &batch, false).await.unwrap());
    }
    all
}

fn account(user: &str, port: u16) -> ServerConfig {
    ServerConfig {
        host: "localhost".into(),
        port,
        security: Security::Plain,
        username: format!("{user}@orbit.test"),
        credential: Credential::Password("secret".into()),
    }
}

fn address(email: &str) -> Address {
    Address {
        name: None,
        address: email.into(),
    }
}

#[tokio::test]
#[ignore = "needs the GreenMail container"]
async fn sends_fetches_flags_and_moves_mail() {
    let subject = format!("Budget {}", std::process::id());
    let (message, raw) = build_message(&Outgoing {
        from: address("alice@orbit.test"),
        to: vec![address("bob@orbit.test")],
        subject: subject.clone(),
        text: "Les chiffres sont prêts.".into(),
        ..Outgoing::default()
    })
    .unwrap();
    check_smtp(&account("alice", 3025)).await.unwrap();
    send(&account("alice", 3025), message).await.unwrap();

    let mut session = connect(&account("bob", 3143)).await.unwrap();
    let mut found = None;
    for _ in 0..20 {
        found = fetch_all(&mut session, "INBOX")
            .await
            .into_iter()
            .find(|m| parse_message(&m.raw).is_some_and(|p| p.subject == subject));
        if found.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    let fetched = found.expect("message delivered");
    assert!(!fetched.seen, "fetching must not mark the message read");
    assert!(!fetched.truncated);
    let known = listing(&mut session, "INBOX", &FolderState::default(), 1)
        .await
        .state;
    let newer = listing(&mut session, "INBOX", &known, fetched.uid + 1)
        .await
        .messages;
    assert!(
        newer.iter().all(|m| m.uid > fetched.uid),
        "listing from a UID skips older ones, even with the N:* quirk"
    );

    set_flag(&mut session, "INBOX", fetched.uid, MailFlag::Seen, true)
        .await
        .unwrap();
    let listed = list_all(&mut session, "INBOX").await;
    assert!(listed
        .iter()
        .any(|m| m.uid == fetched.uid && m.seen && m.size > 0));

    let message_id = parse_message(&fetched.raw).unwrap().message_id.unwrap();
    session.create("Archive").await.ok();
    move_message(&mut session, "INBOX", fetched.uid, "Archive")
        .await
        .unwrap();
    let inbox = list_all(&mut session, "INBOX").await;
    assert!(
        inbox.iter().all(|m| m.uid != fetched.uid),
        "gone from the inbox"
    );
    let archived_uid = find_by_message_id(&mut session, "Archive", &message_id)
        .await
        .unwrap()
        .expect("found by Message-ID after the move");
    move_message(&mut session, "Archive", archived_uid, "INBOX")
        .await
        .unwrap();
    assert!(find_by_message_id(&mut session, "INBOX", &message_id)
        .await
        .unwrap()
        .is_some());

    session.create("Sent").await.ok();
    append_message(&mut session, "Sent", &raw).await.unwrap();
    assert!(fetch_all(&mut session, "Sent")
        .await
        .iter()
        .any(|m| m.seen && parse_message(&m.raw).unwrap().subject == subject));
    session.logout().await.ok();
}

#[tokio::test]
#[ignore = "needs the GreenMail container"]
async fn reads_message_ids_without_the_bodies() {
    let folder = format!("Ids {}", std::process::id());
    let (_, raw) = build_message(&Outgoing {
        from: address("alice@orbit.test"),
        to: vec![address("bob@orbit.test")],
        subject: "Identifiant".into(),
        text: "Corps".into(),
        ..Outgoing::default()
    })
    .unwrap();
    let expected = parse_message(&raw).unwrap().message_id.unwrap();
    let mut session = connect(&account("bob", 3143)).await.unwrap();
    session.create(&folder).await.ok();
    append_message(&mut session, &folder, &raw).await.unwrap();
    let listed = list_all(&mut session, &folder).await;
    let uids: Vec<u32> = listed.iter().map(|m| m.uid).collect();
    let found = message_ids(&mut session, &folder, &uids).await.unwrap();
    assert_eq!(found, vec![(uids[0], expected)]);
    session.delete(&folder).await.ok();
    session.logout().await.ok();
}

#[tokio::test]
async fn refuses_plain_text_to_remote_hosts() {
    let config = ServerConfig {
        host: "mail.example.com".into(),
        port: 143,
        security: Security::Plain,
        username: "x".into(),
        credential: Credential::Password("y".into()),
    };
    let Err(error) = connect(&config).await else {
        panic!("plain text to a remote host must fail");
    };
    assert!(
        matches!(error, orbit_mail::MailError::PlainTextRefused(_)),
        "{error}"
    );
}

/// TLS against real providers, with bogus credentials: the handshake must succeed and only the
/// login fail. `cargo test -p orbit-mail -- --ignored tls` (needs the network).
#[tokio::test]
#[ignore = "needs the network"]
async fn tls_handshakes_with_real_servers() {
    let config = |host: &str, port: u16, security: Security| ServerConfig {
        host: host.into(),
        port,
        security,
        username: "orbit-tls-check@invalid.example".into(),
        credential: Credential::Password("not-a-password".into()),
    };
    for host in ["imap.gmail.com", "mail.infomaniak.com"] {
        let error = connect(&config(host, 993, Security::Tls)).await.err();
        assert!(
            matches!(error, Some(MailError::Login(_))),
            "{host}: {error:?}"
        );
    }
    for (port, security) in [(465, Security::Tls), (587, Security::StartTls)] {
        let error = check_smtp(&config("smtp.gmail.com", port, security))
            .await
            .err();
        let text = error.as_ref().map(ToString::to_string).unwrap_or_default();
        assert!(
            matches!(error, Some(MailError::Smtp(_)))
                && !text.to_lowercase().contains("tls")
                && !text.contains("certificate"),
            "smtp.gmail.com:{port}: {text}"
        );
    }
}
