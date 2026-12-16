//! Mail and calendar providers besides Google: iCloud (IMAP + CalDAV with an app-specific
//! password), any IMAP server (settings found from the address) and any CalDAV server. CalDAV
//! calendars land in the same tables as Google's, so the Calendar module works unchanged.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use orbit_calendar::caldav::{DavClient, Resource, ICLOUD};
use orbit_calendar::ical::{self, Author, Target};
use orbit_calendar::{itip, CalendarError, Event, EventInput};
use orbit_core::{OffsetDateTime, Uuid};
use orbit_mail::autoconfig::{self, Servers};
use orbit_mail::{check_smtp, connect, Credential, Security};
use orbit_store::calendar::{CalendarInfo, StoredCalendar, StoredEvent};
use orbit_store::mail::{CalDavLink, Endpoint, MailAccount};
use orbit_store::Store;
use serde::Serialize;
use tauri::State;

use crate::calendar::{Invitation, ToldBy};
use crate::changes::mark_seen;
use crate::error::CommandError;
use crate::mail::credentials::{AUTH_MICROSOFT, AUTH_PASSWORD};
use crate::mail::secrets::Secrets;
use crate::mail::{describe, kick as kick_mail, MailAccountView, MailSecrets, MailSecurity};

pub const GOOGLE: &str = "google";
pub const ICLOUD_PROVIDER: &str = "icloud";
pub const IMAP: &str = "imap";
pub const CALDAV: &str = "caldav";

const DETECT_TIMEOUT: Duration = Duration::from_secs(5);

/// Whether each account's server emails invitation answers itself (RFC 6638), as last seen.
static SCHEDULING: LazyLock<Mutex<HashMap<Uuid, bool>>> = LazyLock::new(Default::default);

/// Keychain key of an account's CalDAV password (mail keeps the bare account id).
pub fn caldav_key(account: Uuid) -> String {
    format!("{account}:caldav")
}

/// The SMTP login: iCloud wants the full address there, the name part for IMAP.
pub fn smtp_username(account: &MailAccount) -> &str {
    if account.provider == ICLOUD_PROVIDER {
        &account.email
    } else {
        &account.username
    }
}

pub fn can_respond(account: Uuid) -> bool {
    SCHEDULING
        .lock()
        .ok()
        .and_then(|known| known.get(&account).copied())
        .unwrap_or(false)
}

fn security_of(security: Security) -> MailSecurity {
    match security {
        Security::Tls => MailSecurity::Tls,
        Security::StartTls => MailSecurity::Starttls,
        Security::Plain => MailSecurity::Plain,
    }
}

fn endpoint(server: &autoconfig::Server) -> Endpoint {
    Endpoint {
        host: server.host.clone(),
        port: server.port,
        security: security_of(server.security).as_str().into(),
    }
}

/// Incoming and outgoing servers found for an address.
#[derive(Debug, Serialize, specta::Type)]
pub struct MailServersView {
    pub imap_host: String,
    pub imap_port: u16,
    pub imap_security: MailSecurity,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_security: MailSecurity,
    /// The IMAP login when it is not the full address.
    pub username: Option<String>,
    /// Found in Thunderbird's public database rather than Orbit's own table.
    pub from_ispdb: bool,
}

impl MailServersView {
    fn new(servers: Servers, from_ispdb: bool) -> Self {
        MailServersView {
            imap_host: servers.imap.host,
            imap_port: servers.imap.port,
            imap_security: security_of(servers.imap.security),
            smtp_host: servers.smtp.host,
            smtp_port: servers.smtp.port,
            smtp_security: security_of(servers.smtp.security),
            username: servers.username,
            from_ispdb,
        }
    }
}

