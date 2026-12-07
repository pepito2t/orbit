use std::fmt::Debug;
use std::sync::Arc;
use std::time::Duration;

use async_imap::types::NameAttribute;
use futures::TryStreamExt;
use rustls_platform_verifier::BuilderVerifierExt;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_rustls::rustls::{self, ClientConfig};
use tokio_rustls::TlsConnector;

use crate::{is_loopback, MailError, Security, ServerConfig};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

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
    client
        .login(&config.username, &config.password)
        .await
        .map_err(|(error, _client)| MailError::Login(error.to_string()))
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchedMessage {
    pub uid: u32,
    pub seen: bool,
    pub raw: Vec<u8>,
}

/// Messages of `folder` with a UID above `after_uid`, oldest first, without marking them read.
/// Returns the folder's UIDVALIDITY: when it changes, earlier UIDs mean nothing anymore.
pub async fn fetch_since(
    session: &mut ImapSession,
    folder: &str,
    after_uid: u32,
) -> Result<(u32, Vec<FetchedMessage>), MailError> {
    let mailbox = session.select(folder).await?;
    let validity = mailbox.uid_validity.unwrap_or(0);
    if mailbox.exists == 0 {
        return Ok((validity, Vec::new()));
    }
    let range = format!("{}:*", after_uid.saturating_add(1));
    let mut fetched: Vec<FetchedMessage> = session
        .uid_fetch(&range, "(UID FLAGS BODY.PEEK[])")
        .await?
        .try_filter_map(|fetch| async move {
            let Some(uid) = fetch.uid else {
                return Ok(None);
            };
            let seen = fetch
                .flags()
                .any(|flag| matches!(flag, async_imap::types::Flag::Seen));
            Ok(fetch.body().map(|raw| FetchedMessage {
                uid,
                seen,
                raw: raw.to_vec(),
            }))
        })
        .try_collect()
        .await?;
    // "N:*" always returns the newest message, even when its UID is below N.
    fetched.retain(|message| message.uid > after_uid);
    fetched.sort_by_key(|message| message.uid);
    Ok((validity, fetched))
}

/// Moves one message; uses MOVE when the server has it, else copy + delete.
pub async fn move_message(
    session: &mut ImapSession,
    from: &str,
    uid: u32,
    to: &str,
) -> Result<(), MailError> {
    session.select(from).await?;
    let can_move = session.capabilities().await?.has_str("MOVE");
    if can_move {
        session.uid_mv(uid.to_string(), to).await?;
    } else {
        session.uid_copy(uid.to_string(), to).await?;
        session
            .uid_store(uid.to_string(), "+FLAGS.SILENT (\\Deleted)")
            .await?
            .try_collect::<Vec<_>>()
            .await?;
        session.expunge().await?.try_collect::<Vec<_>>().await?;
    }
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
