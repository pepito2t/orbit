use std::fmt::Debug;
use std::sync::Arc;

use async_imap::types::{Flag, NameAttribute};
use futures::{StreamExt, TryStreamExt};
use rustls_platform_verifier::BuilderVerifierExt;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_rustls::rustls::{self, ClientConfig};
use tokio_rustls::TlsConnector;

use crate::{is_loopback, Credential, MailError, Security, ServerConfig, CONNECT_TIMEOUT};

/// Any byte stream async-imap can run on (TLS or, for local test servers, plain TCP).
pub trait Io: AsyncRead + AsyncWrite + Unpin + Send + Debug {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + Debug> Io for T {}

pub type ImapSession = async_imap::Session<Box<dyn Io>>;

/// Opens a TCP connection, wrapped in TLS unless the server is this machine.
pub(crate) async fn open_stream(config: &ServerConfig) -> Result<Box<dyn Io>, MailError> {
    if config.security == Security::Plain && !is_loopback(&config.host) {
        return Err(MailError::PlainTextRefused(config.host.clone()));
    }
    let connect_error = |source| MailError::Connect {
        host: config.host.clone(),
        port: config.port,
        source,
    };
    let tcp = tokio::time::timeout(
        CONNECT_TIMEOUT,
        TcpStream::connect((config.host.as_str(), config.port)),
    )
    .await
    .map_err(|_| connect_error(std::io::Error::new(std::io::ErrorKind::TimedOut, "timeout")))?
    .map_err(connect_error)?;
    match config.security {
        Security::Plain => Ok(Box::new(tcp)),
        Security::Tls | Security::StartTls => Ok(Box::new(tls_wrap(tcp, &config.host).await?)),
    }
}

pub(crate) fn tls_config() -> Result<Arc<ClientConfig>, MailError> {
    // Explicit provider: no process-wide default is assumed. aws-lc-rs has post-quantum key exchange.
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| MailError::Tls(error.to_string()))?
        // Certificates are checked against the OS trust store (works with company CAs too).
        .with_platform_verifier()
        .map_err(|error| MailError::Tls(error.to_string()))?
        .with_no_client_auth();
    Ok(Arc::new(config))
}

async fn tls_wrap(
    tcp: TcpStream,
    host: &str,
) -> Result<tokio_rustls::client::TlsStream<TcpStream>, MailError> {
    let name =
        ServerName::try_from(host.to_owned()).map_err(|error| MailError::Tls(error.to_string()))?;
    TlsConnector::from(tls_config()?)
        .connect(name, tcp)
        .await
        .map_err(|error| MailError::Tls(error.to_string()))
}

/// Connects and logs in. IMAP uses implicit TLS (port 993); STARTTLS is not offered.
pub async fn connect(config: &ServerConfig) -> Result<ImapSession, MailError> {
    if config.security == Security::StartTls {
        return Err(MailError::Tls("IMAP needs implicit TLS (port 993)".into()));
    }
    // The whole handshake is bounded: a server that accepts the connection then stays silent
    // must not hold the sync forever.
    let session = async {
        let mut client = async_imap::Client::new(open_stream(config).await?);
        client
            .read_response()
            .await
            .map_err(|error| MailError::Login(format!("no greeting: {error}")))?
            .ok_or_else(|| MailError::Login("connection closed before the greeting".into()))?;
        match &config.credential {
            Credential::Password(password) => client
                .login(&config.username, password)
                .await
                .map_err(|(error, _client)| MailError::Login(error.to_string())),
            Credential::OAuth2(token) => client
                .authenticate(
                    "XOAUTH2",
                    XOAuth2 {
                        payload: xoauth2_payload(&config.username, token),
                        sent: false,
                    },
                )
                .await
                .map_err(|(error, _client)| MailError::Login(error.to_string())),
        }
    };
    tokio::time::timeout(CONNECT_TIMEOUT, session)
        .await
        .map_err(|_| MailError::Connect {
            host: config.host.clone(),
            port: config.port,
            source: std::io::Error::new(std::io::ErrorKind::TimedOut, "timeout"),
        })?
}

/// The SASL XOAUTH2 initial response, as Gmail documents it.
pub fn xoauth2_payload(user: &str, token: &str) -> String {
    format!("user={user}\x01auth=Bearer {token}\x01\x01")
}

/// Sends the token once. If the server answers with an error challenge (a JSON body), the
/// client must reply with an empty line, after which the server fails the command; sending
/// the token again would leave both sides waiting.
struct XOAuth2 {
    payload: String,
    sent: bool,
}

impl async_imap::Authenticator for XOAuth2 {
    type Response = String;

    fn process(&mut self, _challenge: &[u8]) -> String {
        if self.sent {
            String::new()
        } else {
            self.sent = true;
            self.payload.clone()
        }
    }
}

/// What a folder is for, from its RFC 6154 attribute or its usual name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FolderRole {
    Inbox,
    Sent,
    Drafts,
    Archive,
    Junk,
    Trash,
}

impl FolderRole {
    pub fn as_str(self) -> &'static str {
        match self {
            FolderRole::Inbox => "inbox",
            FolderRole::Sent => "sent",
            FolderRole::Drafts => "drafts",
            FolderRole::Archive => "archive",
            FolderRole::Junk => "junk",
            FolderRole::Trash => "trash",
        }
    }
}

/// A folder as the server lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteFolder {
    /// The server's spelling (modified UTF-7), for commands.
    pub name: String,
    /// Decoded for display ("Messages envoyés").
    pub display: String,
    pub delimiter: Option<String>,
    pub role: Option<FolderRole>,
    /// `false` for a parent that only holds other folders (\Noselect).
    pub selectable: bool,
}

