//! Calendar invitations in mail: what a message's calendar part says, and answering it, in
//! the account's calendar when the event is there, else with an iTIP reply by mail (ADR 0079).

use std::collections::HashMap;
use std::future::Future;
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use orbit_calendar::itip::{self, Invite};
use orbit_calendar::{When, RESPONSES};
use orbit_core::{OffsetDateTime, Uuid};
use orbit_mail::{build_invite_reply, Address, Credential, Outgoing, ParsedMessage};
use orbit_store::mail::{MailAccount, MailInvite, StoredInvite, StoredMail};
use orbit_store::Store;
use serde::Serialize;
use tauri::{AppHandle, State};
use tokio::sync::Mutex;

use super::attachments::{cache_folder, cached_attachment};
use super::credentials::{credential_for, GoogleState};
use super::secrets::Secrets;
use super::{describe, reply_headers, rfc3339, send_and_file, AddressView, MailSecrets};
use crate::calendar::{self, AttendeeView, Invitation, ToldBy};
use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::notifications::{self, Locale};
use crate::providers::own_addresses;

/// Clashing events named on the card.
const MAX_CLASHES: usize = 3;

/// How long an older message's calendar file that could not be downloaded is left alone.
const RETRY_AFTER: Duration = Duration::from_secs(60);

static FAILED_DOWNLOADS: LazyLock<Mutex<HashMap<Uuid, Instant>>> = LazyLock::new(Default::default);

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
    read(parsed.calendar.as_deref()?)
}

