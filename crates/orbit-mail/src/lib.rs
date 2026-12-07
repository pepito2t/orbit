//! Email: IMAP sync, SMTP sending, parsing, Signal/Noise classification and threading.
//! No storage here: the app persists what these functions return.

mod classify;
pub mod imap;
mod parse;
mod smtp;
mod thread;

pub use classify::{classify, Category};
pub use imap::{
    append_message, connect, fetch_since, find_folders, move_message, set_seen, FetchedMessage,
    Folders, ImapSession,
};
pub use parse::{parse_message, Address, ParsedMessage};
pub use smtp::{build_message, send, Outgoing};
pub use thread::{normalize_subject, thread_key};

use thiserror::Error;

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

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub security: Security,
    pub username: String,
    pub password: String,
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
    #[error("sending failed: {0}")]
    Smtp(String),
    #[error("no such folder on the server: {0}")]
    MissingFolder(String),
}

pub(crate) fn is_loopback(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]")
}
