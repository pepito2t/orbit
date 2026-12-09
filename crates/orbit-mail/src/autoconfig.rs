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
    /// The IMAP login when it is not the full address.
    pub username: Option<String>,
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
        username: None,
    }
}

/// The domain of an address, lowercase.
pub fn domain(email: &str) -> Option<String> {
    let (_, domain) = email.trim().rsplit_once('@')?;
    (!domain.is_empty() && domain.contains('.')).then(|| domain.to_lowercase())
}

pub const ICLOUD_DOMAINS: [&str; 3] = ["icloud.com", "me.com", "mac.com"];

pub fn is_icloud(email: &str) -> bool {
    domain(email).is_some_and(|domain| ICLOUD_DOMAINS.contains(&domain.as_str()))
}

/// The ISPDB address for this address's domain; `None` when the domain is not a plain
/// hostname (only `a-z`, `0-9`, `-`, non-empty labels), so nothing odd reaches the URL.
pub fn ispdb_url(email: &str) -> Option<String> {
    let domain = domain(email)?;
    let plain = domain.split('.').all(|label| {
        !label.is_empty()
            && label
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    });
    plain.then(|| format!("{ISPDB}{domain}"))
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
    username: String,
    /// Signs in with a password (some servers take only OAuth2).
    password: bool,
}

/// Fills ISPDB's `%EMAILADDRESS%`, `%EMAILLOCALPART%` and `%EMAILDOMAIN%` placeholders.
fn expand(template: &str, email: &str) -> String {
    let email = email.trim().to_lowercase();
    let (local, domain) = email.rsplit_once('@').unwrap_or((&email, ""));
    template
        .trim()
        .replace("%EMAILADDRESS%", &email)
        .replace("%EMAILLOCALPART%", local)
        .replace("%EMAILDOMAIN%", domain)
}

impl Entry {
    /// Only encrypted servers: plain text is never offered for a remote host. A host with a
    /// placeholder left after expansion is skipped rather than guessed.
    fn server(&self, email: &str) -> Option<Server> {
        let security = match self.socket.to_ascii_uppercase().as_str() {
            "SSL" => Security::Tls,
            "STARTTLS" => Security::StartTls,
            _ => return None,
        };
        let host = expand(&self.host, email).to_lowercase();
        if host.is_empty() || host.contains('%') {
            return None;
        }
        Some(Server {
            host,
            port: self.port.trim().parse().ok()?,
            security,
        })
    }
}