const SENT_NAMES: &[&str] = &[
    "Sent",
    "Sent Items",
    "Sent Messages",
    "INBOX.Sent",
    "Envoyés",
    "[Gmail]/Sent Mail",
];
const DRAFTS_NAMES: &[&str] = &[
    "Drafts",
    "Draft",
    "INBOX.Drafts",
    "Brouillons",
    "[Gmail]/Drafts",
];
const ARCHIVE_NAMES: &[&str] = &["Archive", "Archives", "INBOX.Archive", "[Gmail]/All Mail"];
const JUNK_NAMES: &[&str] = &[
    "Junk",
    "Spam",
    "Junk E-mail",
    "Junk Email",
    "INBOX.Junk",
    "INBOX.Spam",
    "Courrier indésirable",
    "[Gmail]/Spam",
];
const TRASH_NAMES: &[&str] = &[
    "Trash",
    "Deleted Items",
    "Deleted Messages",
    "INBOX.Trash",
    "Corbeille",
    "[Gmail]/Trash",
];

struct Listed {
    name: String,
    delimiter: Option<String>,
    attributes: Vec<String>,
}

/// The first listed folder named like a candidate, compared once decoded ("Envoy&AOk-s").
fn folder_named<'a>(listed: &'a [Listed], candidates: &[&str]) -> Option<&'a str> {
    candidates.iter().find_map(|candidate| {
        listed
            .iter()
            .find(|folder| decode_modified_utf7(&folder.name).eq_ignore_ascii_case(candidate))
            .map(|folder| folder.name.as_str())
    })
}

fn attribute_name(attribute: &NameAttribute<'_>) -> String {
    match attribute {
        NameAttribute::NoSelect => "noselect".to_owned(),
        NameAttribute::Sent => "sent".to_owned(),
        NameAttribute::Drafts => "drafts".to_owned(),
        NameAttribute::Archive => "archive".to_owned(),
        NameAttribute::Junk => "junk".to_owned(),
        NameAttribute::Trash => "trash".to_owned(),
        NameAttribute::All => "all".to_owned(),
        NameAttribute::Flagged => "flagged".to_owned(),
        NameAttribute::Extension(name) => name.trim_start_matches('\\').to_ascii_lowercase(),
        other => format!("{other:?}").to_ascii_lowercase(),
    }
}

/// Every folder of the account (subscribed or not: IMAP subscriptions are rarely kept up to
/// date), each special one with its role: RFC 6154 attribute first, else a usual name.
/// Virtual views (an "All mail" that is not the archive, "Flagged", Gmail's "Important") are
/// left out: their mail is already in a real folder.
pub async fn find_folders(session: &mut ImapSession) -> Result<Vec<RemoteFolder>, MailError> {
    let listed: Vec<Listed> = session
        .list(Some(""), Some("*"))
        .await?
        .map_ok(|name| Listed {
            name: name.name().to_owned(),
            delimiter: name.delimiter().map(str::to_owned),
            attributes: name.attributes().iter().map(attribute_name).collect(),
        })
        .try_collect()
        .await?;
    let by_attribute = |attribute: &str| {
        listed
            .iter()
            .find(|folder| folder.attributes.iter().any(|a| a == attribute))
            .map(|folder| folder.name.as_str())
    };
    let by_name = |candidates: &[&str]| folder_named(&listed, candidates);
    let roles: Vec<(FolderRole, Option<&str>)> = vec![
        (FolderRole::Inbox, by_name(&["INBOX"])),
        (
            FolderRole::Sent,
            by_attribute("sent").or_else(|| by_name(SENT_NAMES)),
        ),
        (
            FolderRole::Drafts,
            by_attribute("drafts").or_else(|| by_name(DRAFTS_NAMES)),
        ),
        (
            FolderRole::Archive,
            by_attribute("archive")
                .or_else(|| by_attribute("all"))
                .or_else(|| by_name(ARCHIVE_NAMES)),
        ),
        (
            FolderRole::Junk,
            by_attribute("junk").or_else(|| by_name(JUNK_NAMES)),
        ),
        (
            FolderRole::Trash,
            by_attribute("trash").or_else(|| by_name(TRASH_NAMES)),
        ),
    ];
    let role_of = |name: &str| {
        roles
            .iter()
            .find(|(_, found)| *found == Some(name))
            .map(|(role, _)| *role)
    };
    Ok(listed
        .iter()
        .filter_map(|folder| {
            let role = role_of(&folder.name);
            let has = |attribute: &str| folder.attributes.iter().any(|a| a == attribute);
            let hidden = has("nonexistent")
                || has("flagged")
                || has("important")
                || (has("all") && role.is_none());
            (!hidden).then(|| RemoteFolder {
                name: folder.name.clone(),
                display: decode_modified_utf7(&folder.name),
                delimiter: folder.delimiter.clone(),
                role,
                selectable: !has("noselect"),
            })
        })
        .collect())
}

/// The extensions sync relies on, read once per connection.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Features {
    /// Gmail (X-GM-EXT-1): labels, categories, and folders that are labels.
    pub gmail: bool,
    pub condstore: bool,
    pub qresync: bool,
}

pub async fn features(session: &mut ImapSession) -> Result<Features, MailError> {
    let capabilities = session.capabilities().await?;
    let qresync = capabilities.has_str("QRESYNC");
    if qresync {
        // VANISHED is only sent once QRESYNC is enabled.
        session.run_command_and_check_ok("ENABLE QRESYNC").await?;
    }
    Ok(Features {
        gmail: capabilities.has_str("X-GM-EXT-1"),
        condstore: qresync || capabilities.has_str("CONDSTORE"),
        qresync,
    })
}

