use std::fmt::Debug;
use std::sync::Arc;

use async_imap::types::{Flag, NameAttribute};
use futures::TryStreamExt;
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

/// The folders Orbit uses, as the server names them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folders {
    pub inbox: String,
    pub sent: Option<String>,
    pub archive: Option<String>,
    pub trash: Option<String>,
    pub drafts: Option<String>,
}

const SENT_NAMES: &[&str] = &[
    "Sent",
    "Sent Items",
    "Sent Messages",
    "INBOX.Sent",
    "Envoyés",
    "[Gmail]/Sent Mail",
];
const ARCHIVE_NAMES: &[&str] = &["Archive", "Archives", "INBOX.Archive", "[Gmail]/All Mail"];
const TRASH_NAMES: &[&str] = &[
    "Trash",
    "Deleted Items",
    "Deleted Messages",
    "INBOX.Trash",
    "Corbeille",
    "[Gmail]/Trash",
];
const DRAFTS_NAMES: &[&str] = &["Drafts", "INBOX.Drafts", "Brouillons", "[Gmail]/Drafts"];

/// Finds special folders by their RFC 6154 attribute, else by common names.
pub async fn find_folders(session: &mut ImapSession) -> Result<Folders, MailError> {
    let names: Vec<(String, Vec<String>)> = session
        .list(Some(""), Some("*"))
        .await?
        .map_ok(|name| {
            let attributes = name
                .attributes()
                .iter()
                .map(|attribute| match attribute {
                    NameAttribute::Sent => "sent".to_owned(),
                    NameAttribute::Archive => "archive".to_owned(),
                    NameAttribute::All => "all".to_owned(),
                    NameAttribute::Trash => "trash".to_owned(),
                    NameAttribute::Drafts => "drafts".to_owned(),
                    other => format!("{other:?}").to_ascii_lowercase(),
                })
                .collect();
            (name.name().to_owned(), attributes)
        })
        .try_collect()
        .await?;
    let by_attribute = |attribute: &str| {
        names
            .iter()
            .find(|(_, attributes)| attributes.iter().any(|a| a == attribute))
            .map(|(name, _)| name.clone())
    };
    let by_name = |candidates: &[&str]| {
        candidates.iter().find_map(|candidate| {
            names
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(candidate))
                .map(|(name, _)| name.clone())
        })
    };
    Ok(Folders {
        inbox: by_name(&["INBOX"]).unwrap_or_else(|| "INBOX".to_owned()),
        sent: by_attribute("sent").or_else(|| by_name(SENT_NAMES)),
        archive: by_attribute("archive")
            .or_else(|| by_attribute("all"))
            .or_else(|| by_name(ARCHIVE_NAMES)),
        trash: by_attribute("trash").or_else(|| by_name(TRASH_NAMES)),
        drafts: by_attribute("drafts").or_else(|| by_name(DRAFTS_NAMES)),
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

/// Gmail announces its extensions (labels, categories): everything Gmail-specific is gated on it.
pub async fn is_gmail(session: &mut ImapSession) -> Result<bool, MailError> {
    Ok(session.capabilities().await?.has_str("X-GM-EXT-1"))
}

/// Every message of `folder` with a UID of at least `from_uid`: flags and size only, so it is
/// cheap enough to run on each sync to notice mail read, moved or deleted from another device.
/// Also returns the folder's UIDVALIDITY: when it changes, earlier UIDs mean nothing anymore.
pub async fn list_messages(
    session: &mut ImapSession,
    folder: &str,
    from_uid: u32,
    gmail: bool,
) -> Result<(u32, Vec<RemoteMessage>), MailError> {
    let mailbox = session.select(folder).await?;
    let validity = mailbox.uid_validity.unwrap_or(0);
    if mailbox.exists == 0 {
        return Ok((validity, Vec::new()));
    }
    let mut messages: Vec<RemoteMessage> = session
        .uid_fetch(
            format!("{}:*", from_uid.max(1)),
            if gmail {
                "(UID FLAGS RFC822.SIZE X-GM-LABELS)"
            } else {
                "(UID FLAGS RFC822.SIZE)"
            },
        )
        .await?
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
    // "N:*" always includes the newest message, even when its UID is below N.
    messages.retain(|message| message.uid >= from_uid);
    messages.sort_by_key(|message| message.uid);
    Ok((validity, messages))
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

const MESSAGE_ID_BATCH: usize = 500;

/// The Message-ID of each of `uids` in `folder` (headers only, nothing marked read), to find
/// stored messages again after the server renumbered the folder. Messages without one are left out.
pub async fn message_ids(
    session: &mut ImapSession,
    folder: &str,
    uids: &[u32],
) -> Result<Vec<(u32, String)>, MailError> {
    session.select(folder).await?;
    let mut found = Vec::with_capacity(uids.len());
    for chunk in uids.chunks(MESSAGE_ID_BATCH) {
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
    let id = message_id.trim_matches(['<', '>']);
    if id.is_empty() || id.contains(['"', '\\', '\r', '\n']) {
        return Ok(None);
    }
    session.select(folder).await?;
    let found = session
        .uid_search(format!("HEADER Message-ID \"<{id}>\""))
        .await?;
    Ok(found.into_iter().max())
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
    session.select(from).await?;
    let capabilities = session.capabilities().await?;
    if capabilities.has_str("MOVE") {
        session.uid_mv(uid.to_string(), to).await?;
    } else if capabilities.has_str("UIDPLUS") {
        session.uid_copy(uid.to_string(), to).await?;
        session
            .uid_store(uid.to_string(), "+FLAGS.SILENT (\\Deleted)")
            .await?
            .try_collect::<Vec<_>>()
            .await?;
        session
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

/// Puts an archived message back in the inbox. On Gmail, folders are labels and taking a
/// message out of "All Mail" can delete it: there, copying to INBOX just adds the label back.
pub async fn restore_to_inbox(
    session: &mut ImapSession,
    from: &str,
    uid: u32,
    inbox: &str,
) -> Result<(), MailError> {
    session.select(from).await?;
    if session.capabilities().await?.has_str("X-GM-EXT-1") {
        session.uid_copy(uid.to_string(), inbox).await?;
        Ok(())
    } else {
        move_message(session, from, uid, inbox).await
    }
}

/// Sends one message to the trash. On Gmail, copying to the Trash folder is what trashes it;
/// removing it from "All Mail" ourselves could delete it for good.
pub async fn trash_message(
    session: &mut ImapSession,
    from: &str,
    uid: u32,
    trash: &str,
) -> Result<(), MailError> {
    session.select(from).await?;
    if session.capabilities().await?.has_str("X-GM-EXT-1") {
        session.uid_copy(uid.to_string(), trash).await?;
        Ok(())
    } else {
        move_message(session, from, uid, trash).await
    }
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

/// Stars or unstars one message.
pub async fn set_flagged(
    session: &mut ImapSession,
    folder: &str,
    uid: u32,
    flagged: bool,
) -> Result<(), MailError> {
    session.select(folder).await?;
    let change = if flagged {
        "+FLAGS.SILENT (\\Flagged)"
    } else {
        "-FLAGS.SILENT (\\Flagged)"
    };
    session
        .uid_store(uid.to_string(), change)
        .await?
        .try_collect::<Vec<_>>()
        .await?;
    Ok(())
}

pub async fn set_seen(
    session: &mut ImapSession,
    folder: &str,
    uid: u32,
    seen: bool,
) -> Result<(), MailError> {
    session.select(folder).await?;
    let change = if seen {
        "+FLAGS.SILENT (\\Seen)"
    } else {
        "-FLAGS.SILENT (\\Seen)"
    };
    session
        .uid_store(uid.to_string(), change)
        .await?
        .try_collect::<Vec<_>>()
        .await?;
    Ok(())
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

    #[tokio::test]
    async fn signs_in_with_an_oauth_token() {
        let (port, _) = fake_gmail_on_port("ya29.good").await;
        let mut session = connect(&google(port, "ya29.good")).await.unwrap();
        assert_eq!(find_folders(&mut session).await.unwrap().inbox, "INBOX");
    }

    #[tokio::test]
    async fn reads_gmail_stars_labels_and_categories() {
        let (port, _) = fake_gmail_on_port("ya29.good").await;
        let mut session = connect(&google(port, "ya29.good")).await.unwrap();
        assert!(is_gmail(&mut session).await.unwrap());
        let (validity, listed) = list_messages(&mut session, "INBOX", 1, true).await.unwrap();
        assert_eq!(validity, 42);
        assert_eq!(
            listed,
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

    #[tokio::test]
    async fn on_gmail_trash_and_unarchive_only_copy() {
        let (port, log) = fake_gmail_on_port("ya29.good").await;
        let mut session = connect(&google(port, "ya29.good")).await.unwrap();
        trash_message(&mut session, "INBOX", 7, "[Gmail]/Trash")
            .await
            .unwrap();
        restore_to_inbox(&mut session, "[Gmail]/All Mail", 7, "INBOX")
            .await
            .unwrap();
        set_flagged(&mut session, "INBOX", 7, true).await.unwrap();
        let commands = log.lock().unwrap().clone();
        assert_eq!(
            commands
                .iter()
                .filter(|c| c.starts_with("UID COPY 7"))
                .count(),
            2
        );
        assert!(commands
            .iter()
            .any(|c| c.starts_with("UID STORE 7 +FLAGS.SILENT (\\Flagged)")));
        for forbidden in ["MOVE", "EXPUNGE", "Deleted"] {
            assert!(
                commands.iter().all(|c| !c.contains(forbidden)),
                "{forbidden} sent to Gmail: {commands:?}"
            );
        }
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
        assert_eq!(
            folders,
            Folders {
                inbox: "INBOX".into(),
                sent: Some("[Gmail]/Messages envoy&AOk-s".into()),
                archive: Some("[Gmail]/Tous les messages".into()),
                trash: Some("[Gmail]/Corbeille".into()),
                drafts: Some("[Gmail]/Brouillons".into()),
            }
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
