//! Server settings from an address: a table of common providers, and the Thunderbird ISPDB
//! format (one HTTPS GET to `autoconfig.thunderbird.net`, done by the app) for the rest.

use quick_xml::events::Event;
use quick_xml::Reader;

use crate::Security;

/// Mozilla's database of provider settings; append the domain.
pub const ISPDB: &str = "https://autoconfig.thunderbird.net/v1.1/";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Server {
    pub host: String,
    pub port: u16,
    pub security: Security,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Servers {
    pub imap: Server,
    pub smtp: Server,
}

/// iCloud Mail: Apple's documented settings (IMAP user: the name part, SMTP user: the address).
pub fn icloud() -> Servers {
    servers(
        ("imap.mail.me.com", 993, Security::Tls),
        ("smtp.mail.me.com", 587, Security::StartTls),
    )
}

fn servers(imap: (&str, u16, Security), smtp: (&str, u16, Security)) -> Servers {
    Servers {
        imap: Server {
            host: imap.0.into(),
            port: imap.1,
            security: imap.2,
        },
        smtp: Server {
            host: smtp.0.into(),
            port: smtp.1,
            security: smtp.2,
        },
    }
}

/// The domain of an address, lowercase.
pub fn domain(email: &str) -> Option<String> {
    let (_, domain) = email.trim().rsplit_once('@')?;
    (!domain.is_empty() && domain.contains('.')).then(|| domain.to_lowercase())
}

pub fn is_icloud(email: &str) -> bool {
    matches!(
        domain(email).as_deref(),
        Some("icloud.com" | "me.com" | "mac.com")
    )
}

/// Settings of well-known providers that accept a password (or an app password) over IMAP.
pub fn known(email: &str) -> Option<Servers> {
    use Security::{StartTls, Tls};
    let found = match domain(email)?.as_str() {
        "gmail.com" | "googlemail.com" => {
            servers(("imap.gmail.com", 993, Tls), ("smtp.gmail.com", 465, Tls))
        }
        "icloud.com" | "me.com" | "mac.com" => icloud(),
        "fastmail.com" | "fastmail.fm" => servers(
            ("imap.fastmail.com", 993, Tls),
            ("smtp.fastmail.com", 465, Tls),
        ),
        "yahoo.com" | "yahoo.fr" | "ymail.com" => servers(
            ("imap.mail.yahoo.com", 993, Tls),
            ("smtp.mail.yahoo.com", 465, Tls),
        ),
        "outlook.com" | "hotmail.com" | "live.com" | "office365.com" => servers(
            ("outlook.office365.com", 993, Tls),
            ("smtp-mail.outlook.com", 587, StartTls),
        ),
        "aol.com" => servers(("imap.aol.com", 993, Tls), ("smtp.aol.com", 465, Tls)),
        "zoho.com" | "zohomail.com" => {
            servers(("imap.zoho.com", 993, Tls), ("smtp.zoho.com", 465, Tls))
        }
        "ik.me" | "etik.com" | "ikmail.com" | "infomaniak.com" => servers(
            ("mail.infomaniak.com", 993, Tls),
            ("mail.infomaniak.com", 465, Tls),
        ),
        "gmx.net" | "gmx.de" | "gmx.ch" | "gmx.at" | "gmx.com" | "gmx.fr" => {
            servers(("imap.gmx.net", 993, Tls), ("mail.gmx.net", 587, StartTls))
        }
        "web.de" => servers(("imap.web.de", 993, Tls), ("smtp.web.de", 587, StartTls)),
        "posteo.de" | "posteo.net" => servers(("posteo.de", 993, Tls), ("posteo.de", 465, Tls)),
        "mailbox.org" => servers(
            ("imap.mailbox.org", 993, Tls),
            ("smtp.mailbox.org", 465, Tls),
        ),
        "orange.fr" | "wanadoo.fr" => {
            servers(("imap.orange.fr", 993, Tls), ("smtp.orange.fr", 465, Tls))
        }
        "free.fr" => servers(("imap.free.fr", 993, Tls), ("smtp.free.fr", 465, Tls)),
        "laposte.net" => servers(
            ("imap.laposte.net", 993, Tls),
            ("smtp.laposte.net", 465, Tls),
        ),
        "bluewin.ch" => servers(
            ("imap.bluewin.ch", 993, Tls),
            ("smtpauths.bluewin.ch", 465, Tls),
        ),
        _ => return None,
    };
    Some(found)
}

#[derive(Default)]
struct Entry {
    kind: String,
    host: String,
    port: String,
    socket: String,
}

impl Entry {
    /// Only encrypted servers: plain text is never offered for a remote host.
    fn server(&self) -> Option<Server> {
        let security = match self.socket.to_ascii_uppercase().as_str() {
            "SSL" => Security::Tls,
            "STARTTLS" => Security::StartTls,
            _ => return None,
        };
        Some(Server {
            host: self.host.trim().to_lowercase(),
            port: self.port.trim().parse().ok()?,
            security,
        })
    }
}

/// The first IMAP and SMTP servers of an ISPDB `clientConfig` document that use encryption.
// shortcut: usernames are taken to be the full address (ISPDB's %EMAILLOCALPART% is ignored); add a username hint if a provider needs it.
pub fn parse_ispdb(xml: &str) -> Option<Servers> {
    let mut reader = Reader::from_str(xml);
    let mut entries: Vec<Entry> = Vec::new();
    let mut current: Option<Entry> = None;
    let mut field = String::new();
    loop {
        match reader.read_event().ok()? {
            Event::Start(start) => {
                let name = start.local_name().as_ref().to_owned();
                if name == "incomingServer" || name == "outgoingServer" {
                    let kind = start
                        .attributes()
                        .flatten()
                        .find(|attribute| attribute.key.local_name().as_ref() == "type")
                        .map(|attribute| attribute.value.as_ref().to_owned())
                        .unwrap_or_default();
                    current = Some(Entry {
                        kind,
                        ..Entry::default()
                    });
                }
                field = name;
            }
            Event::Text(text) => {
                if let Some(entry) = current.as_mut() {
                    let value = text.xml10_content().into_owned();
                    match field.as_str() {
                        "hostname" => entry.host = value,
                        "port" => entry.port = value,
                        "socketType" => entry.socket = value,
                        _ => {}
                    }
                }
            }
            Event::End(end) => {
                let name = end.local_name().as_ref().to_owned();
                if name == "incomingServer" || name == "outgoingServer" {
                    entries.extend(current.take());
                }
                field.clear();
            }
            Event::Eof => break,
            _ => {}
        }
    }
    let pick = |kind: &str| {
        entries
            .iter()
            .filter(|entry| entry.kind == kind)
            .find_map(Entry::server)
    };
    Some(Servers {
        imap: pick("imap")?,
        smtp: pick("smtp")?,
    })
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    #[test]
    fn known_providers_and_icloud_aliases() {
        assert_eq!(known("Me@iCloud.com"), Some(icloud()));
        assert_eq!(known("a@me.com").unwrap().smtp.port, 587);
        assert_eq!(known("a@gmx.de").unwrap().smtp.security, Security::StartTls);
        let outlook = known("a@Outlook.com").unwrap();
        assert_eq!(outlook.imap.host, "outlook.office365.com");
        assert_eq!(outlook.smtp.security, Security::StartTls);
        assert_eq!(known("a@unknown.example"), None);
        assert_eq!(known("not an address"), None);
        assert!(is_icloud("x@mac.com"));
        assert!(!is_icloud("x@gmail.com"));
    }

    #[test]
    fn ispdb_skips_pop_and_plain_text() {
        let xml = r#"<?xml version="1.0"?>
<clientConfig version="1.1"><emailProvider id="example.org">
  <domain>example.org</domain>
  <incomingServer type="pop3"><hostname>pop.example.org</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
  <incomingServer type="imap"><hostname>plain.example.org</hostname><port>143</port><socketType>plain</socketType></incomingServer>
  <incomingServer type="imap"><hostname>IMAP.example.org</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username></incomingServer>
  <outgoingServer type="smtp"><hostname>smtp.example.org</hostname><port>587</port><socketType>STARTTLS</socketType></outgoingServer>
</emailProvider></clientConfig>"#;
        let found = parse_ispdb(xml).unwrap();
        assert_eq!(
            found.imap,
            Server {
                host: "imap.example.org".into(),
                port: 993,
                security: Security::Tls
            }
        );
        assert_eq!(found.smtp.security, Security::StartTls);
        assert_eq!(parse_ispdb("<clientConfig/>"), None);
        assert_eq!(parse_ispdb("not xml <"), None);
    }
}