/// A message as listed on the server, without its content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteMessage {
    pub uid: u32,
    pub seen: bool,
    /// Starred.
    pub flagged: bool,
    pub size: u32,
    /// Gmail labels (`None` on other servers).
    pub labels: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchedMessage {
    pub uid: u32,
    pub seen: bool,
    pub flagged: bool,
    pub labels: Option<Vec<String>>,
    pub raw: Vec<u8>,
    /// Too big to download: `raw` holds only the headers.
    pub truncated: bool,
}

/// Bigger messages are kept as headers only (attachments are not downloaded yet).
pub const MAX_MESSAGE_BYTES: u32 = 10 * 1024 * 1024;
const MAX_BATCH_BYTES: u32 = 16 * 1024 * 1024;
const MAX_BATCH_MESSAGES: usize = 25;

fn has_flag(fetch: &async_imap::types::Fetch, wanted: async_imap::types::Flag<'_>) -> bool {
    fetch.flags().any(|flag| flag == wanted)
}

/// Gmail labels for display: IMAP quoting undone (the parser keeps `"\\Inbox"` escaped) and
/// accents decoded (labels come in modified UTF-7, like folder names).
fn labels(fetch: &async_imap::types::Fetch) -> Option<Vec<String>> {
    fetch.gmail_labels().map(|labels| {
        labels
            .iter()
            .map(|label| decode_modified_utf7(&label.replace("\\\\", "\\").replace("\\\"", "\"")))
            .collect()
    })
}

/// RFC 3501 modified UTF-7: `&AOk-` is "é", `&-` is "&". Anything malformed is kept as is.
pub fn decode_modified_utf7(text: &str) -> String {
    use base64::Engine;
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('-') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let chunk = &after[..end];
        if chunk.is_empty() {
            out.push('&');
        } else {
            let decoded = base64::engine::general_purpose::STANDARD_NO_PAD
                .decode(chunk.replace(',', "/"))
                .ok()
                .filter(|bytes| bytes.len() % 2 == 0)
                .and_then(|bytes| {
                    let units: Vec<u16> = bytes
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .map(|pair| u16::from_be_bytes(*pair))
                        .collect();
                    String::from_utf16(&units).ok()
                });
            match decoded {
                Some(decoded) => out.push_str(&decoded),
                None => out.push_str(&rest[start..start + 1 + end + 1]),
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

fn listing_items(gmail: bool) -> &'static str {
    if gmail {
        "(UID FLAGS RFC822.SIZE X-GM-LABELS)"
    } else {
        "(UID FLAGS RFC822.SIZE)"
    }
}

async fn fetch_listing(
    session: &mut ImapSession,
    set: String,
    query: &str,
    by_uid: bool,
) -> Result<Vec<RemoteMessage>, MailError> {
    let fetched = if by_uid {
        session.uid_fetch(set, query).await?.boxed()
    } else {
        session.fetch(set, query).await?.boxed()
    };
    let mut messages: Vec<RemoteMessage> = fetched
        .try_filter_map(|fetch| async move {
            Ok(fetch.uid.map(|uid| RemoteMessage {
                uid,
                seen: has_flag(&fetch, Flag::Seen),
                flagged: has_flag(&fetch, Flag::Flagged),
                size: fetch.size.unwrap_or(0),
                labels: labels(&fetch),
            }))
        })
        .try_collect()
        .await?;
    messages.sort_by_key(|message| message.uid);
    messages.dedup_by_key(|message| message.uid);
    Ok(messages)
}

/// Where a folder stood at the last pass.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FolderState {
    pub uid_validity: u32,
    pub last_uid: u32,
    pub highest_modseq: u64,
    pub uid_next: u32,
    pub message_count: u32,
}

/// How a listing tells which known messages left the folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Removed {
    /// Every message from this UID up was listed: any other one is gone.
    Unlisted { from_uid: u32 },
    /// Only changes were listed; these UIDs are gone (QRESYNC's VANISHED).
    Vanished(Vec<u32>),
}

/// A folder's state now, and what changed in it since [`FolderState`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listing {
    pub state: FolderState,
    /// New mail and changed mail (or, after [`Removed::Unlisted`], every message from that UID).
    pub messages: Vec<RemoteMessage>,
    pub removed: Removed,
}

