//! End-to-end against a local GreenMail server (IMAP 3143, SMTP 3025):
//! `docker run -d -p 3025:3025 -p 3143:3143 -e GREENMAIL_OPTS='-Dgreenmail.setup.test.smtp
//!  -Dgreenmail.setup.test.imap -Dgreenmail.hostname=0.0.0.0
//!  -Dgreenmail.users=alice:secret@orbit.test,bob:secret@orbit.test -Dgreenmail.users.login=email'
//!  greenmail/standalone:2.1.4`
//! then `cargo test -p orbit-mail -- --ignored`.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use orbit_mail::{
    append_message, build_message, connect, fetch_since, move_message, parse_message, send,
    set_seen, Address, Outgoing, Security, ServerConfig,
};

fn account(user: &str, port: u16) -> ServerConfig {
    ServerConfig {
        host: "localhost".into(),
        port,
        security: Security::Plain,
        username: format!("{user}@orbit.test"),
        password: "secret".into(),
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
    send(&account("alice", 3025), message).await.unwrap();

    let mut session = connect(&account("bob", 3143)).await.unwrap();
    let mut found = None;
    for _ in 0..20 {
        let (_, messages) = fetch_since(&mut session, "INBOX", 0).await.unwrap();
        found = messages
            .into_iter()
            .find(|m| parse_message(&m.raw).is_some_and(|p| p.subject == subject));
        if found.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    let fetched = found.expect("message delivered");
    assert!(!fetched.seen, "fetching must not mark the message read");
    let (_, newer) = fetch_since(&mut session, "INBOX", fetched.uid)
        .await
        .unwrap();
    assert!(
        newer.iter().all(|m| m.uid > fetched.uid),
        "incremental fetch skips seen UIDs"
    );

    set_seen(&mut session, "INBOX", fetched.uid, true)
        .await
        .unwrap();
    let (_, again) = fetch_since(&mut session, "INBOX", fetched.uid - 1)
        .await
        .unwrap();
    assert!(again.iter().any(|m| m.uid == fetched.uid && m.seen));

    session.create("Archive").await.ok();
    move_message(&mut session, "INBOX", fetched.uid, "Archive")
        .await
        .unwrap();
    let (_, archived) = fetch_since(&mut session, "Archive", 0).await.unwrap();
    assert!(archived
        .iter()
        .any(|m| parse_message(&m.raw).unwrap().subject == subject));

    session.create("Sent").await.ok();
    append_message(&mut session, "Sent", &raw).await.unwrap();
    let (_, sent) = fetch_since(&mut session, "Sent", 0).await.unwrap();
    assert!(sent
        .iter()
        .any(|m| m.seen && parse_message(&m.raw).unwrap().subject == subject));
    session.logout().await.ok();
}

#[tokio::test]
async fn refuses_plain_text_to_remote_hosts() {
    let config = ServerConfig {
        host: "mail.example.com".into(),
        port: 143,
        security: Security::Plain,
        username: "x".into(),
        password: "y".into(),
    };
    let Err(error) = connect(&config).await else {
        panic!("plain text to a remote host must fail");
    };
    assert!(
        matches!(error, orbit_mail::MailError::PlainTextRefused(_)),
        "{error}"
    );
}