/// The first IMAP and SMTP servers of an ISPDB `clientConfig` document that use encryption,
/// for this address, with the IMAP login when it is only the name part.
pub fn parse_ispdb(xml: &str, email: &str) -> Option<Servers> {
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
                        "username" => entry.username = value,
                        "authentication" => entry.password |= value.trim().starts_with("password-"),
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
            .filter(|entry| entry.kind == kind && entry.password)
            // IMAP is opened with implicit TLS only (see `imap::connect`).
            .filter(|entry| kind != "imap" || entry.socket.eq_ignore_ascii_case("SSL"))
            .find_map(|entry| Some((entry.server(email)?, entry)))
    };
    let (imap, imap_entry) = pick("imap")?;
    let (smtp, _) = pick("smtp")?;
    let username = (imap_entry.username.trim() == "%EMAILLOCALPART%")
        .then(|| expand(&imap_entry.username, email));
    Some(Servers {
        imap,
        smtp,
        username,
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
  <incomingServer type="pop3"><hostname>pop.example.org</hostname><port>995</port><socketType>SSL</socketType><authentication>password-cleartext</authentication></incomingServer>
  <incomingServer type="imap"><hostname>plain.example.org</hostname><port>143</port><socketType>plain</socketType><authentication>password-cleartext</authentication></incomingServer>
  <incomingServer type="imap"><hostname>IMAP.example.org</hostname><port>993</port><socketType>SSL</socketType><authentication>password-cleartext</authentication><username>%EMAILADDRESS%</username></incomingServer>
  <outgoingServer type="smtp"><hostname>smtp.example.org</hostname><port>587</port><socketType>STARTTLS</socketType><authentication>password-cleartext</authentication></outgoingServer>
</emailProvider></clientConfig>"#;
        let found = parse_ispdb(xml, "me@example.org").unwrap();
        assert_eq!(
            found.imap,
            Server {
                host: "imap.example.org".into(),
                port: 993,
                security: Security::Tls
            }
        );
        assert_eq!(found.smtp.security, Security::StartTls);
        assert_eq!(
            found.username, None,
            "the full address is the default login"
        );
        assert_eq!(parse_ispdb("<clientConfig/>", "me@example.org"), None);
        assert_eq!(parse_ispdb("not xml <", "me@example.org"), None);
    }

    fn ispdb(imap_host: &str, username: &str) -> String {
        format!(
            r#"<clientConfig><emailProvider id="x">
  <incomingServer type="pop3"><hostname>pop.x</hostname><port>995</port><socketType>SSL</socketType><authentication>password-cleartext</authentication><username>%EMAILADDRESS%</username></incomingServer>
  <incomingServer type="imap"><hostname>{imap_host}</hostname><port>993</port><socketType>SSL</socketType><authentication>password-cleartext</authentication><username>{username}</username></incomingServer>
  <outgoingServer type="smtp"><hostname>smtp.%EMAILDOMAIN%</hostname><port>465</port><socketType>SSL</socketType><authentication>password-cleartext</authentication></outgoingServer>
</emailProvider></clientConfig>"#
        )
    }

    #[test]
    fn ispdb_placeholders_are_filled_from_the_address() {
        let found = parse_ispdb(
            &ispdb("imap.%EMAILDOMAIN%", "%EMAILADDRESS%"),
            "Me@Corp.Example",
        )
        .unwrap();
        assert_eq!(found.imap.host, "imap.corp.example");
        assert_eq!(found.smtp.host, "smtp.corp.example");
        assert_eq!(found.username, None);

        let found = parse_ispdb(
            &ispdb("%EMAILLOCALPART%.mail.example", "%EMAILLOCALPART%"),
            "me@corp.example",
        )
        .unwrap();
        assert_eq!(found.imap.host, "me.mail.example");
        assert_eq!(
            found.username.as_deref(),
            Some("me"),
            "the IMAP entry's login, not POP's"
        );
    }

    #[test]
    fn ispdb_hosts_with_unknown_placeholders_are_not_guessed() {
        assert_eq!(
            parse_ispdb(
                &ispdb("%SERVER%.example", "%EMAILADDRESS%"),
                "me@corp.example"
            ),
            None
        );
    }

    fn ispdb_server(imap: &str, smtp_auth: &str) -> String {
        format!(
            r#"<clientConfig><emailProvider id="x">{imap}
  <outgoingServer type="smtp"><hostname>smtp.x</hostname><port>587</port><socketType>STARTTLS</socketType>{smtp_auth}</outgoingServer>
</emailProvider></clientConfig>"#
        )
    }

    #[test]
    fn ispdb_offers_only_password_servers_with_implicit_tls_for_imap() {
        let oauth_only = ispdb_server(
            r#"<incomingServer type="imap"><hostname>outlook.x</hostname><port>993</port><socketType>SSL</socketType><authentication>OAuth2</authentication></incomingServer>"#,
            "<authentication>OAuth2</authentication>",
        );
        assert_eq!(parse_ispdb(&oauth_only, "me@x.example"), None);

        let starttls_imap = ispdb_server(
            r#"<incomingServer type="imap"><hostname>imap.x</hostname><port>143</port><socketType>STARTTLS</socketType><authentication>password-cleartext</authentication></incomingServer>"#,
            "<authentication>password-cleartext</authentication>",
        );
        assert_eq!(parse_ispdb(&starttls_imap, "me@x.example"), None);

        let either = ispdb_server(
            r#"<incomingServer type="imap"><hostname>imap.x</hostname><port>993</port><socketType>SSL</socketType><authentication>OAuth2</authentication><authentication>password-cleartext</authentication></incomingServer>"#,
            "<authentication>password-encrypted</authentication><authentication>OAuth2</authentication>",
        );
        let found = parse_ispdb(&either, "me@x.example").unwrap();
        assert_eq!(found.imap.host, "imap.x");
        assert_eq!(found.smtp.security, Security::StartTls);
    }

    #[test]
    fn only_plain_domains_reach_the_ispdb_url() {
        assert_eq!(
            ispdb_url("Me@Corp-1.Example").as_deref(),
            Some("https://autoconfig.thunderbird.net/v1.1/corp-1.example")
        );
        for odd in [
            "a@x..y",
            "a@x.com/../y",
            "a@x.com?q",
            "a@x.com#f",
            "a@é.com",
            "a@.x.com",
            "a@x.com.",
        ] {
            assert_eq!(ispdb_url(odd), None, "{odd}");
        }
        assert_eq!(ispdb_url("no-domain@"), None);
    }
}