/// What changed in `folder` since `known`, `from_uid` being the oldest UID Orbit keeps there.
/// `None`: nothing at all (CONDSTORE: same HIGHESTMODSEQ, UIDNEXT and message count).
/// With QRESYNC, only new and changed messages are fetched, and expunged ones come as VANISHED;
/// otherwise every message from `from_uid` is listed. A folder never listed lists only its
/// newest `first_window` messages; a new UIDVALIDITY lists the whole folder.
pub async fn list_changes(
    session: &mut ImapSession,
    folder: &str,
    known: &FolderState,
    from_uid: u32,
    features: &Features,
    first_window: u32,
) -> Result<Option<Listing>, MailError> {
    let mailbox = if features.condstore {
        session.select_condstore(folder).await?
    } else {
        session.select(folder).await?
    };
    let state = FolderState {
        uid_validity: mailbox.uid_validity.unwrap_or(0),
        last_uid: known.last_uid,
        highest_modseq: mailbox.highest_modseq.unwrap_or(0),
        uid_next: mailbox.uid_next.unwrap_or(0),
        message_count: mailbox.exists,
    };
    let same_folder = known.uid_validity != 0 && state.uid_validity == known.uid_validity;
    // An expunge need not move HIGHESTMODSEQ without QRESYNC: the count and UIDNEXT catch it.
    if same_folder
        && state.highest_modseq != 0
        && state.highest_modseq == known.highest_modseq
        && state.uid_next == known.uid_next
        && state.message_count == known.message_count
    {
        return Ok(None);
    }
    let from_uid = if same_folder { from_uid.max(1) } else { 1 };
    let items = listing_items(features.gmail);
    if mailbox.exists == 0 {
        return Ok(Some(Listing {
            state,
            messages: Vec::new(),
            removed: Removed::Unlisted { from_uid },
        }));
    }
    if known.uid_validity == 0 && mailbox.exists > first_window {
        // By position: the newest messages, whatever their UIDs.
        let start = mailbox.exists - first_window.max(1) + 1;
        let messages = fetch_listing(session, format!("{start}:*"), items, false).await?;
        let from_uid = messages.first().map_or(1, |message| message.uid);
        return Ok(Some(Listing {
            state,
            messages,
            removed: Removed::Unlisted { from_uid },
        }));
    }
    if same_folder && features.qresync && known.highest_modseq != 0 && known.last_uid != 0 {
        while session.unsolicited_responses.try_recv().is_ok() {}
        let mut messages = fetch_listing(
            session,
            format!("{}:*", known.last_uid.saturating_add(1)),
            items,
            true,
        )
        .await?;
        messages.retain(|message| message.uid > known.last_uid);
        if from_uid <= known.last_uid {
            let changed = fetch_listing(
                session,
                format!("{from_uid}:{}", known.last_uid),
                &format!("{items} (CHANGEDSINCE {} VANISHED)", known.highest_modseq),
                true,
            )
            .await?;
            messages.extend(changed);
        }
        messages.sort_by_key(|message| message.uid);
        messages.dedup_by_key(|message| message.uid);
        return Ok(Some(Listing {
            state,
            messages,
            removed: Removed::Vanished(vanished(session)),
        }));
    }
    let mut messages = fetch_listing(session, format!("{from_uid}:*"), items, true).await?;
    messages.retain(|message| message.uid >= from_uid);
    Ok(Some(Listing {
        state,
        messages,
        removed: Removed::Unlisted { from_uid },
    }))
}

/// The UIDs the server reported expunged (VANISHED) since the channel was last drained.
fn vanished(session: &mut ImapSession) -> Vec<u32> {
    let mut uids = Vec::new();
    while let Ok(response) = session.unsolicited_responses.try_recv() {
        if let async_imap::types::UnsolicitedResponse::Other(data) = response {
            if let async_imap::imap_proto::Response::Vanished { uids: ranges, .. } = data.parsed() {
                uids.extend(ranges.iter().flat_map(|range| range.clone()));
            }
        }
    }
    uids
}

/// The folder's UIDVALIDITY now: a UID stored under another one points at nothing (or at
/// another message).
pub async fn uid_validity(session: &mut ImapSession, folder: &str) -> Result<u32, MailError> {
    Actions::new(session).uid_validity(folder).await
}

/// Splits messages into download batches small enough to hold in memory at once.
pub fn batches(messages: &[RemoteMessage]) -> Vec<Vec<RemoteMessage>> {
    let mut batches: Vec<Vec<RemoteMessage>> = Vec::new();
    let mut bytes = 0u32;
    for message in messages {
        let size = message.size.min(MAX_MESSAGE_BYTES);
        let full = batches.last().is_none_or(|batch| {
            batch.len() >= MAX_BATCH_MESSAGES || bytes.saturating_add(size) > MAX_BATCH_BYTES
        });
        if full {
            batches.push(Vec::new());
            bytes = 0;
        }
        bytes = bytes.saturating_add(size);
        if let Some(batch) = batches.last_mut() {
            batch.push(message.clone());
        }
    }
    batches
}

fn uid_set(messages: &[RemoteMessage]) -> String {
    messages
        .iter()
        .map(|message| message.uid.to_string())
        .collect::<Vec<_>>()
        .join(",")
}

/// Downloads one batch without marking anything read. Oversized messages come as headers only.
pub async fn fetch_batch(
    session: &mut ImapSession,
    folder: &str,
    batch: &[RemoteMessage],
    gmail: bool,
) -> Result<Vec<FetchedMessage>, MailError> {
    session.select(folder).await?;
    let (small, big): (Vec<RemoteMessage>, Vec<RemoteMessage>) = batch
        .iter()
        .cloned()
        .partition(|message| message.size <= MAX_MESSAGE_BYTES);
    let mut fetched = Vec::with_capacity(batch.len());
    let extra = if gmail { " X-GM-LABELS" } else { "" };
    for (part, query, truncated) in [
        (small, format!("(UID FLAGS{extra} BODY.PEEK[])"), false),
        (big, format!("(UID FLAGS{extra} BODY.PEEK[HEADER])"), true),
    ] {
        if part.is_empty() {
            continue;
        }
        let messages: Vec<FetchedMessage> = session
            .uid_fetch(uid_set(&part), &query)
            .await?
            .try_filter_map(|fetch| async move {
                let Some(uid) = fetch.uid else {
                    return Ok(None);
                };
                let raw = if truncated {
                    fetch.header()
                } else {
                    fetch.body()
                };
                Ok(raw.map(|raw| FetchedMessage {
                    uid,
                    seen: has_flag(&fetch, Flag::Seen),
                    flagged: has_flag(&fetch, Flag::Flagged),
                    labels: labels(&fetch),
                    raw: raw.to_vec(),
                    truncated,
                }))
            })
            .try_collect()
            .await?;
        fetched.extend(messages);
    }
    fetched.sort_by_key(|message| message.uid);
    Ok(fetched)
}

