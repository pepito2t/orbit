//! Calendar invitations in mail: what a message's calendar part says, and answering it, in
//! the account's calendar when the event is there, else with an iTIP reply by mail (ADR 0079).

use orbit_calendar::itip::{self, Invite};
use orbit_calendar::{When, RESPONSES};
use orbit_core::{OffsetDateTime, Uuid};
use orbit_mail::{build_invite_reply, Address, Outgoing, ParsedMessage};
use orbit_store::mail::{MailAccount, MailInvite, StoredInvite, StoredMail};
use orbit_store::Store;
use serde::Serialize;
use tauri::State;

use super::credentials::{credential_for, GoogleState};
use super::secrets::Secrets;
use super::{describe, reply_headers, rfc3339, send_and_file, AddressView, MailSecrets};
use crate::calendar::{self, AttendeeView};
use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::notifications::{self, Locale};
use crate::providers::own_addresses;

/// Clashing events named on the card.
const MAX_CLASHES: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum InviteKind {
    Request,
    Cancel,
    /// A guest's answer to the user's own invitation.
    Reply,
    /// An event sent for information: nothing to answer.
    Info,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum InviteState {
    Current,
    /// A later message changed the event.
    Replaced,
    Cancelled,
}

/// What the invite card shows. Every text comes from the sender: plain text, cut to size.
#[derive(Debug, Serialize, specta::Type)]
pub struct InviteView {
    pub kind: InviteKind,
    pub state: InviteState,
    pub title: String,
    pub location: Option<String>,
    /// Timed events: RFC 3339 instants. All-day: `start_date`, `end_date` (exclusive).
    pub start: Option<String>,
    pub end: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    /// The repetition rule, without `RRULE:`.
    pub repeat: Option<String>,
    /// About one occurrence of a series.
    pub occurrence: bool,
    pub organizer: Option<AddressView>,
    pub attendees: Vec<AttendeeView>,
    /// Every guest, `attendees` being cut.
    pub guests: u32,
    /// The user's answer: "accepted", "tentative" or "declined".
    pub answer: Option<String>,
    pub can_answer: bool,
    /// Titles of the user's events at the same time (the first occurrence, for a series).
    pub clashes: Vec<String>,
    /// A time zone Orbit does not know: the times were read as UTC.
    pub unknown_zone: Option<String>,
}

/// The calendar part of a message, ready to store. An unreadable one stays an attachment.
pub(super) fn found_in(parsed: &ParsedMessage) -> Option<MailInvite> {
    let ics = parsed.calendar.as_ref()?;
    let invite = itip::read_invite(ics, &[])
        .inspect_err(|error| tracing::debug!(%error, "unreadable calendar part"))
        .ok()?;
    Some(MailInvite {
        organizer: invite.organizer.map(|o| o.email).unwrap_or_default(),
        occurrence: invite.occurrence.unwrap_or_default(),
        uid: invite.uid,
        method: invite.method,
        sequence: invite.sequence,
        stamp: invite.stamp,
        ics: ics.clone(),
    })
}

fn kind_of(method: &str) -> InviteKind {
    match method {
        "REQUEST" => InviteKind::Request,
        "CANCEL" => InviteKind::Cancel,
        "REPLY" => InviteKind::Reply,
        _ => InviteKind::Info,
    }
}

fn state_of(invite: &Invite, newer: Option<&str>) -> InviteState {
    match newer {
        Some("CANCEL") => InviteState::Cancelled,
        Some(_) => InviteState::Replaced,
        None if invite.method == "CANCEL" || invite.event.status == "cancelled" => {
            InviteState::Cancelled
        }
        None => InviteState::Current,
    }
}

/// A received invitation, still valid, from someone else who can be told.
fn can_answer(mail: &StoredMail, invite: &Invite, state: InviteState, me: &[String]) -> bool {
    kind_of(&invite.method) == InviteKind::Request
        && state == InviteState::Current
        && !mail.outgoing
        && invite
            .organizer
            .as_ref()
            .is_some_and(|organizer| !me.contains(&organizer.email))
}

/// A message's invitation, with what it takes to show or answer it.
struct Received {
    mail: StoredMail,
    account: MailAccount,
    stored: StoredInvite,
    invite: Invite,
    state: InviteState,
    can_answer: bool,
}

async fn received(store: &Store, message: Uuid) -> Result<Option<Received>, CommandError> {
    let Some(stored) = store.mail().invite(message).await? else {
        return Ok(None);
    };
    let mail = store.mail().message(message).await?;
    let account = store.mail().account(mail.account_id).await?;
    let me = own_addresses(&account);
    let invite = itip::read_invite(&stored.ics, &me).map_err(CommandError::internal)?;
    let state = state_of(&invite, stored.newer.as_deref());
    Ok(Some(Received {
        can_answer: can_answer(&mail, &invite, state, &me),
        mail,
        account,
        stored,
        invite,
        state,
    }))
}

async fn view(store: &Store, received: Received) -> Result<InviteView, CommandError> {
    let Received {
        account,
        stored,
        invite,
        state,
        can_answer,
        ..
    } = received;
    let (answer, mut clashes) = if can_answer {
        let held =
            calendar::stored_answer(store, &account, &invite.uid, invite.occurrence.as_deref())
                .await?;
        let written = invite
            .event
            .response
            .clone()
            .filter(|response| response != "needsAction");
        // The calendar knows answers given elsewhere; the file only what the organizer knew.
        (
            held.or(stored.answer).or(written),
            calendar::clashes(store, &invite.event).await?,
        )
    } else {
        (stored.answer, Vec::new())
    };
    clashes.truncate(MAX_CLASHES);
    let event = invite.event;
    let instant = |at| match at {
        When::At(at) => Some(rfc3339(at)),
        When::Date(_) => None,
    };
    let date = |at| match at {
        When::At(_) => None,
        When::Date(date) => Some(date.to_string()),
    };
    Ok(InviteView {
        kind: kind_of(&invite.method),
        state,
        title: event.title,
        location: event.location,
        start: instant(event.start),
        end: instant(event.end),
        start_date: date(event.start),
        end_date: date(event.end),
        repeat: invite.repeat,
        occurrence: invite.occurrence.is_some(),
        organizer: invite.organizer.map(|organizer| AddressView {
            name: organizer.name,
            address: organizer.email,
        }),
        attendees: event
            .attendees
            .into_iter()
            .map(|person| AttendeeView {
                email: person.email,
                name: person.name,
                response: person.response,
                organizer: person.organizer,
                is_self: person.is_self,
            })
            .collect(),
        guests: u32::try_from(invite.guests).unwrap_or(u32::MAX),
        answer,
        can_answer,
        clashes,
        unknown_zone: invite.unknown_zone,
    })
}

/// The invitation a message carries; `None` for other mail, and for mail stored before Orbit
/// read invitations.
#[tauri::command]
#[specta::specta]
pub async fn mail_invite(
    store: State<'_, Store>,
    message: Uuid,
) -> Result<Option<InviteView>, CommandError> {
    match received(&store, message).await? {
        Some(received) => Ok(Some(view(&store, received).await?)),
        None => Ok(None),
    }
}

/// Answers an invitation ("accepted", "tentative" or "declined") and tells the organizer.
#[tauri::command]
#[specta::specta]
pub async fn answer_mail_invite(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    message: Uuid,
    response: String,
) -> Result<(), CommandError> {
    answer(
        &store,
        secrets.0.as_ref(),
        &google_state,
        message,
        &response,
    )
    .await
}

async fn answer(
    store: &Store,
    secrets: &dyn Secrets,
    google_state: &GoogleState,
    message: Uuid,
    response: &str,
) -> Result<(), CommandError> {
    if !RESPONSES.contains(&response) {
        return Err(CommandError::invalid("Unknown answer."));
    }
    let received = received(store, message)
        .await?
        .filter(|received| received.can_answer)
        .ok_or_else(|| CommandError::invalid("This invitation can't be answered any more."))?;
    // The calendar tells the organizer itself: a mail goes only when it did not.
    let told = calendar::answer_by_uid(
        store,
        secrets,
        google_state,
        &received.account,
        &received.invite.uid,
        received.invite.occurrence.as_deref(),
        response,
    )
    .await?;
    if !told {
        send_reply(store, secrets, google_state, &received, response).await?;
    }
    // Sent for real from here: a local failure must not make the user answer again.
    if let Err(error) = store.mail().set_invite_answer(message, response).await {
        tracing::error!(%error, "invitation answer not recorded");
    }
    mark_seen(store).await;
    Ok(())
}

/// Subject and text of the mail, for organizers whose mail app does not read iTIP.
fn reply_texts(locale: Locale, response: &str, name: &str, title: &str) -> (String, String) {
    let (prefix, verb) = match (locale, response) {
        (Locale::En, "accepted") => ("Accepted: ", "has accepted"),
        (Locale::En, "tentative") => ("Tentatively accepted: ", "has tentatively accepted"),
        (Locale::En, _) => ("Declined: ", "has declined"),
        (Locale::Fr, "accepted") => ("Accepté : ", "a accepté"),
        (Locale::Fr, "tentative") => ("Accepté provisoirement : ", "a accepté provisoirement"),
        (Locale::Fr, _) => ("Refusé : ", "a refusé"),
    };
    let text = match locale {
        Locale::En => format!("{name} {verb} this invitation: {title}"),
        Locale::Fr => format!("{name} {verb} cette invitation : {title}"),
    };
    (format!("{prefix}{title}"), text)
}

async fn send_reply(
    store: &Store,
    secrets: &dyn Secrets,
    google_state: &GoogleState,
    received: &Received,
    response: &str,
) -> Result<(), CommandError> {
    let Received {
        mail,
        account,
        stored,
        invite,
        ..
    } = received;
    let organizer = invite
        .organizer
        .as_ref()
        .ok_or_else(|| CommandError::invalid("This invitation can't be answered any more."))?;
    let me = invite.invited_as.as_ref().unwrap_or(&account.email);
    let ics = itip::reply(&stored.ics, me, response, OffsetDateTime::now_utc())
        .map_err(CommandError::internal)?;
    let locale = notifications::locale(store).await;
    let (subject, text) = reply_texts(locale, response, &account.name, &invite.event.title);
    let (in_reply_to, references) = reply_headers(store, Some(mail.id), None).await?;
    let outgoing = Outgoing {
        from: Address {
            name: Some(account.name.clone()),
            address: account.email.clone(),
        },
        to: vec![Address {
            name: organizer.name.clone(),
            address: organizer.email.clone(),
        }],
        subject,
        text,
        in_reply_to,
        references,
        ..Outgoing::default()
    };
    let (message, raw) = build_invite_reply(&outgoing, &ics)
        .map_err(|error| CommandError::invalid(describe(&error)))?;
    let credential = credential_for(store, secrets, google_state, account)
        .await
        .map_err(CommandError::invalid)?;
    send_and_file(store, account, &credential, message, &raw).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use std::sync::{Arc, Mutex};

    use orbit_mail::parse_message;
    use orbit_store::calendar::{CalendarInfo, EventExtras, EventRow};
    use orbit_store::mail::{Endpoint, IncomingMail, MailAddress};
    use time::macros::datetime;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    use super::*;
    use crate::mail::secrets::MemorySecrets;

    /// A mail server that takes every message and keeps it.
    async fn smtp() -> (u16, Arc<Mutex<Vec<String>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let messages = Arc::new(Mutex::new(Vec::new()));
        let kept = messages.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let (read, mut write) = stream.into_split();
                let mut lines = BufReader::new(read).lines();
                write.write_all(b"220 ready\r\n").await.unwrap();
                let mut data: Option<String> = None;
                while let Ok(Some(line)) = lines.next_line().await {
                    let answer = match &mut data {
                        Some(text) if line == "." => {
                            kept.lock().unwrap().push(std::mem::take(text));
                            data = None;
                            "250 kept"
                        }
                        Some(text) => {
                            text.push_str(&line);
                            text.push_str("\r\n");
                            continue;
                        }
                        None if line.starts_with("EHLO") => "250-localhost\r\n250 AUTH PLAIN",
                        None if line.starts_with("AUTH") => "235 hello",
                        None if line == "DATA" => {
                            data = Some(String::new());
                            "354 go on"
                        }
                        None if line == "QUIT" => break,
                        None => "250 ok",
                    };
                    write
                        .write_all(format!("{answer}\r\n").as_bytes())
                        .await
                        .unwrap();
                }
            }
        });
        (port, messages)
    }

    struct Setup {
        store: Store,
        secrets: MemorySecrets,
        account: MailAccount,
    }

    async fn setup(smtp_port: u16) -> Setup {
        let endpoint = |port| Endpoint {
            host: "localhost".into(),
            port,
            security: "plain".into(),
        };
        let account = MailAccount {
            id: Uuid::now_v7(),
            name: "Thomas".into(),
            email: "thomas@orbit.test".into(),
            username: "thomas@orbit.test".into(),
            imap: endpoint(1),
            smtp: endpoint(smtp_port),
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
        let store = Store::in_memory().await.unwrap();
        store.mail().add_account(&account).await.unwrap();
        let secrets = MemorySecrets::default();
        secrets.set(&account.id.to_string(), "secret").unwrap();
        Setup {
            store,
            secrets,
            account,
        }
    }

    const CRATES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../crates");

    fn ics(name: &str) -> String {
        std::fs::read_to_string(format!("{CRATES}/orbit-calendar/tests/fixtures/{name}.ics"))
            .unwrap()
    }

    impl Setup {
        /// A message received with this calendar file.
        async fn receive(&self, id: &str, calendar: &str) -> Uuid {
            let raw = std::fs::read(format!(
                "{CRATES}/orbit-mail/tests/fixtures/google-invite.eml"
            ))
            .unwrap();
            let mut parsed = parse_message(&raw).unwrap();
            parsed.calendar = Some(calendar.to_owned());
            let incoming = IncomingMail {
                folder: None,
                uid: None,
                message_id: Some(id.into()),
                thread_key: "calendar-1@google.com".into(),
                thread_title: "Budget review".into(),
                subject: parsed.subject.clone(),
                from: MailAddress {
                    name: None,
                    address: "camille@example.com".into(),
                },
                reply_to: Vec::new(),
                to: Vec::new(),
                cc: Vec::new(),
                references: Vec::new(),
                sent_at: OffsetDateTime::now_utc(),
                body: parsed.text.clone(),
                html: None,
                attachments: Vec::new(),
                truncated: false,
                seen: true,
                outgoing: false,
                draft: false,
                category: "signal".into(),
                flagged: false,
                labels: Vec::new(),
                unsubscribe: None,
                unsubscribe_one_click: false,
                invite: found_in(&parsed),
            };
            let stored = self.store.mail().ingest(self.account.id, &incoming).await;
            stored.unwrap().unwrap().message_id
        }

        async fn view(&self, message: Uuid) -> InviteView {
            let received = received(&self.store, message).await.unwrap().unwrap();
            view(&self.store, received).await.unwrap()
        }

        async fn answer(&self, message: Uuid, response: &str) -> Result<(), CommandError> {
            let google = GoogleState::default();
            answer(&self.store, &self.secrets, &google, message, response).await
        }
    }

    #[tokio::test]
    async fn without_a_calendar_the_answer_goes_to_the_organizer_by_mail() {
        let (port, sent) = smtp().await;
        let setup = setup(port).await;
        let message = setup.receive("i1@x", &ics("google-request")).await;
        let before = setup.view(message).await;
        assert!(before.can_answer);
        assert_eq!(before.kind, InviteKind::Request);
        assert_eq!(before.answer, None);
        assert_eq!(before.start.as_deref(), Some("2027-01-12T13:00:00Z"));
        assert!(sent.lock().unwrap().is_empty(), "showing it sends nothing");

        setup.answer(message, "accepted").await.unwrap();
        let mails = sent.lock().unwrap().clone();
        assert_eq!(mails.len(), 1);
        let reply = parse_message(mails[0].as_bytes()).unwrap();
        assert_eq!(reply.subject, "Accepted: Budget review, Q1");
        assert_eq!(reply.to[0].address, "camille@example.com");
        assert_eq!(reply.from.unwrap().address, "thomas@orbit.test");
        assert_eq!(reply.in_reply_to.as_deref(), Some("i1@x"));
        let invite = itip::read_invite(&reply.calendar.unwrap(), &[]).unwrap();
        assert_eq!(invite.method, "REPLY");
        assert_eq!(invite.uid, "4k2v9q7n1c8e5t0a3b6d@google.com");
        assert_eq!(invite.event.attendees.len(), 1);
        assert_eq!(invite.event.attendees[0].response, "accepted");

        assert_eq!(
            setup.view(message).await.answer.as_deref(),
            Some("accepted")
        );
        assert!(setup.answer(message, "perhaps").await.is_err());
        assert_eq!(sent.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn an_answer_that_could_not_be_sent_is_not_recorded() {
        let setup = setup(1).await;
        let message = setup.receive("i1@x", &ics("google-request")).await;
        assert!(setup.answer(message, "declined").await.is_err());
        assert_eq!(setup.view(message).await.answer, None);
    }

    #[tokio::test]
    async fn only_the_latest_version_can_be_answered() {
        let setup = setup(1).await;
        let first = setup.receive("i1@x", &ics("google-request")).await;
        let update = setup.receive("i2@x", &ics("google-update")).await;
        let old = setup.view(first).await;
        assert_eq!((old.state, old.can_answer), (InviteState::Replaced, false));
        let new = setup.view(update).await;
        assert_eq!((new.state, new.can_answer), (InviteState::Current, true));

        let cancel = setup.receive("i3@x", &ics("google-cancel")).await;
        for message in [update, cancel] {
            let view = setup.view(message).await;
            assert_eq!(
                (view.state, view.can_answer),
                (InviteState::Cancelled, false)
            );
        }
        assert!(setup.answer(update, "accepted").await.is_err());
    }

    #[tokio::test]
    async fn a_guests_answer_is_shown_but_not_answered() {
        let setup = setup(1).await;
        let message = setup.receive("r1@x", &ics("outlook-reply")).await;
        let view = setup.view(message).await;
        assert_eq!(view.kind, InviteKind::Reply);
        assert!(!view.can_answer);
        assert_eq!(view.attendees[0].name.as_deref(), Some("Ana Ito"));
        assert_eq!(view.attendees[0].response, "declined");
    }

    #[tokio::test]
    async fn the_calendar_gives_the_answer_and_the_clashes() {
        let setup = setup(1).await;
        let calendars = setup.store.calendar();
        let info = CalendarInfo {
            remote_id: "thomas@orbit.test".into(),
            name: "Thomas".into(),
            color: None,
            is_primary: true,
            writable: true,
        };
        calendars
            .replace_calendars(setup.account.id, &[info])
            .await
            .unwrap();
        let calendar = calendars.calendars(None).await.unwrap()[0].id;
        let at = datetime!(2027-01-12 13:30 UTC).unix_timestamp() * 1000;
        let event = |id: &str, uid: &str, response: &str, busy| EventRow {
            remote_id: id.into(),
            title: id.into(),
            description: None,
            location: None,
            start_at: at,
            end_at: at + 3_600_000,
            all_day: false,
            start_date: None,
            end_date: None,
            status: "confirmed".into(),
            link: None,
            mine: false,
            response: Some(response.into()),
            extras: EventExtras {
                uid: Some(uid.into()),
                busy,
                ..EventExtras::default()
            },
        };
        for row in [
            event(
                "invited",
                "4k2v9q7n1c8e5t0a3b6d@google.com",
                "tentative",
                true,
            ),
            event("Dentist", "other", "accepted", true),
            event("Said no", "no", "declined", true),
            event("Free", "free", "accepted", false),
        ] {
            calendars.put_event(calendar, &row).await.unwrap();
        }
        let message = setup.receive("i1@x", &ics("google-request")).await;
        let view = setup.view(message).await;
        assert_eq!(view.answer.as_deref(), Some("tentative"));
        assert_eq!(view.clashes, ["Dentist"]);
    }
}