fn read(ics: &str) -> Option<MailInvite> {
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
        ics: ics.to_owned(),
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

/// The invitation in the `.ics` file of a message stored before Orbit read them: downloaded when
/// the message is opened, then kept like the others. Any failure leaves the file an attachment.
async fn recover<F>(store: &Store, cache: &Path, message: Uuid, credential: F)
where
    F: Future<Output = Result<Credential, CommandError>>,
{
    let attempt = async {
        let mail = store.mail().message(message).await?;
        let calendar = mail.attachments.iter().position(|file| {
            file.name.to_ascii_lowercase().ends_with(".ics")
                && file.size.is_none_or(|size| size <= itip::MAX_BYTES as u64)
        });
        let (Some(index), false) = (calendar, mail.draft) else {
            return Ok(());
        };
        // Held during the download: the card asks again at every change of data.
        let mut failed = FAILED_DOWNLOADS.lock().await;
        if store.mail().invite(message).await?.is_some()
            || failed
                .get(&message)
                .is_some_and(|at| at.elapsed() < RETRY_AFTER)
        {
            return Ok(());
        }
        let path = match cached_attachment(store, cache, message, index, credential).await {
            Ok(path) => path,
            Err(error) => {
                failed.insert(message, Instant::now());
                return Err(error);
            }
        };
        failed.remove(&message);
        let ics = tokio::fs::read(&path).await?;
        if let Some(invite) = read(&String::from_utf8_lossy(&ics)) {
            store
                .mail()
                .add_invite(mail.account_id, message, &invite)
                .await?;
        }
        Ok::<(), CommandError>(())
    };
    if let Err(error) = attempt.await {
        tracing::info!(?error, "calendar file of an older message not read");
    }
}

/// The invitation a message carries; `None` for other mail.
#[tauri::command]
#[specta::specta]
pub async fn mail_invite(
    app: AppHandle,
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    message: Uuid,
) -> Result<Option<InviteView>, CommandError> {
    if store.mail().invite(message).await?.is_none() {
        let credential = async {
            let mail = store.mail().message(message).await?;
            let account = store.mail().account(mail.account_id).await?;
            credential_for(&store, secrets.0.as_ref(), &google_state, &account)
                .await
                .map_err(CommandError::invalid)
        };
        recover(&store, &cache_folder(&app)?, message, credential).await;
    }
    match received(&store, message).await? {
        Some(received) => Ok(Some(view(&store, received).await?)),
        None => Ok(None),
    }
}

/// Answers an invitation ("accepted", "tentative" or "declined") and tells the organizer.
/// `false`: the answer went, but the event could not be written in the account's calendar.
#[tauri::command]
#[specta::specta]
pub async fn answer_mail_invite(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    google_state: State<'_, GoogleState>,
    message: Uuid,
    response: String,
) -> Result<bool, CommandError> {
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
) -> Result<bool, CommandError> {
    if !RESPONSES.contains(&response) {
        return Err(CommandError::invalid("Unknown answer."));
    }
    let received = received(store, message)
        .await?
        .filter(|received| received.can_answer)
        .ok_or_else(|| CommandError::invalid("This invitation can't be answered any more."))?;
    let Received {
        account,
        stored,
        invite,
        ..
    } = &received;
    let invitation = Invitation {
        uid: &invite.uid,
        occurrence: invite.occurrence.as_deref(),
        ics: &stored.ics,
        me: invite.invited_as.as_ref().unwrap_or(&account.email),
    };
    // The calendar tells the organizer itself: a mail goes only when it did not.
    let answered =
        calendar::answer_by_uid(store, secrets, google_state, account, &invitation, response)
            .await?;
    if answered != ToldBy::Calendar {
        send_reply(store, secrets, google_state, &received, response).await?;
    }
    let mut in_calendar = true;
    if answered == ToldBy::MailThenCopy {
        let kept =
            calendar::keep_copy(store, secrets, google_state, account, &invitation, response).await;
        if let Err(error) = kept {
            tracing::warn!(?error, "answered event not written in the calendar");
            in_calendar = false;
        }
    }
    // Sent for real from here: a local failure must not make the user answer again.
    if let Err(error) = store.mail().set_invite_answer(message, response).await {
        tracing::error!(%error, "invitation answer not recorded");
    }
    mark_seen(store).await;
    Ok(in_calendar)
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
    send_and_file(store, secrets, google_state, account, message, &raw).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use std::sync::{Arc, Mutex};

    use axum::body::Body;
    use axum::extract::{Query, Request, State as Shared};
    use axum::response::Response;
    use axum::Router;

    use orbit_mail::parse_message;
    use orbit_store::calendar::{CalendarInfo, EventExtras, EventRow};
    use orbit_store::mail::{Endpoint, IncomingMail, MailAddress, MailAttachment};
    use serde_json::{json, Value};
    use time::macros::datetime;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    use super::*;
    use crate::google::CALENDAR_SCOPE;
    use crate::mail::credentials::AUTH_GOOGLE;
    use crate::mail::secrets::MemorySecrets;
    use crate::mail::SendFailure;
    use crate::oauth::AccessToken;

    /// A mail server that takes every message and keeps it.
    async fn smtp() -> (u16, Arc<Mutex<Vec<String>>>) {
        smtp_answering("235 hello").await
    }

    async fn smtp_answering(login: &'static str) -> (u16, Arc<Mutex<Vec<String>>>) {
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
                        None if line.starts_with("EHLO") => {
                            "250-localhost\r\n250 AUTH PLAIN XOAUTH2"
                        }
                        None if line.starts_with("AUTH") => login,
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
        google: GoogleState,
        account: MailAccount,
    }

    async fn setup(smtp_port: u16) -> Setup {
        setup_with(smtp_port, None).await
    }

    /// `api`: where the Google calendar of the account is; `None` for an account without one.
    async fn setup_with(smtp_port: u16, api: Option<String>) -> Setup {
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
            auth: if api.is_some() {
                AUTH_GOOGLE
            } else {
                "password"
            }
            .into(),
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
        let mut google = GoogleState::default();
        if let Some(api) = api {
            google.calendar = orbit_calendar::Endpoints { api };
            let token = AccessToken {
                token: "good".into(),
                expires_at: OffsetDateTime::now_utc() + time::Duration::hours(1),
            };
            google.remember(account.id, token);
            let primary = CalendarInfo {
                remote_id: "primary".into(),
                name: "Thomas".into(),
                color: None,
                is_primary: true,
                writable: true,
            };
            // Scopes are stored by the sign-in, not with the account.
            let mail = store.mail();
            mail.set_account_auth(account.id, AUTH_GOOGLE, None, Some(CALENDAR_SCOPE))
                .await
                .unwrap();
            let calendars = store.calendar();
            calendars
                .replace_calendars(account.id, &[primary])
                .await
                .unwrap();
        }
        Setup {
            store,
            secrets,
            google,
            account,
        }
    }

    const CRATES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../crates");

    fn ics(name: &str) -> String {
        std::fs::read_to_string(format!("{CRATES}/orbit-calendar/tests/fixtures/{name}.ics"))
            .unwrap()
    }

    fn blank_mail() -> IncomingMail {
        IncomingMail {
            folder: None,
            uid: None,
            message_id: None,
            thread_key: String::new(),
            thread_title: String::new(),
            subject: String::new(),
            from: MailAddress {
                name: None,
                address: String::new(),
            },
            reply_to: Vec::new(),
            to: Vec::new(),
            cc: Vec::new(),
            references: Vec::new(),
            sent_at: OffsetDateTime::now_utc(),
            body: String::new(),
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
            invite: None,
        }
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
                message_id: Some(id.into()),
                thread_key: "calendar-1@google.com".into(),
                thread_title: "Budget review".into(),
                subject: parsed.subject.clone(),
                from: MailAddress {
                    name: None,
                    address: "camille@example.com".into(),
                },
                body: parsed.text.clone(),
                invite: found_in(&parsed),
                ..blank_mail()
            };
            let stored = self.store.mail().ingest(self.account.id, &incoming).await;
            stored.unwrap().unwrap().message_id
        }

        async fn view(&self, message: Uuid) -> InviteView {
            let received = received(&self.store, message).await.unwrap().unwrap();
            view(&self.store, received).await.unwrap()
        }

        async fn answer(&self, message: Uuid, response: &str) -> Result<bool, CommandError> {
            answer(&self.store, &self.secrets, &self.google, message, response).await
        }
    }

    #[tokio::test]
    async fn a_microsoft_mailbox_without_smtp_sends_through_graph_or_says_why_not() {
        use crate::mail::credentials::AUTH_MICROSOFT;
        use crate::microsoft::tests::{fake_microsoft, Fake};

        const OFF: &str = "535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant.";
        let (port, sent) = smtp_answering(OFF).await;
        let mut setup = setup(port).await;
        let (endpoints, fake) = fake_microsoft(Fake {
            valid: "secret".into(),
            ..Fake::default()
        })
        .await;
        setup.google.microsoft = endpoints;
        let client = json!({ "client_id": "mine" });
        let store = &setup.store;
        store
            .set_setting("microsoft_client", &client)
            .await
            .unwrap();
        let write = |bcc: &str| {
            let address = |address: &str| Address {
                name: None,
                address: address.into(),
            };
            orbit_mail::build_message(&Outgoing {
                from: address("thomas@orbit.test"),
                to: vec![address("Camille@example.com")],
                bcc: bcc.split_whitespace().map(address).collect(),
                subject: "Plan".into(),
                ..Outgoing::default()
            })
            .unwrap()
        };
        let send = |account: MailAccount, bcc: &'static str| {
            let (message, raw) = write(bcc);
            let setup = &setup;
            async move {
                send_and_file(
                    &setup.store,
                    &setup.secrets,
                    &setup.google,
                    &account,
                    message,
                    &raw,
                )
                .await
            }
        };
        // Any other account: the refusal is an error, and nothing reaches Microsoft.
        assert!(send(setup.account.clone(), "").await.is_err());
        assert!(fake.lock().unwrap().forms.is_empty());

        let account = MailAccount {
            auth: AUTH_MICROSOFT.into(),
            ..setup.account.clone()
        };
        assert_eq!(send(account.clone(), "").await.unwrap(), None);
        let posted = fake.lock().unwrap().sent.clone();
        assert_eq!(posted.len(), 1);
        use base64::Engine as _;
        let raw = base64::engine::general_purpose::STANDARD
            .decode(&posted[0])
            .unwrap();
        assert_eq!(parse_message(&raw).unwrap().subject, "Plan");

        let refused = send(account, "hidden@example.com").await;
        assert!(
            matches!(refused, Err(SendFailure::Final(CommandError::Invalid { message }))
            if message.contains("Authenticated SMTP"))
        );
        assert_eq!(fake.lock().unwrap().sent.len(), 1);
        assert!(sent.lock().unwrap().is_empty());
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

    const UID: &str = "4k2v9q7n1c8e5t0a3b6d@google.com";
    const SERIES: &str =
        "040000008200E00074C5B7101A82E00800000000B0C1D2E3F4A5DC01000000000000000010000000";

    /// A Google calendar: what it holds, and every change asked of it.
    #[derive(Default)]
    struct FakeGoogle {
        events: Vec<Value>,
        changes: Vec<(String, Value)>,
        /// "list", "get", "patch" or "import", and what it answers instead of working.
        refuse: Option<(&'static str, u16, &'static str)>,
    }

    async fn google_answers(
        Shared(state): Shared<Arc<Mutex<FakeGoogle>>>,
        request: Request,
    ) -> Response {
        let method = request.method().as_str().to_owned();
        let Query(query) = Query::<HashMap<String, String>>::try_from_uri(request.uri()).unwrap();
        let path = request.uri().path().to_owned();
        let last = path.rsplit('/').next().unwrap().to_owned();
        let body = axum::body::to_bytes(request.into_body(), 1 << 20)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&body).unwrap_or_default();
        let mut fake = state.lock().unwrap();
        let action = match (method.as_str(), last.as_str()) {
            ("GET", "events") => "list",
            ("GET", _) => "get",
            ("PATCH", _) => "patch",
            ("POST", "import") => "import",
            _ => panic!("unexpected {method} {path}"),
        };
        let answer = |status: u16, body: Value| {
            Response::builder()
                .status(status)
                .body(Body::from(body.to_string()))
                .unwrap()
        };
        if let Some((_, status, reason)) = fake.refuse.filter(|(refused, ..)| *refused == action) {
            return answer(
                status,
                json!({ "error": { "errors": [{ "reason": reason }] } }),
            );
        }
        if action == "list" {
            let items: Vec<&Value> = fake
                .events
                .iter()
                .filter(|event| event["iCalUID"] == query["iCalUID"].as_str())
                .collect();
            return answer(200, json!({ "items": items }));
        }
        // An occurrence nobody changed is made from its series.
        let held = fake.events.iter().position(|event| event["id"] == *last);
        let series = last.split('_').next().unwrap();
        let series = fake.events.iter().position(|event| event["id"] == series);
        let mut event = match held.or(series) {
            Some(at) => fake.events[at].clone(),
            None => json!({}),
        };
        if action == "import" {
            event = json!({});
        }
        if held.is_none() && action != "import" {
            event["id"] = last.clone().into();
            event.as_object_mut().unwrap().remove("recurrence");
        }
        if action != "get" {
            let what = format!(
                "{action} {last} {}",
                query.get("sendUpdates").map_or("-", String::as_str)
            );
            fake.changes.push((what, body.clone()));
            for (key, value) in body.as_object().unwrap() {
                event[key] = value.clone();
            }
            for guest in event["attendees"].as_array_mut().unwrap() {
                if guest["email"] == "thomas@orbit.test" {
                    guest["self"] = true.into();
                }
            }
            if action == "import" {
                event["id"] = "imported".into();
                fake.events.push(event.clone());
            } else if let Some(at) = held {
                fake.events[at] = event.clone();
            }
        }
        answer(200, event)
    }

    /// Orbit with a Google calendar holding `events`, and the mails it sends.
    async fn with_google(
        events: Vec<Value>,
    ) -> (Setup, Arc<Mutex<FakeGoogle>>, Arc<Mutex<Vec<String>>>) {
        let fake = Arc::new(Mutex::new(FakeGoogle {
            events,
            ..FakeGoogle::default()
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new()
            .fallback(google_answers)
            .with_state(fake.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let (port, sent) = smtp().await;
        (setup_with(port, Some(api)).await, fake, sent)
    }

    /// An invitation Google put in the calendar itself.
    fn invited(id: &str, uid: &str) -> Value {
        json!({
            "id": id, "iCalUID": uid, "status": "confirmed", "summary": "Invited",
            "start": { "dateTime": "2027-01-12T13:00:00Z" },
            "end": { "dateTime": "2027-01-12T14:00:00Z" },
            "organizer": { "email": "camille@example.com" },
            "attendees": [
                { "email": "camille@example.com", "organizer": true, "responseStatus": "accepted" },
                { "email": "thomas@orbit.test", "self": true, "responseStatus": "needsAction" },
            ],
        })
    }

    fn changes(fake: &Mutex<FakeGoogle>) -> Vec<String> {
        let fake = fake.lock().unwrap();
        fake.changes.iter().map(|(what, _)| what.clone()).collect()
    }

    /// The answers mailed, in order.
    fn mailed(sent: &Mutex<Vec<String>>) -> Vec<String> {
        let sent = sent.lock().unwrap();
        sent.iter()
            .map(|raw| {
                let ics = parse_message(raw.as_bytes()).unwrap().calendar.unwrap();
                let reply = itip::read_invite(&ics, &[]).unwrap();
                reply.event.attendees[0].response.clone()
            })
            .collect()
    }

    #[tokio::test]
    async fn google_tells_the_organizer_when_it_holds_the_event() {
        let (setup, fake, sent) = with_google(vec![invited("ev", UID)]).await;
        let message = setup.receive("i1@x", &ics("google-request")).await;
        assert!(setup.answer(message, "accepted").await.unwrap());
        assert_eq!(changes(&fake), ["patch ev all"]);
        assert!(mailed(&sent).is_empty());
        let patch = fake.lock().unwrap().changes[0].1.clone();
        assert_eq!(patch["attendees"][1]["responseStatus"], "accepted");
        let held = setup.store.calendar();
        let held = held.events_by_uid(setup.account.id, UID, true).await;
        assert_eq!(
            held.unwrap()[0].event.response.as_deref(),
            Some("accepted"),
            "shown without waiting for a sync"
        );
        assert_eq!(
            setup.view(message).await.answer.as_deref(),
            Some("accepted")
        );
    }

    #[tokio::test]
    async fn google_answers_a_series_or_one_occurrence_of_it() {
        let mut series = invited("w", SERIES);
        series["recurrence"] = json!(["RRULE:FREQ=WEEKLY"]);
        let (setup, fake, sent) = with_google(vec![series]).await;
        let whole = setup.receive("i1@x", &ics("outlook-request")).await;
        assert!(setup.answer(whole, "accepted").await.unwrap());
        let one = setup.receive("i2@x", &ics("exchange-occurrence")).await;
        assert!(setup.answer(one, "declined").await.unwrap());
        assert_eq!(
            changes(&fake),
            ["patch w all", "patch w_20270125T083000Z all"]
        );
        assert!(mailed(&sent).is_empty());
    }

    #[tokio::test]
    async fn an_event_google_does_not_hold_is_answered_by_mail_then_added_once() {
        let (setup, fake, sent) = with_google(Vec::new()).await;
        let message = setup.receive("i1@x", &ics("google-request")).await;
        assert!(setup.answer(message, "declined").await.unwrap());
        assert!(changes(&fake).is_empty(), "declining adds nothing");

        assert!(setup.answer(message, "accepted").await.unwrap());
        assert_eq!(changes(&fake), ["import import -"]);
        let import = fake.lock().unwrap().changes[0].1.clone();
        assert_eq!(import["iCalUID"], UID);
        assert_eq!(import["privateCopy"], true);
        assert_eq!(import["organizer"]["email"], "camille@example.com");
        let mine = import["attendees"].as_array().unwrap().last().unwrap();
        assert_eq!(mine["responseStatus"], "accepted");

        // An update, then another answer: by mail again, in the same event, nobody else told.
        let update = setup.receive("i2@x", &ics("google-update")).await;
        assert!(setup.answer(update, "tentative").await.unwrap());
        assert_eq!(changes(&fake), ["import import -", "patch imported none"]);
        let patch = fake.lock().unwrap().changes[1].1.clone();
        assert!(patch.get("iCalUID").is_none() && patch.get("privateCopy").is_none());
        assert_eq!(mailed(&sent), ["declined", "accepted", "tentative"]);
        // From the Calendar module no mail would go: refused there.
        let client = orbit_calendar::CalendarClient::new(&setup.google.calendar).unwrap();
        let untold = client
            .respond("good", "primary", "imported", "accepted")
            .await;
        assert!(matches!(
            untold,
            Err(orbit_calendar::CalendarError::PrivateCopy)
        ));
        assert_eq!(
            setup.view(update).await.answer.as_deref(),
            Some("tentative")
        );
    }

    #[tokio::test]
    async fn one_occurrence_added_by_orbit_is_found_again() {
        let (setup, fake, sent) = with_google(Vec::new()).await;
        let one = setup.receive("i1@x", &ics("exchange-occurrence")).await;
        assert!(setup.answer(one, "accepted").await.unwrap());
        assert!(setup.answer(one, "declined").await.unwrap());
        assert_eq!(changes(&fake), ["import import -", "patch imported none"]);
        assert_eq!(mailed(&sent), ["accepted", "declined"]);
    }

    #[tokio::test]
    async fn an_event_that_cannot_be_added_leaves_the_answer_sent() {
        let (setup, fake, sent) = with_google(Vec::new()).await;
        fake.lock().unwrap().refuse = Some(("import", 409, "duplicate"));
        let message = setup.receive("i1@x", &ics("google-request")).await;
        assert!(!setup.answer(message, "accepted").await.unwrap());
        assert_eq!(mailed(&sent), ["accepted"]);
        assert_eq!(
            setup.view(message).await.answer.as_deref(),
            Some("accepted")
        );
    }

    #[tokio::test]
    async fn no_mail_goes_when_google_cannot_be_asked() {
        let (port, sent) = smtp().await;
        let setup = setup_with(port, Some("http://127.0.0.1:1".into())).await;
        let message = setup.receive("i1@x", &ics("google-request")).await;
        let error = setup.answer(message, "accepted").await.unwrap_err();
        assert!(
            matches!(&error, CommandError::Invalid { message } if message.starts_with("Offline")),
            "{error:?}"
        );
        assert!(mailed(&sent).is_empty());
        assert_eq!(setup.view(message).await.answer, None);

        let (setup, fake, sent) = with_google(vec![invited("ev", UID)]).await;
        fake.lock().unwrap().refuse = Some(("patch", 503, "backendError"));
        let message = setup.receive("i1@x", &ics("google-request")).await;
        assert!(setup.answer(message, "accepted").await.is_err());
        assert!(mailed(&sent).is_empty(), "Google may have told them");
    }

    #[tokio::test]
    async fn one_mail_goes_when_google_cannot_hold_the_answer() {
        let mut uninvited = invited("ev", UID);
        uninvited["attendees"] = json!([]);
        for (event, refuse) in [
            // No calendar permission.
            (None, Some(("list", 403, "insufficientPermissions"))),
            // Gone between the search and the answer.
            (Some(invited("ev", UID)), Some(("get", 404, "notFound"))),
            // There, but the user is not a guest.
            (Some(uninvited), None),
        ] {
            let (setup, fake, sent) = with_google(event.into_iter().collect()).await;
            fake.lock().unwrap().refuse = refuse;
            let message = setup.receive("i1@x", &ics("google-request")).await;
            assert!(setup.answer(message, "accepted").await.unwrap());
            assert_eq!(mailed(&sent), ["accepted"], "{refuse:?}");
            assert!(changes(&fake).is_empty(), "{refuse:?}");
        }
    }

    /// A message stored without its invitation, as before Orbit read them, whose calendar file
    /// is in the attachment cache (`None`: only on the unreachable server).
    async fn older(setup: &Setup, cache: &Path, calendar: Option<&str>) -> Uuid {
        let incoming = IncomingMail {
            message_id: Some(format!("{}@x", Uuid::now_v7())),
            thread_key: "older".into(),
            thread_title: "Older".into(),
            subject: "Older".into(),
            from: MailAddress {
                name: None,
                address: "camille@example.com".into(),
            },
            attachments: vec![MailAttachment {
                name: "Invite.ICS".into(),
                size: Some(900),
            }],
            ..blank_mail()
        };
        let stored = setup.store.mail().ingest(setup.account.id, &incoming).await;
        let message = stored.unwrap().unwrap().message_id;
        if let Some(calendar) = calendar {
            let dir = cache
                .join(setup.account.id.to_string())
                .join(format!("{message}-0"));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("Invite.ICS"), calendar).unwrap();
        }
        message
    }

    #[tokio::test]
    async fn an_older_message_shows_its_invitation_once_opened() {
        let setup = setup(1).await;
        let cache = std::env::temp_dir().join(format!("orbit-invites-{}", Uuid::now_v7()));
        let no_password = || async { Err(CommandError::invalid("offline")) };
        let request = ics("google-request");
        let message = older(&setup, &cache, Some(&request)).await;
        recover(&setup.store, &cache, message, no_password()).await;
        assert!(setup.view(message).await.can_answer);

        // A file sent without METHOD is an event to read, never one to answer.
        let plain = request
            .replace("METHOD:REQUEST\r\n", "")
            .replace("METHOD:REQUEST\n", "");
        let message = older(&setup, &cache, Some(&plain)).await;
        recover(&setup.store, &cache, message, no_password()).await;
        let view = setup.view(message).await;
        assert_eq!((view.kind, view.can_answer), (InviteKind::Info, false));

        let offline = older(&setup, &cache, None).await;
        let unreadable = older(&setup, &cache, Some("not a calendar")).await;
        for message in [offline, unreadable] {
            recover(&setup.store, &cache, message, no_password()).await;
            assert!(received(&setup.store, message).await.unwrap().is_none());
        }
        // Not asked again at each refresh of the screen.
        let asked = std::cell::Cell::new(false);
        let password = async {
            asked.set(true);
            Err(CommandError::invalid("offline"))
        };
        recover(&setup.store, &cache, offline, password).await;
        assert!(!asked.get());
        std::fs::remove_dir_all(&cache).unwrap();
    }
}