/// The name and bytes of the `index`-th attachment of message `uid` in `folder`, named `name`
/// (see [`crate::attachment_data`]), downloaded in full (nothing marked read); `None` when the
/// message or the attachment is gone.
pub async fn fetch_attachment(
    session: &mut ImapSession,
    folder: &str,
    uid: u32,
    index: usize,
    name: &str,
) -> Result<Option<(String, Vec<u8>)>, MailError> {
    session.select(folder).await?;
    let bodies: Vec<Vec<u8>> = session
        .uid_fetch(uid.to_string(), "(UID BODY.PEEK[])")
        .await?
        .try_filter_map(|fetch| async move {
            Ok((fetch.uid == Some(uid))
                .then(|| fetch.body().map(<[u8]>::to_vec))
                .flatten())
        })
        .try_collect()
        .await?;
    Ok(bodies
        .first()
        .and_then(|raw| crate::parse::attachment_data(raw, index, name)))
}

/// Up to `count` of the newest messages of `folder` below UID `below`: the next page of history
/// under what Orbit keeps. Also returns the folder's UIDVALIDITY, which the caller must check.
pub async fn list_older(
    session: &mut ImapSession,
    folder: &str,
    below: u32,
    count: usize,
    gmail: bool,
) -> Result<(u32, Vec<RemoteMessage>), MailError> {
    let validity = session.select(folder).await?.uid_validity.unwrap_or(0);
    if below <= 1 || count == 0 {
        return Ok((validity, Vec::new()));
    }
    let mut uids: Vec<u32> = session
        .uid_search(format!("UID 1:{}", below - 1))
        .await?
        .into_iter()
        .filter(|uid| *uid < below)
        .collect();
    uids.sort_unstable();
    let newest = &uids[uids.len().saturating_sub(count)..];
    if newest.is_empty() {
        return Ok((validity, Vec::new()));
    }
    let listed = list_uids(session, newest, gmail).await?;
    Ok((validity, listed))
}

/// The messages of the selected folder with these UIDs, oldest first; those gone are left out.
pub async fn list_uids(
    session: &mut ImapSession,
    uids: &[u32],
    gmail: bool,
) -> Result<Vec<RemoteMessage>, MailError> {
    let mut listed = Vec::with_capacity(uids.len());
    // In chunks: servers limit the length of a command.
    for chunk in uids.chunks(UIDS_PER_COMMAND) {
        let set = chunk
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        listed.extend(fetch_listing(session, set, listing_items(gmail), true).await?);
    }
    listed.sort_by_key(|message| message.uid);
    Ok(listed)
}

/// Downloads these messages of `folder` again (oversized ones as headers only, as in a sync),
/// for content Orbit did not keep the first time. UIDs gone from the folder are left out.
pub async fn refetch(
    session: &mut ImapSession,
    folder: &str,
    uids: &[u32],
) -> Result<Vec<FetchedMessage>, MailError> {
    if uids.is_empty() {
        return Ok(Vec::new());
    }
    session.select(folder).await?;
    let set = uids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let listed = fetch_listing(session, set, listing_items(false), true).await?;
    fetch_batch(session, folder, &listed, false).await
}

const UIDS_PER_COMMAND: usize = 500;

/// The Message-ID of each of `uids` in `folder` (headers only, nothing marked read), to find
/// stored messages again after the server renumbered the folder. Messages without one are left out.
pub async fn message_ids(
    session: &mut ImapSession,
    folder: &str,
    uids: &[u32],
) -> Result<Vec<(u32, String)>, MailError> {
    session.select(folder).await?;
    let mut found = Vec::with_capacity(uids.len());
    for chunk in uids.chunks(UIDS_PER_COMMAND) {
        let set = chunk
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let ids: Vec<(u32, String)> = session
            .uid_fetch(set, "(UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])")
            .await?
            .try_filter_map(|fetch| async move {
                let id = fetch
                    .header()
                    .and_then(crate::parse_message)
                    .and_then(|parsed| parsed.message_id);
                Ok(fetch.uid.zip(id))
            })
            .try_collect()
            .await?;
        found.extend(ids);
    }
    Ok(found)
}

/// The UID of the message with this Message-ID in `folder`, to act on a message after it moved.
pub async fn find_by_message_id(
    session: &mut ImapSession,
    folder: &str,
    message_id: &str,
) -> Result<Option<u32>, MailError> {
    Actions::new(session)
        .find_by_message_id(folder, message_id)
        .await
}

/// Every UID with this Message-ID in `folder` (a draft saved several times has one per copy).
pub async fn uids_by_message_id(
    session: &mut ImapSession,
    folder: &str,
    message_id: &str,
) -> Result<Vec<u32>, MailError> {
    Actions::new(session)
        .uids_by_message_id(folder, message_id)
        .await
}

/// Deletes these messages for good with UID EXPUNGE. Without UIDPLUS they are only flagged
/// \\Deleted: a plain EXPUNGE would also erase mail other clients flagged.
pub async fn delete_messages(
    session: &mut ImapSession,
    folder: &str,
    uids: &[u32],
) -> Result<(), MailError> {
    if uids.is_empty() {
        return Ok(());
    }
    let set = uids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    session.select(folder).await?;
    session
        .uid_store(&set, "+FLAGS.SILENT (\\Deleted)")
        .await?
        .try_collect::<Vec<_>>()
        .await?;
    if session.capabilities().await?.has_str("UIDPLUS") {
        session
            .uid_expunge(&set)
            .await?
            .try_collect::<Vec<_>>()
            .await?;
    }
    Ok(())
}

/// Moves one message: MOVE when the server has it, else copy + delete of that UID only
/// (UIDPLUS). A plain EXPUNGE would also erase mail other clients flagged deleted, so a server
/// with neither extension is refused.
pub async fn move_message(
    session: &mut ImapSession,
    from: &str,
    uid: u32,
    to: &str,
) -> Result<(), MailError> {
    Actions::new(session).transfer(from, uid, to, false).await
}

