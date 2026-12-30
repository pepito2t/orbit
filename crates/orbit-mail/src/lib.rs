//! Email: IMAP sync, SMTP sending, parsing, Signal/Noise classification and threading.
//! No storage here: the app persists what these functions return.

pub mod autoconfig;
mod classify;
#[cfg(any(test, feature = "fake-server"))]
pub mod fake_server;
mod idle;
pub mod imap;
mod parse;
mod search;
mod smtp;
mod thread;

pub use classify::{classify, Category};
pub use idle::{backoff, watch_inbox, InboxEvent, IDLE_RENEW};
pub use imap::{
    append_draft, append_message, batches, connect, delete_messages, features, fetch_attachment,
    fetch_batch, find_by_message_id, find_folders, gmail_copies, gmail_noise, list_changes,
    list_older, list_uids, message_ids, move_message, refetch, set_flag, transfer, uid_validity,
    uids_by_message_id, xoauth2_payload, Actions, Features, FetchedMessage, FolderRole,
    FolderState, ImapSession, Listing, MailFlag, RemoteFolder, RemoteMessage, Removed,
    MAX_MESSAGE_BYTES,
};
pub use lettre::Message;
pub use parse::{attachment_data, parse_message, Address, Attachment, ParsedMessage};
pub use search::{search_folder, SearchIn};
pub use smtp::{
    build_draft, build_invite_reply, build_message, check_smtp, content_type_of, send, Outgoing,
    OutgoingFile, MAX_ATTACHMENTS_BYTES,
};
pub use thread::{normalize_subject, thread_key};

use thiserror::Error;

pub(crate) const CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// How to reach a server. Plain text is refused unless the host is this machine (test servers).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Security {
    /// TLS from the first byte (IMAP 993, SMTP 465).
    Tls,
    /// SMTP submission upgraded with STARTTLS (587).
    StartTls,
    /// No encryption: only for `localhost` / `127.0.0.1` / `::1`.
    Plain,
}

/// How to prove who we are. No `Debug` derive: both variants hold a secret.
#[derive(Clone)]
pub enum Credential {
    Password(String),
    /// A Google access token, sent with XOAUTH2.
    OAuth2(String),
}

impl std::fmt::Debug for Credential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Credential::Password(_) => "Password(<redacted>)",
            Credential::OAuth2(_) => "OAuth2(<redacted>)",
        })
    }
}

#[derive(Clone)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub security: Security,
    pub username: String,
    pub credential: Credential,
}

impl std::fmt::Debug for ServerConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServerConfig")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("security", &self.security)
            .field("username", &self.username)
            .field("credential", &self.credential)
            .finish()
    }
}

#[derive(Debug, Error)]
pub enum MailError {
    #[error("unencrypted connection refused for {0}: only localhost may use plain text")]
    PlainTextRefused(String),
    #[error("cannot connect to {host}:{port}: {source}")]
    Connect {
        host: String,
        port: u16,
        source: std::io::Error,
    },
    #[error("TLS setup failed: {0}")]
    Tls(String),
    #[error("login refused: {0}")]
    Login(String),
    #[error("IMAP error: {0}")]
    Imap(#[from] async_imap::error::Error),
    #[error("cannot build the message: {0}")]
    Build(String),
    #[error("attachments over 25 MB in total")]
    TooLarge,
    #[error("sending failed: {0}")]
    Smtp(String),
    /// The outgoing server refused the login (535): nothing was sent.
    #[error("outgoing login refused: {0}")]
    SmtpLogin(String),
    /// The outgoing server refused this message for good (5xx): trying again changes nothing.
    #[error("message refused: {0}")]
    SmtpRefused(String),
    /// The connection broke once the session was open: the server may have taken the message.
    #[error("sending not confirmed: {0}")]
    SmtpUnconfirmed(String),
    #[error("not supported by this server: {0}")]
    Unsupported(String),
}

impl MailError {
    /// The server answered NO (a folder renamed or gone…): that command failed, the session is fine.
    pub fn is_refused(&self) -> bool {
        matches!(self, MailError::Imap(async_imap::error::Error::No(_)))
    }

    /// Nothing changes by sending again later without the user: refused for good, or maybe gone.
    pub fn ends_sending(&self) -> bool {
        matches!(
            self,
            MailError::SmtpLogin(_)
                | MailError::SmtpRefused(_)
                | MailError::SmtpUnconfirmed(_)
                | MailError::PlainTextRefused(_)
                | MailError::Build(_)
                | MailError::TooLarge
        )
    }
}

pub(crate) fn is_loopback(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_no_answer_counts_as_refused() {
        let no = MailError::Imap(async_imap::error::Error::No("[NONEXISTENT] Unknown".into()));
        assert!(no.is_refused());
        let closed = MailError::Imap(async_imap::error::Error::ConnectionLost);
        assert!(!closed.is_refused());
        assert!(!MailError::Login("refused".into()).is_refused());
    }

    #[test]
    fn debug_output_hides_the_password() {
        let config = ServerConfig {
            host: "imap.example.com".into(),
            port: 993,
            security: Security::Tls,
            username: "me".into(),
            credential: Credential::Password("hunter2".into()),
        };
        assert!(!format!("{config:?}").contains("hunter2"));
        let token = Credential::OAuth2("ya29.secret".into());
        assert!(!format!("{token:?}").contains("ya29"));
    }
}