/// Mozilla's ISPDB entry for the address's domain: one HTTPS GET, short timeout, no redirects.
async fn ispdb(email: &str) -> Option<Servers> {
    let url = autoconfig::ispdb_url(email)?;
    let http = reqwest::Client::builder()
        .timeout(DETECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()?;
    let response = http.get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    autoconfig::parse_ispdb(&response.text().await.ok()?, email)
}

/// Server settings for an address: known providers first, then Mozilla's database.
#[tauri::command]
#[specta::specta]
pub async fn detect_mail_servers(email: String) -> Result<Option<MailServersView>, CommandError> {
    if let Some(servers) = autoconfig::known(&email) {
        return Ok(Some(MailServersView::new(servers, false)));
    }
    Ok(ispdb(&email)
        .await
        .map(|servers| MailServersView::new(servers, true)))
}

fn describe_calendar(error: &CalendarError) -> String {
    match error {
        CalendarError::Unauthorized => "The calendar server refused the password.".into(),
        CalendarError::Network(_) => "Calendar server unreachable.".into(),
        CalendarError::Insecure => {
            "An https address is required (or a server on this computer).".into()
        }
        CalendarError::Forbidden => "This calendar is read-only.".into(),
        CalendarError::NotFound => "No CalDAV calendars at this address.".into(),
        other => {
            tracing::warn!(error = %other, "CalDAV failed");
            "Calendar server error.".into()
        }
    }
}

fn store_text(error: orbit_store::StoreError) -> String {
    tracing::error!(%error, "calendar store failed");
    "Local error during sync.".into()
}

/// IMAP then SMTP with these settings; `Ok` with the IMAP login that worked.
async fn check_mail(
    servers: &Servers,
    logins: &[&str],
    smtp_login: &str,
    password: &str,
) -> Result<String, String> {
    let credential = Credential::Password(password.to_owned());
    let mut refused = None;
    for login in logins {
        let config = crate::mail::sync::server_config(&endpoint(&servers.imap), login, &credential);
        match connect(&config).await {
            Ok(mut session) => {
                if let Err(error) = session.logout().await {
                    tracing::debug!(%error, "IMAP logout failed");
                }
                let smtp = crate::mail::sync::server_config(
                    &endpoint(&servers.smtp),
                    smtp_login,
                    &credential,
                );
                check_smtp(&smtp).await.map_err(|error| describe(&error))?;
                return Ok((*login).to_owned());
            }
            Err(error) => refused = Some(describe(&error)),
        }
    }
    Err(refused.unwrap_or_else(|| "IMAP server error.".into()))
}

fn mail_account(email: &str, username: &str, servers: &Servers, provider: &str) -> MailAccount {
    MailAccount {
        id: Uuid::now_v7(),
        name: email.to_owned(),
        email: email.to_owned(),
        username: username.to_owned(),
        imap: endpoint(&servers.imap),
        smtp: endpoint(&servers.smtp),
        created_at: OffsetDateTime::now_utc(),
        last_sync_at: None,
        last_error: None,
        auth: AUTH_PASSWORD.into(),
        avatar: None,
        scopes: String::new(),
        provider: provider.into(),
        has_mail: true,
        caldav: None,
    }
}

/// The account with this address, refused when it signs in with Google or Microsoft: its
/// keychain entry is their token, and its calendars come from them.
pub(crate) async fn existing_with_password(
    store: &Store,
    email: &str,
) -> Result<Option<MailAccount>, CommandError> {
    let existing = store.mail().account_by_email(email).await?;
    match existing.as_ref().map(|account| account.auth.as_str()) {
        None | Some(AUTH_PASSWORD) => Ok(existing),
        Some(AUTH_MICROSOFT) => Err(CommandError::invalid(
            "This address is already connected with Outlook.",
        )),
        Some(_) => Err(CommandError::invalid(
            "This address is already connected with Google.",
        )),
    }
}

/// The account with this address that a Google or Microsoft sign-in may take over, refused when
/// its mail is on another server than `imap_host`: that server would be sent their token.
pub(crate) async fn existing_for_sign_in(
    store: &Store,
    email: &str,
    imap_host: &str,
) -> Result<Option<MailAccount>, CommandError> {
    let existing = store.mail().account_by_email(email).await?;
    if existing
        .as_ref()
        .is_some_and(|account| account.has_mail && account.imap.host != imap_host)
    {
        return Err(CommandError::invalid(
            "This address is already connected: remove it first.",
        ));
    }
    Ok(existing)
}

/// Creates the account, or adds what was found to the one with this address (new servers,
/// same id and conversations). Secrets first: an account never exists without its password.
pub(crate) async fn save(
    store: &Store,
    secrets: &dyn Secrets,
    mut account: MailAccount,
    password: &str,
) -> Result<MailAccountView, CommandError> {
    let existing = existing_with_password(store, &account.email).await?;
    if let Some(existing) = &existing {
        account.id = existing.id;
    }
    if account.has_mail {
        secrets
            .set(&account.id.to_string(), password)
            .map_err(CommandError::internal)?;
    }
    if account.caldav.is_some() {
        secrets
            .set(&caldav_key(account.id), password)
            .map_err(CommandError::internal)?;
    }
    match existing {
        Some(_) => {
            if account.has_mail {
                store.mail().set_mail(&account).await?;
            }
            if let Some(link) = &account.caldav {
                store.mail().set_caldav(account.id, Some(link)).await?;
            }
        }
        None => {
            if let Err(error) = store.mail().add_account(&account).await {
                for key in [account.id.to_string(), caldav_key(account.id)] {
                    if let Err(cleanup) = secrets.delete(&key) {
                        tracing::warn!(%cleanup, "cannot remove the password of a failed account");
                    }
                }
                return Err(error.into());
            }
        }
    }
    kick_mail();
    crate::calendar::kick();
    mark_seen(store).await;
    Ok(store.mail().account(account.id).await?.into())
}

/// iCloud: one app-specific password gives mail (for @icloud.com, @me.com, @mac.com
/// addresses) and calendars. Each is checked before anything is saved; either is enough.
#[tauri::command]
#[specta::specta]
pub async fn connect_icloud(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    email: String,
    password: String,
) -> Result<MailAccountView, CommandError> {
    let email = email.trim().to_lowercase();
    let password = password.trim().to_owned();
    if autoconfig::domain(&email).is_none() || password.is_empty() {
        return Err(CommandError::invalid(
            "Your Apple ID address and an app-specific password are required.",
        ));
    }
    let servers = autoconfig::icloud();
    let mail = if autoconfig::is_icloud(&email) {
        let name = email.split('@').next().unwrap_or_default().to_owned();
        Some(check_mail(&servers, &[&name, &email], &email, &password).await)
    } else {
        None
    };
    let calendar = match DavClient::new(ICLOUD, &email, &password) {
        Ok(client) => client.discover(ICLOUD).await,
        Err(error) => Err(error),
    };
    let (mail_login, mail_error) = match mail {
        Some(Ok(login)) => (Some(login), None),
        Some(Err(error)) => (None, Some(error)),
        None => (None, None),
    };
    if mail_login.is_none() && calendar.is_err() {
        return Err(CommandError::invalid(match (&mail_error, &calendar) {
            (_, Err(CalendarError::Unauthorized)) => {
                "Apple refused this password: create an app-specific password and paste it here."
                    .to_owned()
            }
            (Some(error), _) => error.clone(),
            (None, Err(error)) => describe_calendar(error),
            (None, Ok(_)) => "Calendar server error.".to_owned(),
        }));
    }
    let mut account = mail_account(
        &email,
        mail_login.as_deref().unwrap_or(&email),
        &servers,
        ICLOUD_PROVIDER,
    );
    account.has_mail = mail_login.is_some();
    account.caldav = calendar.ok().map(|found| CalDavLink {
        url: found.home,
        username: email.clone(),
        addresses: found.addresses,
    });
    save(&store, secrets.0.as_ref(), account, &password).await
}

/// A calendar-only account, keyed by the typed address (or a login that is one); a bare login
/// is keyed with its server, so two servers with the same login stay two accounts.
fn caldav_account(email: &str, username: &str, host: &str) -> MailAccount {
    let address = [email.trim(), username]
        .into_iter()
        .find(|candidate| candidate.contains('@'))
        .map(str::to_lowercase);
    let key = address
        .clone()
        .unwrap_or_else(|| format!("{}@{host}", username.to_lowercase()));
    let mut account = mail_account(&key, username, &autoconfig::icloud(), CALDAV);
    if address.is_none() {
        account.name = format!("{username} ({host})");
    }
    account.has_mail = false;
    account
}

/// Any CalDAV server (Fastmail, Nextcloud, Infomaniak…): its address, a login and a password.
/// Joins the account with the same address if there is one.
#[tauri::command]
#[specta::specta]
pub async fn connect_caldav(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    server: String,
    email: String,
    username: String,
    password: String,
) -> Result<MailAccountView, CommandError> {
    let username = username.trim().to_owned();
    if server.trim().is_empty() || username.is_empty() || password.is_empty() {
        return Err(CommandError::invalid(
            "Server address, username and password are required.",
        ));
    }
    let client = DavClient::new(&server, &username, &password)
        .map_err(|error| CommandError::invalid(describe_calendar(&error)))?;
    let found = client
        .discover(&server)
        .await
        .map_err(|error| CommandError::invalid(describe_calendar(&error)))?;
    let host = orbit_calendar::caldav::checked_url(&server)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_default();
    let mut account = caldav_account(&email, &username, &host);
    account.caldav = Some(CalDavLink {
        url: found.home,
        username,
        addresses: found.addresses,
    });
    save(&store, secrets.0.as_ref(), account, &password).await
}

fn client_for(
    account: &MailAccount,
    secrets: &dyn Secrets,
) -> Result<(DavClient, CalDavLink), String> {
    let link = account
        .caldav
        .clone()
        .ok_or("No calendar for this account.")?;
    let password = secrets
        .get(&caldav_key(account.id))
        .map_err(|error| {
            tracing::warn!(%error, "cannot read the keychain");
            "Keychain unavailable.".to_owned()
        })?
        .ok_or("Credentials not found: reconnect the account.")?;
    let client = DavClient::new(&link.url, &link.username, &password)
        .map_err(|error| describe_calendar(&error))?;
    Ok((client, link))
}

/// The user's own addresses, to tell their invitations and events apart: what the server
/// listed at connection (calendar-user-address-set) first, then the account address and login.
fn me(account: &MailAccount, link: &CalDavLink) -> Vec<String> {
    let mut me: Vec<String> = Vec::new();
    for address in link
        .addresses
        .iter()
        .chain([&account.email, &link.username])
        .map(|address| address.to_lowercase())
    {
        if address.contains('@') && !me.contains(&address) {
            me.push(address);
        }
    }
    me
}

/// One CalDAV account: its calendars, then the shown ones' events in the window, re-read only
/// when the calendar's change tag (or the day) moved.
pub async fn sync_account(
    store: &Store,
    secrets: &dyn Secrets,
    account: &MailAccount,
    from: OffsetDateTime,
    to: OffsetDateTime,
) -> Result<Vec<crate::notifications::Notice>, String> {
    let (client, link) = client_for(account, secrets)?;
    let mut changes = Vec::new();
    let calendars = client
        .calendars(&link.url)
        .await
        .map_err(|error| describe_calendar(&error))?;
    let schedules = client.schedules(&link.url).await.unwrap_or(false);
    if let Ok(mut known) = SCHEDULING.lock() {
        known.insert(account.id, schedules);
    }
    let infos: Vec<CalendarInfo> = calendars
        .iter()
        .enumerate()
        .map(|(index, calendar)| CalendarInfo {
            remote_id: calendar.url.clone(),
            name: calendar.name.clone(),
            color: calendar.color.clone(),
            is_primary: index == 0,
            writable: calendar.writable,
        })
        .collect();
    store
        .calendar()
        .replace_calendars(account.id, &infos)
        .await
        .map_err(store_text)?;
    let tags: HashMap<&str, Option<&String>> = calendars
        .iter()
        .map(|calendar| (calendar.url.as_str(), calendar.ctag.as_ref()))
        .collect();
    let me = me(account, &link);
    for calendar in store
        .calendar()
        .calendars(Some(account.id))
        .await
        .map_err(store_text)?
        .into_iter()
        .filter(|calendar| calendar.selected)
    {
        let tag = tags
            .get(calendar.remote_id.as_str())
            .copied()
            .flatten()
            .map(|ctag| format!("{ctag}@{}", from.date()));
        if tag.is_some()
            && store
                .calendar()
                .sync_tag(calendar.id)
                .await
                .map_err(store_text)?
                == tag
        {
            continue;
        }
        let resources = client
            .events(&calendar.remote_id, from, to)
            .await
            .map_err(|error| describe_calendar(&error))?;
        let mut rows = Vec::new();
        for resource in resources {
            match ical::events_in(&resource.ics, &resource.href, &me, from, to) {
                Ok(events) => rows.extend(events.into_iter().map(crate::calendar::row)),
                // One unreadable event must not hide the rest of the calendar.
                Err(error) => {
                    tracing::warn!(%error, href = %resource.href, "unreadable event skipped")
                }
            }
        }
        changes.extend(
            crate::event_notices::replace_window(
                store,
                calendar.id,
                millis(from),
                millis(to),
                &rows,
            )
            .await
            .map_err(store_text)?,
        );
        store
            .calendar()
            .set_sync_tag(calendar.id, tag.as_deref())
            .await
            .map_err(store_text)?;
    }
    Ok(changes)
}

fn millis(at: OffsetDateTime) -> i64 {
    (at.unix_timestamp_nanos() / 1_000_000) as i64
}

/// A writable CalDAV calendar, ready to write to.
pub struct DavCalendar {
    calendar: StoredCalendar,
    account: MailAccount,
    client: DavClient,
    me: Vec<String>,
}

/// `None` when the calendar is not a CalDAV one (Google).
pub async fn dav_calendar(
    store: &Store,
    secrets: &dyn Secrets,
    calendar: Uuid,
) -> Result<Option<DavCalendar>, CommandError> {
    let found = store
        .calendar()
        .calendars(None)
        .await?
        .into_iter()
        .find(|known| known.id == calendar)
        .ok_or(CommandError::NotFound)?;
    let account = store.mail().account(found.account_id).await?;
    if account.caldav.is_none() {
        return Ok(None);
    }
    if !found.writable {
        return Err(CommandError::invalid("This calendar is read-only."));
    }
    let (client, link) = client_for(&account, secrets).map_err(CommandError::invalid)?;
    let me = me(&account, &link);
    Ok(Some(DavCalendar {
        calendar: found,
        account,
        client,
        me,
    }))
}

/// The user's addresses in this account, lowercase.
pub fn own_addresses(account: &MailAccount) -> Vec<String> {
    match &account.caldav {
        Some(link) => me(account, link),
        // A work Microsoft account can sign in with a name that is another of its addresses.
        None if account.auth == AUTH_MICROSOFT
            && !account.username.eq_ignore_ascii_case(&account.email) =>
        {
            vec![
                account.email.to_lowercase(),
                account.username.to_lowercase(),
            ]
        }
        None => vec![account.email.to_lowercase()],
    }
}

/// The event with this UID in the account's writable CalDAV calendars, and the calendar holding
/// it; without one, the calendar a new event goes to.
async fn locate_uid(
    store: &Store,
    account: &MailAccount,
    client: &DavClient,
    uid: &str,
) -> Result<Option<(StoredCalendar, Option<Resource>)>, CommandError> {
    let mut first = None;
    for calendar in store.calendar().calendars(Some(account.id)).await? {
        if !calendar.writable {
            continue;
        }
        let found = client
            .find_by_uid(&calendar.remote_id, uid)
            .await
            .map_err(write_error)?;
        if found.is_some() {
            return Ok(Some((calendar, found)));
        }
        first.get_or_insert(calendar);
    }
    Ok(first.map(|calendar| (calendar, None)))
}

/// Answers an invitation in the account's CalDAV calendars, when the server tells the organizer
/// itself: where the event is, else by adding it with the answer. Otherwise nothing is written.
pub(crate) async fn answer_by_uid(
    store: &Store,
    secrets: &dyn Secrets,
    account: &MailAccount,
    invitation: &Invitation<'_>,
    response: &str,
) -> Result<ToldBy, CommandError> {
    let (client, link) = client_for(account, secrets).map_err(CommandError::invalid)?;
    if !client.schedules(&link.url).await.map_err(write_error)? {
        return Ok(ToldBy::MailThenCopy);
    }
    let Some((calendar, found)) = locate_uid(store, account, &client, invitation.uid).await? else {
        return Ok(ToldBy::Mail);
    };
    let dav = DavCalendar {
        calendar,
        account: account.clone(),
        client,
        me: me(account, &link),
    };
    let Some(resource) = found else {
        if response == "declined" {
            return Ok(ToldBy::Mail);
        }
        return dav.add(store, invitation, response).await;
    };
    if ical::is_silent(&resource.ics) {
        return Ok(ToldBy::MailThenCopy);
    }
    let target = invitation
        .occurrence
        .map_or(Target::Whole, Target::Occurrence);
    let told = dav.answer(store, &resource.href, target, response).await?;
    Ok(if told { ToldBy::Calendar } else { ToldBy::Mail })
}

/// After an answer by mail: adds the event with that answer, or updates the copy Orbit added
/// before, marked so that the server never answers too. An event put there by something else is
/// left alone.
pub(crate) async fn keep_copy(
    store: &Store,
    secrets: &dyn Secrets,
    account: &MailAccount,
    invitation: &Invitation<'_>,
    response: &str,
) -> Result<(), CommandError> {
    let (client, link) = client_for(account, secrets).map_err(CommandError::invalid)?;
    let Some((calendar, found)) = locate_uid(store, account, &client, invitation.uid).await? else {
        return Ok(());
    };
    match &found {
        Some(resource) if !ical::is_silent(&resource.ics) => return Ok(()),
        None if response == "declined" => return Ok(()),
        // Some servers may not know SCHEDULE-AGENT: one that answers by itself gets no new event
        // once the mail is gone.
        None if client.schedules(&link.url).await.map_err(write_error)? => {
            return Err(CommandError::invalid("The calendar refused this event."))
        }
        _ => {}
    }
    let dav = DavCalendar {
        calendar,
        account: account.clone(),
        client,
        me: me(account, &link),
    };
    let ics = itip::caldav_copy(
        invitation.ics,
        found.as_ref().map(|resource| resource.ics.as_str()),
        invitation.me,
        response,
        true,
        OffsetDateTime::now_utc(),
    )
    .map_err(CommandError::internal)?;
    let (href, etag) = match found {
        Some(resource) => (resource.href, resource.etag),
        None => (dav.new_href(&Uuid::now_v7().to_string()), None),
    };
    dav.client
        .put(&href, &ics, etag.as_deref())
        .await
        .map_err(write_error)?;
    dav.show_answer(store, &href, &ics).await;
    Ok(())
}

fn write_error(error: CalendarError) -> CommandError {
    match error {
        CalendarError::Conflict => CommandError::Conflict,
        CalendarError::Network(_) => CommandError::invalid("Offline: the event wasn't saved."),
        CalendarError::NotFound => {
            CommandError::invalid("This event no longer exists on the server.")
        }
        CalendarError::NotInvited => CommandError::invalid("You aren't invited to this event."),
        CalendarError::PrivateCopy => CommandError::invalid(
            "This calendar server can't send your answer: reply from the invitation email.",
        ),
        CalendarError::Unauthorized | CalendarError::Forbidden | CalendarError::Insecure => {
            CommandError::invalid(describe_calendar(&error))
        }
        other => CommandError::internal(other),
    }
}

/// The window the sync keeps, to store what was just written without waiting for it.
fn window() -> (OffsetDateTime, OffsetDateTime) {
    let now = OffsetDateTime::now_utc();
    (
        now - crate::calendar::WINDOW_BACK,
        now + crate::calendar::WINDOW_AHEAD,
    )
}

impl DavCalendar {
    fn author(&self, notify: bool) -> Author<'_> {
        Author {
            email: self.me.first().unwrap_or(&self.account.email),
            notify,
        }
    }

    /// Stores the resource's events now (replacing what was there), and has the next sync
    /// read the calendar again.
    async fn keep(&self, store: &Store, href: &str, ics: Option<&str>) -> Result<(), CommandError> {
        store
            .calendar()
            .remove_series(self.calendar.id, href)
            .await?;
        store
            .calendar()
            .remove_event(self.calendar.id, href)
            .await?;
        if let Some(ics) = ics {
            let (from, to) = window();
            let events: Vec<Event> =
                ical::events_in(ics, href, &self.me, from, to).map_err(CommandError::internal)?;
            for event in events {
                store
                    .calendar()
                    .put_event(self.calendar.id, &crate::calendar::row(event))
                    .await?;
            }
        }
        store
            .calendar()
            .set_sync_tag(self.calendar.id, None)
            .await?;
        crate::calendar::kick();
        mark_seen(store).await;
        Ok(())
    }

    fn new_href(&self, name: &str) -> String {
        format!(
            "{}/{name}.ics",
            self.calendar.remote_id.trim_end_matches('/')
        )
    }

    /// Adds an invitation with the user's answer, on a server that sends it to the organizer.
    /// One request: some servers would already answer an event added without an answer.
    async fn add(
        &self,
        store: &Store,
        invitation: &Invitation<'_>,
        response: &str,
    ) -> Result<ToldBy, CommandError> {
        let ics = itip::caldav_copy(
            invitation.ics,
            None,
            invitation.me,
            response,
            false,
            OffsetDateTime::now_utc(),
        )
        .map_err(CommandError::internal)?;
        let href = self.new_href(&Uuid::now_v7().to_string());
        match self.client.put(&href, &ics, None).await {
            Ok(_) => {}
            // Nothing was written, so nobody was told: the mail can go.
            Err(error) if error.refused() => {
                tracing::warn!(%error, "the calendar refused an invitation");
                return Ok(ToldBy::MailThenCopy);
            }
            // Lost on the way: the server may have answered, so no mail.
            Err(error) => return Err(write_error(error)),
        }
        self.show_answer(store, &href, &ics).await;
        Ok(ToldBy::Calendar)
    }

    /// Stores an event just answered. The organizer is told by then: a local failure must not
    /// make the user answer again.
    async fn show_answer(&self, store: &Store, href: &str, ics: &str) {
        if let Err(error) = self.keep(store, href, Some(ics)).await {
            tracing::warn!(
                ?error,
                "answer not shown in the calendar until the next sync"
            );
        }
    }

    pub async fn create(
        &self,
        store: &Store,
        input: &EventInput,
        notify: bool,
    ) -> Result<(), CommandError> {
        let uid = Uuid::now_v7().to_string();
        let href = self.new_href(&uid);
        let ics = ical::new_resource(&uid, input, &self.author(notify), OffsetDateTime::now_utc())
            .map_err(CommandError::internal)?;
        self.client
            .put(&href, &ics, None)
            .await
            .map_err(write_error)?;
        self.keep(store, &href, Some(&ics)).await
    }

    /// The resource of a stored event and the target inside it.
    fn locate<'s>(stored: &'s StoredEvent, series: bool) -> (&'s str, Target<'s>) {
        let (href, occurrence) = ical::split_id(&stored.event.remote_id);
        match occurrence {
            Some(occurrence) if !series => (href, Target::Occurrence(occurrence)),
            _ => (href, Target::Whole),
        }
    }

    pub async fn update(
        &self,
        store: &Store,
        stored: &StoredEvent,
        input: &EventInput,
        series: bool,
        notify: bool,
    ) -> Result<(), CommandError> {
        let (href, target) = Self::locate(stored, series);
        let current = self.client.get(href).await.map_err(write_error)?;
        let ics = ical::edit_resource(
            &current.ics,
            target,
            input,
            &self.author(notify),
            OffsetDateTime::now_utc(),
        )
        .map_err(CommandError::internal)?;
        self.client
            .put(href, &ics, current.etag.as_deref())
            .await
            .map_err(write_error)?;
        self.keep(store, href, Some(&ics)).await
    }

    pub async fn delete(
        &self,
        store: &Store,
        stored: &StoredEvent,
        series: bool,
    ) -> Result<(), CommandError> {
        let (href, target) = Self::locate(stored, series);
        match target {
            Target::Whole => match self.client.delete(href, None).await {
                Ok(()) | Err(CalendarError::NotFound) => self.keep(store, href, None).await,
                Err(error) => Err(write_error(error)),
            },
            Target::Occurrence(occurrence) => {
                let current = self.client.get(href).await.map_err(write_error)?;
                let ics = ical::remove_occurrence(&current.ics, occurrence)
                    .map_err(CommandError::internal)?;
                self.client
                    .put(href, &ics, current.etag.as_deref())
                    .await
                    .map_err(write_error)?;
                self.keep(store, href, Some(&ics)).await
            }
        }
    }

    /// Writes the user's answer in a resource; `false`, with nothing written, when they are
    /// not a guest there.
    async fn answer(
        &self,
        store: &Store,
        href: &str,
        target: Target<'_>,
        response: &str,
    ) -> Result<bool, CommandError> {
        let current = self.client.get(href).await.map_err(write_error)?;
        if ical::is_silent(&current.ics) {
            return Err(write_error(CalendarError::PrivateCopy));
        }
        let Some(ics) = ical::set_response(
            &current.ics,
            target,
            &self.me,
            response,
            OffsetDateTime::now_utc(),
        )
        .map_err(CommandError::internal)?
        else {
            return Ok(false);
        };
        self.client
            .put(href, &ics, current.etag.as_deref())
            .await
            .map_err(write_error)?;
        self.show_answer(store, href, &ics).await;
        Ok(true)
    }

    /// Answers an invitation, when the server tells the organizer itself.
    pub async fn respond(
        &self,
        store: &Store,
        stored: &StoredEvent,
        response: &str,
        series: bool,
    ) -> Result<(), CommandError> {
        if !can_respond(self.account.id) {
            return Err(write_error(CalendarError::PrivateCopy));
        }
        let (href, target) = Self::locate(stored, series);
        if self.answer(store, href, target, response).await? {
            Ok(())
        } else {
            Err(write_error(CalendarError::NotInvited))
        }
    }

    /// The whole series of an occurrence, with its rule.
    pub async fn series(&self, stored: &StoredEvent) -> Result<Event, CommandError> {
        let (href, _) = ical::split_id(&stored.event.remote_id);
        let current = self.client.get(href).await.map_err(write_error)?;
        ical::series(&current.ics, href, &self.me).map_err(CommandError::internal)
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use std::sync::Arc;

    use axum::body::Body;
    use axum::extract::{Request, State as Shared};
    use axum::http::StatusCode;
    use axum::response::Response;
    use axum::Router;
    use time::macros::datetime;

    use super::*;
    use crate::mail::secrets::MemorySecrets;

    #[derive(Default)]
    struct Fake {
        ctag: String,
        reports: usize,
        puts: Vec<String>,
        bodies: Vec<String>,
        /// The server emails answers itself (RFC 6638).
        schedules: bool,
        /// What writing answers instead of working.
        refuse: Option<StatusCode>,
    }

    const EVENT: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:e1\r\n\
DTSTART:20261210T090000Z\r\nDTEND:20261210T100000Z\r\nSUMMARY:Review\r\n\
ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:me@x.com\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    async fn handle(Shared(state): Shared<Arc<Mutex<Fake>>>, request: Request) -> Response {
        let method = request.method().as_str().to_owned();
        let path = request.uri().path().to_owned();
        let body = axum::body::to_bytes(request.into_body(), 1 << 20)
            .await
            .unwrap();
        let mut fake = state.lock().unwrap();
        let xml = |body: String| {
            Response::builder()
                .status(StatusCode::MULTI_STATUS)
                .header("DAV", "1, calendar-access")
                .body(Body::from(format!(
                    r#"<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">{body}</d:multistatus>"#
                )))
                .unwrap()
        };
        match (method.as_str(), path.as_str()) {
            ("PROPFIND", "/home/") => xml(format!(
                "<d:response><d:href>/home/work/</d:href><d:propstat><d:prop>\
                 <d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Work</d:displayname>\
                 <cs:getctag>{}</cs:getctag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>",
                fake.ctag
            )),
            ("REPORT", "/home/work/") => {
                fake.reports += 1;
                let written = fake.puts.iter().cloned().zip(fake.bodies.iter().cloned());
                let resources: HashMap<String, String> =
                    std::iter::once(("/home/work/e1.ics".to_owned(), EVENT.to_owned()))
                        .chain(written)
                        .collect();
                xml(resources
                    .iter()
                    .map(|(href, ics)| format!(
                        "<d:response><d:href>{href}</d:href><d:propstat><d:prop><d:getetag>\"1\"</d:getetag>\
                         <c:calendar-data>{ics}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"
                    ))
                    .collect())
            }
            ("PUT", _) if fake.refuse.is_some() => Response::builder()
                .status(fake.refuse.unwrap())
                .body(Body::empty())
                .unwrap(),
            ("PUT", _) => {
                fake.puts.push(path);
                fake.bodies.push(String::from_utf8(body.to_vec()).unwrap());
                Response::builder().status(StatusCode::CREATED).body(Body::empty()).unwrap()
            }
            ("GET", _) => {
                let written = fake.puts.iter().rposition(|put| *put == path);
                let ics = written.map_or(EVENT.to_owned(), |at| fake.bodies[at].clone());
                Response::builder().body(Body::from(ics)).unwrap()
            }
            ("OPTIONS", _) if fake.schedules => Response::builder()
                .header("DAV", "1, calendar-access, calendar-auto-schedule")
                .body(Body::empty())
                .unwrap(),
            _ => Response::builder().status(StatusCode::OK).body(Body::empty()).unwrap(),
        }
    }

    struct Dav {
        fake: Arc<Mutex<Fake>>,
        store: Store,
        secrets: MemorySecrets,
        account: MailAccount,
    }

    /// The account me@x.com on a fake server holding `EVENT`, synced once.
    async fn dav_setup() -> Dav {
        let fake = Arc::new(Mutex::new(Fake {
            ctag: "c1".into(),
            ..Fake::default()
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let app = Router::new().fallback(handle).with_state(fake.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let store = Store::in_memory().await.unwrap();
        let secrets = MemorySecrets::default();
        let mut account = mail_account("me@x.com", "me@x.com", &autoconfig::icloud(), CALDAV);
        account.caldav = Some(CalDavLink {
            url: format!("{base}/home/"),
            username: "me@x.com".into(),
            addresses: Vec::new(),
        });
        store.mail().add_account(&account).await.unwrap();
        secrets.set(&caldav_key(account.id), "pw").unwrap();
        let (from, to) = (
            datetime!(2026-12-01 00:00 UTC),
            datetime!(2027-01-31 00:00 UTC),
        );
        sync_account(&store, &secrets, &account, from, to)
            .await
            .unwrap();
        Dav {
            fake,
            store,
            secrets,
            account,
        }
    }

    /// An invitation `days` from now: only events near today are stored.
    fn new_event(days: i64) -> String {
        let day = (OffsetDateTime::now_utc() + time::Duration::days(days)).date();
        let day = day.to_string().replace('-', "");
        format!(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:new\r\n\
             DTSTART:{day}T090000Z\r\nDTEND:{day}T100000Z\r\nSUMMARY:Kickoff\r\n\
             ORGANIZER:mailto:boss@x.com\r\nATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:me@x.com\r\n\
             END:VEVENT\r\nEND:VCALENDAR\r\n"
        )
    }

    fn invitation<'a>(uid: &'a str, ics: &'a str) -> Invitation<'a> {
        Invitation {
            uid,
            occurrence: None,
            ics,
            me: "me@x.com",
        }
    }

    impl Dav {
        async fn answer(&self, uid: &str, response: &str) -> Result<ToldBy, CommandError> {
            let ics = new_event(1);
            let invitation = invitation(uid, &ics);
            answer_by_uid(
                &self.store,
                &self.secrets,
                &self.account,
                &invitation,
                response,
            )
            .await
        }

        async fn keep_copy(&self, ics: &str, response: &str) -> Result<(), CommandError> {
            let invitation = invitation("new", ics);
            keep_copy(
                &self.store,
                &self.secrets,
                &self.account,
                &invitation,
                response,
            )
            .await
        }

        fn bodies(&self) -> Vec<String> {
            self.fake.lock().unwrap().bodies.clone()
        }

        async fn stored(&self, uid: &str) -> Vec<StoredEvent> {
            let calendar = self.store.calendar();
            calendar
                .events_by_uid(self.account.id, uid, false)
                .await
                .unwrap()
        }
    }

    #[tokio::test]
    async fn an_invitation_is_answered_in_the_calendar_only_when_the_server_tells_the_organizer() {
        let mut dav = dav_setup().await;
        assert_eq!(
            dav.answer("e1", "accepted").await.unwrap(),
            ToldBy::MailThenCopy,
            "the server tells nobody"
        );
        assert!(dav.bodies().is_empty(), "nothing written");

        dav.fake.lock().unwrap().schedules = true;
        assert_eq!(
            dav.answer("e1", "accepted").await.unwrap(),
            ToldBy::Calendar
        );
        let bodies = dav.bodies();
        assert_eq!(bodies.len(), 1);
        assert!(bodies[0].contains("PARTSTAT=ACCEPTED:mailto:me@x.com"));

        dav.account.email = "someone@else.com".into();
        dav.account.caldav.as_mut().unwrap().username = "someone@else.com".into();
        assert_eq!(
            dav.answer("e1", "accepted").await.unwrap(),
            ToldBy::Mail,
            "not a guest there"
        );
        assert_eq!(dav.bodies().len(), 1);
    }

    #[tokio::test]
    async fn a_server_that_answers_gets_the_event_with_the_answer_and_no_mail_goes() {
        let dav = dav_setup().await;
        dav.fake.lock().unwrap().schedules = true;
        assert_eq!(dav.answer("new", "declined").await.unwrap(), ToldBy::Mail);
        assert!(dav.bodies().is_empty(), "declining adds nothing");

        assert_eq!(
            dav.answer("new", "tentative").await.unwrap(),
            ToldBy::Calendar
        );
        let bodies = dav.bodies();
        assert_eq!(bodies.len(), 1, "one request: one answer");
        assert!(bodies[0].contains("PARTSTAT=TENTATIVE:mailto:me@x.com"));
        assert!(!bodies[0].contains("SCHEDULE-AGENT") && !bodies[0].contains("METHOD"));
        let stored = dav.stored("new").await;
        assert_eq!(stored[0].event.response.as_deref(), Some("tentative"));

        // Changing one's mind goes through the same event.
        assert_eq!(
            dav.answer("new", "declined").await.unwrap(),
            ToldBy::Calendar
        );
        let fake = dav.fake.lock().unwrap();
        assert_eq!(fake.puts[0], fake.puts[1]);
    }

    #[tokio::test]
    async fn a_mail_goes_after_a_refused_event_but_not_after_a_lost_one() {
        let dav = dav_setup().await;
        dav.fake.lock().unwrap().schedules = true;
        dav.fake.lock().unwrap().refuse = Some(StatusCode::FORBIDDEN);
        assert_eq!(
            dav.answer("new", "accepted").await.unwrap(),
            ToldBy::MailThenCopy
        );
        dav.fake.lock().unwrap().refuse = None;
        assert!(
            dav.keep_copy(&new_event(1), "accepted").await.is_err(),
            "said, and never written: this server would answer again"
        );
        assert!(dav.bodies().is_empty());

        dav.fake.lock().unwrap().refuse = Some(StatusCode::BAD_GATEWAY);
        assert!(dav.answer("new", "accepted").await.is_err());
    }

    #[tokio::test]
    async fn after_a_mail_the_event_is_added_once_and_follows_later_answers() {
        let dav = dav_setup().await;
        dav.keep_copy(&new_event(1), "declined").await.unwrap();
        assert!(dav.bodies().is_empty(), "declining adds nothing");

        dav.keep_copy(&new_event(1), "accepted").await.unwrap();
        dav.keep_copy(&new_event(2), "declined").await.unwrap();
        {
            let dtstart = |ics: &str| ics.split("DTSTART:").nth(1).unwrap()[..8].to_owned();
            let fake = dav.fake.lock().unwrap();
            assert_eq!(fake.puts.len(), 2);
            assert_eq!(fake.puts[0], fake.puts[1], "the same event");
            assert!(fake.bodies[0].contains("ORGANIZER;SCHEDULE-AGENT=CLIENT:mailto:boss@x.com"));
            assert_ne!(dtstart(&fake.bodies[0]), dtstart(&fake.bodies[1]));
            assert!(fake.bodies[1].contains("PARTSTAT=DECLINED:mailto:me@x.com"));
        }
        let stored = dav.stored("new").await;
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].event.response.as_deref(), Some("declined"));

        // Still a mail when the server starts to send answers: not for this copy.
        dav.fake.lock().unwrap().schedules = true;
        assert_eq!(
            dav.answer("new", "accepted").await.unwrap(),
            ToldBy::MailThenCopy
        );
        // Nor from the Calendar module, where no mail would go.
        let calendar = stored[0].calendar_id;
        let copy = dav_calendar(&dav.store, &dav.secrets, calendar).await;
        let copy = copy.unwrap().unwrap();
        let target = copy.answer(
            &dav.store,
            &stored[0].event.remote_id,
            Target::Whole,
            "accepted",
        );
        assert!(target.await.is_err());
        assert_eq!(dav.bodies().len(), 2);
    }

    #[tokio::test]
    async fn an_event_already_in_the_calendar_is_neither_doubled_nor_changed() {
        let dav = dav_setup().await;
        let event = invitation("e1", EVENT);
        keep_copy(&dav.store, &dav.secrets, &dav.account, &event, "accepted")
            .await
            .unwrap();
        assert!(dav.bodies().is_empty());
    }

    #[tokio::test]
    async fn caldav_accounts_sync_only_when_the_calendar_changed() {
        let state = Arc::new(Mutex::new(Fake {
            ctag: "c1".into(),
            ..Fake::default()
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let app = Router::new().fallback(handle).with_state(state.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let store = Store::in_memory().await.unwrap();
        let secrets = MemorySecrets::default();
        let mut account = mail_account(
            "me@example.com",
            "me@example.com",
            &autoconfig::icloud(),
            CALDAV,
        );
        account.has_mail = false;
        account.caldav = Some(CalDavLink {
            url: format!("{base}/home/"),
            username: "me@example.com".into(),
            addresses: Vec::new(),
        });
        store.mail().add_account(&account).await.unwrap();
        secrets.set(&caldav_key(account.id), "pw").unwrap();

        let (from, to) = (
            datetime!(2026-12-01 00:00 UTC),
            datetime!(2027-01-31 00:00 UTC),
        );
        sync_account(&store, &secrets, &account, from, to)
            .await
            .unwrap();
        let shown = store
            .calendar()
            .events_between(0, i64::MAX, "2026-12-01", "2027-01-31", None)
            .await
            .unwrap();
        assert_eq!(shown.len(), 1);
        assert_eq!(shown[0].event.title, "Review");
        assert!(shown[0].event.mine);

        sync_account(&store, &secrets, &account, from, to)
            .await
            .unwrap();
        assert_eq!(
            state.lock().unwrap().reports,
            1,
            "same ctag, same day: not read again"
        );
        state.lock().unwrap().ctag = "c2".into();
        sync_account(&store, &secrets, &account, from, to)
            .await
            .unwrap();
        assert_eq!(state.lock().unwrap().reports, 2);
        assert!(!can_respond(account.id), "no calendar-auto-schedule in DAV");

        let calendar = store.calendar().calendars(Some(account.id)).await.unwrap()[0].id;
        let dav = dav_calendar(&store, &secrets, calendar)
            .await
            .unwrap()
            .expect("CalDAV");
        let draft = EventInput::simple(
            "Lunch",
            orbit_calendar::When::At(OffsetDateTime::now_utc() + time::Duration::days(1)),
            orbit_calendar::When::At(
                OffsetDateTime::now_utc() + time::Duration::days(1) + time::Duration::hours(1),
            ),
        );
        dav.create(&store, &draft, false).await.unwrap();
        let puts = state.lock().unwrap().puts.clone();
        assert_eq!(puts.len(), 1);
        assert!(puts[0].starts_with("/home/work/") && puts[0].ends_with(".ics"));
        assert_eq!(
            store.calendar().sync_tag(calendar).await.unwrap(),
            None,
            "re-read next pass"
        );
    }

    #[test]
    fn a_username_login_is_recognized_by_the_servers_addresses() {
        let mut account = mail_account("me", "me", &autoconfig::icloud(), CALDAV);
        let link = CalDavLink {
            url: "https://cloud.example.com/dav/".into(),
            username: "me".into(),
            addresses: vec!["me@example.com".into()],
        };
        assert_eq!(me(&account, &link), ["me@example.com"]);
        account.email = "Me@Example.com".into();
        assert_eq!(me(&account, &link), ["me@example.com"], "no duplicates");
    }

    #[tokio::test]
    async fn a_calendar_joins_the_account_with_its_address_but_never_a_google_one() {
        let store = Store::in_memory().await.unwrap();
        let secrets = MemorySecrets::default();
        let mail = mail_account(
            "me@fastmail.com",
            "me@fastmail.com",
            &autoconfig::icloud(),
            IMAP,
        );
        store.mail().add_account(&mail).await.unwrap();
        secrets.set(&mail.id.to_string(), "mail-pw").unwrap();

        let mut calendar = mail_account(
            "me@fastmail.com",
            "me@fastmail.com",
            &autoconfig::icloud(),
            CALDAV,
        );
        calendar.has_mail = false;
        calendar.caldav = Some(CalDavLink {
            url: "https://caldav.fastmail.com/dav/calendars/user/me@fastmail.com/".into(),
            username: "me@fastmail.com".into(),
            addresses: vec!["me@fastmail.com".into()],
        });
        let joined = save(&store, &secrets, calendar.clone(), "cal-pw")
            .await
            .unwrap();
        assert_eq!(joined.id, mail.id);
        assert!(joined.has_mail, "the mail stays");
        let stored = store.mail().account(mail.id).await.unwrap();
        assert_eq!(stored.caldav, calendar.caldav);
        assert_eq!(
            secrets.get(&mail.id.to_string()).unwrap().as_deref(),
            Some("mail-pw")
        );
        assert_eq!(
            secrets.get(&caldav_key(mail.id)).unwrap().as_deref(),
            Some("cal-pw")
        );

        let mut google = mail_account(
            "me@gmail.com",
            "me@gmail.com",
            &autoconfig::icloud(),
            GOOGLE,
        );
        google.auth = crate::mail::credentials::AUTH_GOOGLE.into();
        store.mail().add_account(&google).await.unwrap();
        secrets
            .set(&google.id.to_string(), "refresh-token")
            .unwrap();
        calendar.email = "me@gmail.com".into();
        assert!(save(&store, &secrets, calendar, "pw").await.is_err());
        assert_eq!(
            secrets.get(&google.id.to_string()).unwrap().as_deref(),
            Some("refresh-token"),
            "the Google token is untouched"
        );
        assert_eq!(store.mail().account(google.id).await.unwrap().caldav, None);
    }

    #[tokio::test]
    async fn a_reconnect_takes_the_new_servers_and_keeps_the_account() {
        let store = Store::in_memory().await.unwrap();
        let secrets = MemorySecrets::default();
        let old = mail_account(
            "me@corp.example",
            "me@corp.example",
            &autoconfig::icloud(),
            IMAP,
        );
        store.mail().add_account(&old).await.unwrap();
        secrets.set(&old.id.to_string(), "old-pw").unwrap();

        let mut servers = autoconfig::icloud();
        servers.imap.host = "imap.corp.example".into();
        servers.imap.port = 1993;
        servers.smtp.host = "smtp.corp.example".into();
        let fixed = mail_account("me@corp.example", "me", &servers, IMAP);
        let saved = save(&store, &secrets, fixed, "new-pw").await.unwrap();

        assert_eq!(saved.id, old.id, "same account, same conversations");
        assert_eq!(store.mail().accounts().await.unwrap().len(), 1);
        let stored = store.mail().account(old.id).await.unwrap();
        assert_eq!(stored.imap.host, "imap.corp.example");
        assert_eq!(stored.imap.port, 1993);
        assert_eq!(stored.smtp.host, "smtp.corp.example");
        assert_eq!(stored.username, "me");
        assert_eq!(
            secrets.get(&old.id.to_string()).unwrap().as_deref(),
            Some("new-pw")
        );
    }

    #[tokio::test]
    async fn a_password_never_replaces_a_google_sign_in() {
        let store = Store::in_memory().await.unwrap();
        let secrets = MemorySecrets::default();
        let mut google = mail_account(
            "me@gmail.com",
            "me@gmail.com",
            &autoconfig::icloud(),
            GOOGLE,
        );
        google.auth = crate::mail::credentials::AUTH_GOOGLE.into();
        store.mail().add_account(&google).await.unwrap();
        secrets
            .set(&google.id.to_string(), "refresh-token")
            .unwrap();

        let imap = mail_account(
            "me@gmail.com",
            "me@gmail.com",
            &autoconfig::known("me@gmail.com").unwrap(),
            IMAP,
        );
        assert!(existing_with_password(&store, "Me@Gmail.com")
            .await
            .is_err());
        let refused = save(&store, &secrets, imap, "app-pw").await.unwrap_err();
        assert!(
            matches!(&refused, CommandError::Invalid { message } if message.contains("already connected with Google"))
        );
        assert_eq!(
            secrets.get(&google.id.to_string()).unwrap().as_deref(),
            Some("refresh-token")
        );
        let stored = store.mail().account(google.id).await.unwrap();
        assert_eq!(stored.auth, crate::mail::credentials::AUTH_GOOGLE);
        assert_eq!(stored.provider, GOOGLE);
        assert_eq!(stored.imap.host, google.imap.host);
    }

    #[tokio::test]
    async fn google_sign_in_never_takes_over_mail_on_another_server() {
        let store = Store::in_memory().await.unwrap();
        let elsewhere = mail_account(
            "me@corp.example",
            "me@corp.example",
            &autoconfig::icloud(),
            IMAP,
        );
        store.mail().add_account(&elsewhere).await.unwrap();
        let refused = existing_for_sign_in(&store, "me@corp.example", "imap.gmail.com")
            .await
            .unwrap_err();
        assert!(
            matches!(&refused, CommandError::Invalid { message } if message.contains("remove it first"))
        );

        let gmail = mail_account(
            "me@gmail.com",
            "me@gmail.com",
            &autoconfig::known("me@gmail.com").unwrap(),
            IMAP,
        );
        store.mail().add_account(&gmail).await.unwrap();
        let mut calendar_only = mail_account(
            "me@family.example",
            "me@family.example",
            &autoconfig::icloud(),
            CALDAV,
        );
        calendar_only.has_mail = false;
        store.mail().add_account(&calendar_only).await.unwrap();
        for email in ["me@gmail.com", "me@family.example", "new@gmail.com"] {
            assert!(
                existing_for_sign_in(&store, email, "imap.gmail.com")
                    .await
                    .is_ok(),
                "{email}"
            );
        }
    }

    #[tokio::test]
    async fn caldav_logins_without_an_address_stay_apart_per_server() {
        let store = Store::in_memory().await.unwrap();
        let secrets = MemorySecrets::default();
        for (email, host) in [
            ("", "dav.home.example"),
            ("", "dav.work.example"),
            ("Me@Corp.Example", "dav.corp.example"),
        ] {
            let mut account = caldav_account(email, "thomas", host);
            account.caldav = Some(CalDavLink {
                url: format!("https://{host}/"),
                username: "thomas".into(),
                addresses: Vec::new(),
            });
            save(&store, &secrets, account, "pw").await.unwrap();
        }
        let mut keys: Vec<(String, String)> = store
            .mail()
            .accounts()
            .await
            .unwrap()
            .into_iter()
            .map(|account| (account.email, account.name))
            .collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                ("me@corp.example".into(), "me@corp.example".into()),
                (
                    "thomas@dav.home.example".into(),
                    "thomas (dav.home.example)".into()
                ),
                (
                    "thomas@dav.work.example".into(),
                    "thomas (dav.work.example)".into()
                ),
            ]
        );
    }

    #[test]
    fn icloud_sends_with_the_full_address() {
        let mut account = mail_account(
            "me@icloud.com",
            "me",
            &autoconfig::icloud(),
            ICLOUD_PROVIDER,
        );
        assert_eq!(smtp_username(&account), "me@icloud.com");
        account.provider = IMAP.into();
        assert_eq!(smtp_username(&account), "me");
    }
}