/// Puts one message in `to`: moved, or only copied when `copy` (see [`gmail_copies`]).
pub async fn transfer(
    session: &mut ImapSession,
    from: &str,
    uid: u32,
    to: &str,
    copy: bool,
) -> Result<(), MailError> {
    Actions::new(session).transfer(from, uid, to, copy).await
}

/// On Gmail, folders are labels: a message leaving All Mail (the archive) is copied, since
/// taking it out of All Mail could delete it. Any other move is a MOVE: a copy into Trash or
/// Spam leaves the Inbox label, and the mail comes back to the inbox.
pub fn gmail_copies(from_role: Option<&str>) -> bool {
    from_role == Some(FolderRole::Archive.as_str())
}

/// Gmail sorts mail into categories; Promotions, Social, Updates and Forums are what Orbit
/// calls Noise. Returns which of `uids` Gmail put there.
pub async fn gmail_noise(
    session: &mut ImapSession,
    folder: &str,
    uids: &[u32],
) -> Result<std::collections::HashSet<u32>, MailError> {
    if uids.is_empty() {
        return Ok(Default::default());
    }
    session.select(folder).await?;
    let set = uids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    Ok(session
        .uid_search(format!(
            "UID {set} X-GM-RAW \"category:promotions OR category:social OR category:updates OR category:forums\""
        ))
        .await?)
}

/// The system flags Orbit sets on the server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MailFlag {
    Seen,
    /// Starred.
    Flagged,
    Answered,
}

/// Sets or clears one flag on one message.
pub async fn set_flag(
    session: &mut ImapSession,
    folder: &str,
    uid: u32,
    flag: MailFlag,
    on: bool,
) -> Result<(), MailError> {
    Actions::new(session).set_flag(folder, uid, flag, on).await
}

/// Several actions in a row on one connection: the selected folder and the server's
/// capabilities are remembered, so each action does not SELECT and ask CAPABILITY again.
pub struct Actions<'s> {
    // Borrows the session for as long as the actions run: nothing else may select meanwhile.
    session: &'s mut ImapSession,
    selected: Option<(String, u32)>,
    /// MOVE, UIDPLUS.
    capabilities: Option<(bool, bool)>,
}

impl<'s> Actions<'s> {
    pub fn new(session: &'s mut ImapSession) -> Self {
        Actions {
            session,
            selected: None,
            capabilities: None,
        }
    }

    /// Selects `folder` unless it already is, and returns its UIDVALIDITY.
    async fn select(&mut self, folder: &str) -> Result<u32, MailError> {
        if let Some((name, validity)) = &self.selected {
            if name == folder {
                return Ok(*validity);
            }
        }
        // A failed SELECT leaves no folder selected.
        self.selected = None;
        let validity = self.session.select(folder).await?.uid_validity.unwrap_or(0);
        self.selected = Some((folder.to_owned(), validity));
        Ok(validity)
    }

    pub async fn uid_validity(&mut self, folder: &str) -> Result<u32, MailError> {
        self.select(folder).await
    }

    pub async fn find_by_message_id(
        &mut self,
        folder: &str,
        message_id: &str,
    ) -> Result<Option<u32>, MailError> {
        Ok(self
            .uids_by_message_id(folder, message_id)
            .await?
            .into_iter()
            .max())
    }

    pub async fn uids_by_message_id(
        &mut self,
        folder: &str,
        message_id: &str,
    ) -> Result<Vec<u32>, MailError> {
        let id = message_id.trim_matches(['<', '>']);
        if id.is_empty() || id.contains(['"', '\\', '\r', '\n']) {
            return Ok(Vec::new());
        }
        self.select(folder).await?;
        let found = self
            .session
            .uid_search(format!("HEADER Message-ID \"<{id}>\""))
            .await?;
        Ok(found.into_iter().collect())
    }

    pub async fn transfer(
        &mut self,
        from: &str,
        uid: u32,
        to: &str,
        copy: bool,
    ) -> Result<(), MailError> {
        self.select(from).await?;
        if copy {
            self.session.uid_copy(uid.to_string(), to).await?;
            return Ok(());
        }
        let (has_move, has_uidplus) = match self.capabilities {
            Some(known) => known,
            None => {
                let capabilities = self.session.capabilities().await?;
                let known = (
                    capabilities.has_str("MOVE"),
                    capabilities.has_str("UIDPLUS"),
                );
                self.capabilities = Some(known);
                known
            }
        };
        if has_move {
            self.session.uid_mv(uid.to_string(), to).await?;
        } else if has_uidplus {
            self.session.uid_copy(uid.to_string(), to).await?;
            self.session
                .uid_store(uid.to_string(), "+FLAGS.SILENT (\\Deleted)")
                .await?
                .try_collect::<Vec<_>>()
                .await?;
            self.session
                .uid_expunge(uid.to_string())
                .await?
                .try_collect::<Vec<_>>()
                .await?;
        } else {
            return Err(MailError::Unsupported(
                "the server supports neither MOVE nor UIDPLUS".into(),
            ));
        }
        Ok(())
    }

    pub async fn set_flag(
        &mut self,
        folder: &str,
        uid: u32,
        flag: MailFlag,
        on: bool,
    ) -> Result<(), MailError> {
        self.select(folder).await?;
        let name = match flag {
            MailFlag::Seen => "\\Seen",
            MailFlag::Flagged => "\\Flagged",
            MailFlag::Answered => "\\Answered",
        };
        let sign = if on { '+' } else { '-' };
        self.session
            .uid_store(uid.to_string(), format!("{sign}FLAGS.SILENT ({name})"))
            .await?
            .try_collect::<Vec<_>>()
            .await?;
        Ok(())
    }
}

/// Stores a message in a folder (a sent copy in Sent, for example), marked read.
pub async fn append_message(
    session: &mut ImapSession,
    folder: &str,
    raw: &[u8],
) -> Result<(), MailError> {
    session.append(folder, Some("(\\Seen)"), None, raw).await?;
    Ok(())
}

/// Stores a draft in the Drafts folder, read and flagged \\Draft as other mail apps do.
pub async fn append_draft(
    session: &mut ImapSession,
    folder: &str,
    raw: &[u8],
) -> Result<(), MailError> {
    session
        .append(folder, Some("(\\Seen \\Draft)"), None, raw)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    /// Gmail with its folders in French: names are localized, attributes are not.
    const GMAIL_LIST: &str = "* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n\
* LIST (\\HasChildren \\Noselect) \"/\" \"[Gmail]\"\r\n\
* LIST (\\All \\HasNoChildren) \"/\" \"[Gmail]/Tous les messages\"\r\n\
* LIST (\\HasNoChildren \\Sent) \"/\" \"[Gmail]/Messages envoy&AOk-s\"\r\n\
* LIST (\\HasNoChildren \\Trash) \"/\" \"[Gmail]/Corbeille\"\r\n\
* LIST (\\Drafts \\HasNoChildren) \"/\" \"[Gmail]/Brouillons\"\r\n";

    /// Answers LOGIN, AUTHENTICATE XOAUTH2 (accepting only `token`) and LIST like Gmail.
    type CommandLog = std::sync::Arc<std::sync::Mutex<Vec<String>>>;

    async fn fake_gmail<S>(stream: S, token: &'static str, log: CommandLog)
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    {
        use base64::Engine;
        let (reader, mut writer) = tokio::io::split(stream);
        let mut lines = BufReader::new(reader).lines();
        writer.write_all(b"* OK Gimap ready\r\n").await.unwrap();
        while let Ok(Some(line)) = lines.next_line().await {
            let (tag, command) = line.split_once(' ').unwrap_or((&line, ""));
            log.lock().unwrap().push(command.to_owned());
            let reply = if command.starts_with("AUTHENTICATE XOAUTH2") {
                writer.write_all(b"+ \r\n").await.unwrap();
                let sent = lines.next_line().await.unwrap().unwrap_or_default();
                let decoded = base64::engine::general_purpose::STANDARD
                    .decode(sent.trim())
                    .unwrap_or_default();
                if decoded == xoauth2_payload("me@gmail.com", token).as_bytes() {
                    format!("{tag} OK me@gmail.com authenticated (Success)")
                } else {
                    // Gmail's error challenge; the client must answer with an empty line.
                    writer
                        .write_all(b"+ eyJzdGF0dXMiOiI0MDAifQ==\r\n")
                        .await
                        .unwrap();
                    let empty = lines.next_line().await.unwrap().unwrap_or_default();
                    assert!(empty.trim().is_empty(), "the token must not be resent");
                    format!("{tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)")
                }
            } else {
                let untagged: String = if command.starts_with("LIST") {
                    GMAIL_LIST.into()
                } else if command.starts_with("CAPABILITY") {
                    "* CAPABILITY IMAP4rev1 X-GM-EXT-1 MOVE UIDPLUS\r\n".into()
                } else if command.starts_with("SELECT") {
                    "* 1 EXISTS\r\n* OK [UIDVALIDITY 42] valid\r\n".into()
                } else if command.starts_with("UID FETCH") && command.contains("X-GM-LABELS") {
                    "* 1 FETCH (UID 7 FLAGS (\\Seen \\Flagged) RFC822.SIZE 120 \
                     X-GM-LABELS (\"\\\\Inbox\" Clients \"Perso/Famille\"))\r\n"
                        .into()
                } else if command.starts_with("UID SEARCH")
                    && command.contains("category:promotions")
                {
                    "* SEARCH 7\r\n".into()
                } else {
                    String::new()
                };
                writer.write_all(untagged.as_bytes()).await.unwrap();
                format!("{tag} OK done")
            };
            writer
                .write_all(format!("{reply}\r\n").as_bytes())
                .await
                .unwrap();
        }
    }

    async fn fake_gmail_on_port(token: &'static str) -> (u16, CommandLog) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let log = CommandLog::default();
        let shared = log.clone();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            fake_gmail(stream, token, shared).await;
        });
        (port, log)
    }

    fn google(port: u16, token: &str) -> ServerConfig {
        ServerConfig {
            host: "127.0.0.1".into(),
            port,
            security: Security::Plain,
            username: "me@gmail.com".into(),
            credential: Credential::OAuth2(token.into()),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_server_times_out() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let _accepted = tokio::spawn(async move { listener.accept().await });
        let failed = connect(&google(port, "ya29.good")).await.unwrap_err();
        assert!(
            matches!(&failed, MailError::Connect { source, .. } if source.kind() == std::io::ErrorKind::TimedOut),
            "{failed:?}"
        );
        assert!(!failed.is_refused());
    }

    #[tokio::test]
    async fn signs_in_with_an_oauth_token() {
        let (port, _) = fake_gmail_on_port("ya29.good").await;
        let mut session = connect(&google(port, "ya29.good")).await.unwrap();
        let folders = find_folders(&mut session).await.unwrap();
        assert_eq!(folders[0].role, Some(FolderRole::Inbox));
    }

    #[tokio::test]
    async fn reads_gmail_stars_labels_and_categories() {
        let (port, _) = fake_gmail_on_port("ya29.good").await;
        let mut session = connect(&google(port, "ya29.good")).await.unwrap();
        assert!(features(&mut session).await.unwrap().gmail);
        let gmail = Features {
            gmail: true,
            ..Features::default()
        };
        let listing = list_changes(
            &mut session,
            "INBOX",
            &FolderState::default(),
            1,
            &gmail,
            u32::MAX,
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(listing.state.uid_validity, 42);
        assert_eq!(
            listing.messages,
            vec![RemoteMessage {
                uid: 7,
                seen: true,
                flagged: true,
                size: 120,
                labels: Some(vec![
                    "\\Inbox".into(),
                    "Clients".into(),
                    "Perso/Famille".into()
                ]),
            }]
        );
        let noise = gmail_noise(&mut session, "INBOX", &[7, 8]).await.unwrap();
        assert_eq!(noise, std::collections::HashSet::from([7]));
    }

    #[test]
    fn decodes_accented_gmail_labels() {
        assert_eq!(
            decode_modified_utf7("Messages envoy&AOk-s"),
            "Messages envoyés"
        );
        assert_eq!(decode_modified_utf7("R&AOk-sum&AOk-"), "Résumé");
        assert_eq!(decode_modified_utf7("A&-B"), "A&B");
        assert_eq!(decode_modified_utf7("Clients"), "Clients");
        assert_eq!(decode_modified_utf7("bad&zz"), "bad&zz");
    }

    #[test]
    fn french_folder_names_match_once_decoded() {
        let listed: Vec<Listed> = ["INBOX", "Envoy&AOk-s", "Courrier ind&AOk-sirable"]
            .into_iter()
            .map(|name| Listed {
                name: name.to_owned(),
                delimiter: None,
                attributes: Vec::new(),
            })
            .collect();
        assert_eq!(folder_named(&listed, SENT_NAMES), Some("Envoy&AOk-s"));
        assert_eq!(
            folder_named(&listed, JUNK_NAMES),
            Some("Courrier ind&AOk-sirable")
        );
        assert_eq!(folder_named(&listed, TRASH_NAMES), None);
    }

    #[tokio::test]
    async fn on_gmail_trash_moves_and_unarchive_only_copies() {
        let (port, log) = fake_gmail_on_port("ya29.good").await;
        let mut session = connect(&google(port, "ya29.good")).await.unwrap();
        transfer(
            &mut session,
            "INBOX",
            7,
            "[Gmail]/Trash",
            gmail_copies(Some("inbox")),
        )
        .await
        .unwrap();
        transfer(
            &mut session,
            "[Gmail]/All Mail",
            8,
            "INBOX",
            gmail_copies(Some("archive")),
        )
        .await
        .unwrap();
        let commands = log.lock().unwrap().clone();
        assert!(commands
            .iter()
            .any(|c| c.starts_with("UID MOVE 7 \"[Gmail]/Trash\"")));
        assert!(commands
            .iter()
            .any(|c| c.starts_with("UID COPY 8 \"INBOX\"")));
        assert!(
            commands.iter().all(|c| !c.contains("EXPUNGE")),
            "{commands:?}"
        );
    }

    #[tokio::test]
    async fn a_refused_token_fails_cleanly_instead_of_hanging() {
        let (port, _) = fake_gmail_on_port("ya29.good").await;
        let attempt = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            connect(&google(port, "ya29.expired")),
        )
        .await
        .expect("must not hang");
        assert!(matches!(attempt, Err(MailError::Login(_))));
    }

    #[tokio::test]
    async fn finds_localized_gmail_folders_by_attribute() {
        let (client_side, server_side) = tokio::io::duplex(16 * 1024);
        tokio::spawn(fake_gmail(server_side, "unused", CommandLog::default()));
        let stream: Box<dyn Io> = Box::new(client_side);
        let mut client = async_imap::Client::new(stream);
        client.read_response().await.unwrap();
        let mut session = client
            .login("me@gmail.com", "app-password")
            .await
            .map_err(|(e, _)| e)
            .unwrap();
        let folders = find_folders(&mut session).await.unwrap();
        let roles: Vec<(&str, &str, Option<FolderRole>, bool)> = folders
            .iter()
            .map(|f| (f.name.as_str(), f.display.as_str(), f.role, f.selectable))
            .collect();
        assert_eq!(
            roles,
            [
                ("INBOX", "INBOX", Some(FolderRole::Inbox), true),
                ("[Gmail]", "[Gmail]", None, false),
                (
                    "[Gmail]/Tous les messages",
                    "[Gmail]/Tous les messages",
                    Some(FolderRole::Archive),
                    true
                ),
                (
                    "[Gmail]/Messages envoy&AOk-s",
                    "[Gmail]/Messages envoyés",
                    Some(FolderRole::Sent),
                    true
                ),
                (
                    "[Gmail]/Corbeille",
                    "[Gmail]/Corbeille",
                    Some(FolderRole::Trash),
                    true
                ),
                (
                    "[Gmail]/Brouillons",
                    "[Gmail]/Brouillons",
                    Some(FolderRole::Drafts),
                    true
                ),
            ]
        );
    }

    fn message(uid: u32, size: u32) -> RemoteMessage {
        RemoteMessage {
            uid,
            seen: false,
            flagged: false,
            size,
            labels: None,
        }
    }

    #[test]
    fn batches_stay_small() {
        let many: Vec<RemoteMessage> = (1..=60).map(|uid| message(uid, 1000)).collect();
        let sizes: Vec<usize> = batches(&many).iter().map(Vec::len).collect();
        assert_eq!(sizes, vec![25, 25, 10]);

        let heavy = [
            message(1, 9_000_000),
            message(2, 9_000_000),
            message(3, 500_000_000),
            message(4, 1_000_000),
        ];
        let sizes: Vec<usize> = batches(&heavy).iter().map(Vec::len).collect();
        // Two 9 MB messages never share a batch; an oversized one counts as the 10 MB cap.
        assert_eq!(sizes, vec![1, 1, 2]);
        assert!(batches(&[]).is_empty());
    }
}
