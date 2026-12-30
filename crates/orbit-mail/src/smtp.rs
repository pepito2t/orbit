use base64::Engine;
use lettre::address::Envelope;
use lettre::message::header::{ContentTransferEncoding, ContentType};
use lettre::message::{Attachment, Body, Mailbox, MessageBuilder, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::parse::Address;
use crate::{is_loopback, Credential, MailError, Security, ServerConfig, CONNECT_TIMEOUT};

/// A message to send. `in_reply_to` / `references` keep a reply in its conversation.
/// `bcc` only reaches the envelope: no header names them.
#[derive(Debug, Clone, Default)]
pub struct Outgoing {
    pub from: Address,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    pub subject: String,
    pub text: String,
    /// The same message with its formatting; `None` sends plain text only. Its `data:`
    /// pictures leave as parts of the message.
    pub html: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub attachments: Vec<OutgoingFile>,
}

/// A file sent with a message.
#[derive(Debug, Clone, Default)]
pub struct OutgoingFile {
    pub name: String,
    pub data: Vec<u8>,
}

/// What most providers accept for a whole message (Gmail: 25 MB).
pub const MAX_ATTACHMENTS_BYTES: usize = 25 * 1024 * 1024;

/// The MIME type of a file, from its extension; unknown ones are sent as plain bytes.
pub fn content_type_of(name: &str) -> &'static str {
    let extension = name
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "heic" => "image/heic",
        "txt" | "log" => "text/plain",
        "md" => "text/markdown",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        "json" => "application/json",
        "xml" => "application/xml",
        "zip" => "application/zip",
        "ics" => "text/calendar",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        _ => "application/octet-stream",
    }
}

fn attachment_part(file: &OutgoingFile) -> Result<SinglePart, MailError> {
    let content_type = ContentType::parse(content_type_of(&file.name))
        .map_err(|error| MailError::Build(error.to_string()))?;
    // Base64 whatever the content: always valid, and what every client expects for files.
    let body = Body::new_with_encoding(file.data.clone(), ContentTransferEncoding::Base64)
        .map_err(|_| MailError::Build(format!("cannot encode {}", file.name)))?;
    Ok(Attachment::new(file.name.clone()).body(body, content_type))
}

fn mailbox(address: &Address) -> Result<Mailbox, MailError> {
    let email = address
        .address
        .parse()
        .map_err(|_| MailError::Build(format!("invalid address: {}", address.address)))?;
    Ok(Mailbox::new(address.name.clone(), email))
}

/// The message and its raw bytes (to keep a copy in the Sent folder).
pub fn build_message(outgoing: &Outgoing) -> Result<(Message, Vec<u8>), MailError> {
    if outgoing.to.is_empty() && outgoing.cc.is_empty() && outgoing.bcc.is_empty() {
        return Err(MailError::Build("no recipient".into()));
    }
    let mut builder = Message::builder()
        .from(mailbox(&outgoing.from)?)
        .message_id(None);
    for to in &outgoing.to {
        builder = builder.to(mailbox(to)?);
    }
    for cc in &outgoing.cc {
        builder = builder.cc(mailbox(cc)?);
    }
    // lettre puts Bcc in the envelope and drops the header when it builds the message.
    for bcc in &outgoing.bcc {
        builder = builder.bcc(mailbox(bcc)?);
    }
    let message = with_content(builder, outgoing)?;
    let raw = message.formatted();
    Ok((message, raw))
}

/// A draft as the Drafts folder keeps it: never sent, so recipients may be missing or still
/// half typed (those are left out), Bcc stays in the headers, and every saved version keeps
/// the same `message_id`.
pub fn build_draft(outgoing: &Outgoing, message_id: &str) -> Result<Vec<u8>, MailError> {
    let from = mailbox(&outgoing.from)?;
    let envelope = Envelope::new(Some(from.email.clone()), vec![from.email.clone()])
        .map_err(|error| MailError::Build(error.to_string()))?;
    let mut builder = Message::builder()
        .from(from)
        .message_id(Some(format!("<{}>", message_id.trim_matches(['<', '>']))))
        .envelope(envelope)
        .keep_bcc();
    let valid = |addresses: &[Address]| -> Vec<Mailbox> {
        addresses.iter().filter_map(|a| mailbox(a).ok()).collect()
    };
    for to in valid(&outgoing.to) {
        builder = builder.to(to);
    }
    for cc in valid(&outgoing.cc) {
        builder = builder.cc(cc);
    }
    for bcc in valid(&outgoing.bcc) {
        builder = builder.bcc(bcc);
    }
    Ok(with_content(builder, outgoing)?.formatted())
}

/// Subject, reply headers, text and files: what a sent message and a draft share.
fn with_content(builder: MessageBuilder, outgoing: &Outgoing) -> Result<Message, MailError> {
    let mut builder = builder.subject(outgoing.subject.clone());
    if let Some(id) = &outgoing.in_reply_to {
        builder = builder.in_reply_to(format!("<{}>", id.trim_matches(['<', '>'])));
    }
    if !outgoing.references.is_empty() {
        let references = outgoing
            .references
            .iter()
            .map(|id| format!("<{}>", id.trim_matches(['<', '>'])))
            .collect::<Vec<_>>()
            .join(" ");
        builder = builder.references(references);
    }
    let (html, pictures) = match &outgoing.html {
        Some(html) => {
            let (html, pictures) = held_pictures(html);
            (Some(html), pictures)
        }
        None => (None, Vec::new()),
    };
    let total: usize = outgoing
        .attachments
        .iter()
        .map(|file| file.data.len())
        .chain(pictures.iter().map(|picture| picture.data.len()))
        .sum();
    if total > MAX_ATTACHMENTS_BYTES {
        return Err(MailError::TooLarge);
    }
    let alternative = html
        .map(|html| alternative(&outgoing.text, html, pictures))
        .transpose()?;
    match (alternative, outgoing.attachments.is_empty()) {
        (None, true) => builder
            .header(ContentType::TEXT_PLAIN)
            .body(outgoing.text.clone()),
        (Some(alternative), true) => builder.multipart(alternative),
        (alternative, false) => {
            let mixed = MultiPart::mixed();
            let mut parts = match alternative {
                Some(alternative) => mixed.multipart(alternative),
                None => mixed.singlepart(SinglePart::plain(outgoing.text.clone())),
            };
            for file in &outgoing.attachments {
                parts = parts.singlepart(attachment_part(file)?);
            }
            builder.multipart(parts)
        }
    }
    .map_err(|error| MailError::Build(error.to_string()))
}

/// The plain text, then the HTML with the pictures it shows (clients take the last they can).
fn alternative(text: &str, html: String, pictures: Vec<Picture>) -> Result<MultiPart, MailError> {
    let page = format!("<!DOCTYPE html><html><body>{html}</body></html>");
    let plain = MultiPart::alternative().singlepart(SinglePart::plain(text.to_owned()));
    if pictures.is_empty() {
        return Ok(plain.singlepart(SinglePart::html(page)));
    }
    let mut related = MultiPart::related().singlepart(SinglePart::html(page));
    for picture in pictures {
        let content_type = ContentType::parse(&format!("image/{}", picture.subtype))
            .map_err(|error| MailError::Build(error.to_string()))?;
        let body = Body::new_with_encoding(picture.data, ContentTransferEncoding::Base64)
            .map_err(|_| MailError::Build("cannot encode a picture".into()))?;
        related = related.singlepart(Attachment::new_inline(picture.id).body(body, content_type));
    }
    Ok(plain.multipart(related))
}

/// A picture shown in the HTML as `cid:<id>`.
struct Picture {
    id: String,
    subtype: String,
    data: Vec<u8>,
}

/// Takes the `data:` pictures out of the HTML, which then names them by `cid:`. The HTML is
/// the page's own serialization, so attributes are always written `src="…"`.
fn held_pictures(html: &str) -> (String, Vec<Picture>) {
    const START: &str = "src=\"data:image/";
    let mut pictures: Vec<Picture> = Vec::new();
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(at) = rest.find(START) {
        let (before, found) = rest.split_at(at);
        out.push_str(before);
        let address = &found[START.len()..];
        let end = address.find('"').unwrap_or(address.len());
        match picture(&address[..end]) {
            Some((subtype, data)) => {
                let known = pictures.iter().find(|picture| picture.data == data);
                let id = known.map_or_else(
                    || format!("picture{}@orbit", pictures.len() + 1),
                    |picture| picture.id.clone(),
                );
                out.push_str(&format!("src=\"cid:{id}"));
                if known.is_none() {
                    pictures.push(Picture { id, subtype, data });
                }
            }
            None => out.push_str(&found[..START.len() + end]),
        }
        rest = &address[end..];
    }
    out.push_str(rest);
    (out, pictures)
}

/// Reads `png;base64,iVBOR…`; `None` for anything else.
fn picture(address: &str) -> Option<(String, Vec<u8>)> {
    let (subtype, data) = address.split_once(";base64,")?;
    let named = |c: char| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.');
    if subtype.is_empty() || !subtype.chars().all(named) {
        return None;
    }
    let data = base64::engine::general_purpose::STANDARD
        .decode(data)
        .ok()?;
    Some((subtype.to_owned(), data))
}

/// An answer to an invitation: its text, and the iTIP reply (RFC 6047) calendar apps read.
/// `outgoing`'s attachments are not used.
pub fn build_invite_reply(outgoing: &Outgoing, ics: &str) -> Result<(Message, Vec<u8>), MailError> {
    let build = |error: String| MailError::Build(error);
    let mut builder = Message::builder()
        .from(mailbox(&outgoing.from)?)
        .message_id(None)
        .subject(outgoing.subject.clone());
    for to in &outgoing.to {
        builder = builder.to(mailbox(to)?);
    }
    let bracketed = |id: &String| format!("<{}>", id.trim_matches(['<', '>']));
    if let Some(id) = &outgoing.in_reply_to {
        builder = builder.in_reply_to(bracketed(id));
    }
    if !outgoing.references.is_empty() {
        let references: Vec<String> = outgoing.references.iter().map(bracketed).collect();
        builder = builder.references(references.join(" "));
    }
    let calendar = ContentType::parse("text/calendar; charset=utf-8; method=REPLY")
        .map_err(|error| build(error.to_string()))?;
    // Base64 keeps the CRLF line ends iCalendar asks for.
    let body = Body::new_with_encoding(ics.to_owned(), ContentTransferEncoding::Base64)
        .map_err(|_| build("cannot encode the calendar part".into()))?;
    let message = builder
        .multipart(
            MultiPart::alternative()
                .singlepart(SinglePart::plain(outgoing.text.clone()))
                .singlepart(SinglePart::builder().header(calendar).body(body)),
        )
        .map_err(|error| build(error.to_string()))?;
    let raw = message.formatted();
    Ok((message, raw))
}

fn smtp_error(error: lettre::transport::smtp::Error) -> MailError {
    if error.status().is_some_and(|code| u16::from(code) == 535) {
        MailError::SmtpLogin(error.to_string())
    } else {
        MailError::Smtp(error.to_string())
    }
}

/// Implicit TLS (465) or STARTTLS (587); plain text only to localhost.
fn transport(config: &ServerConfig) -> Result<AsyncSmtpTransport<Tokio1Executor>, MailError> {
    let builder = match config.security {
        Security::Tls => {
            AsyncSmtpTransport::<Tokio1Executor>::relay(&config.host).map_err(smtp_error)?
        }
        Security::StartTls => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&config.host)
            .map_err(smtp_error)?,
        Security::Plain => {
            if !is_loopback(&config.host) {
                return Err(MailError::PlainTextRefused(config.host.clone()));
            }
            AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&config.host)
        }
    };
    let mut builder = builder.port(config.port).timeout(Some(CONNECT_TIMEOUT));
    if !config.username.is_empty() {
        builder = match &config.credential {
            Credential::Password(password) => {
                builder.credentials(Credentials::new(config.username.clone(), password.clone()))
            }
            Credential::OAuth2(token) => builder
                .credentials(Credentials::new(config.username.clone(), token.clone()))
                .authentication(vec![Mechanism::Xoauth2]),
        };
    }
    Ok(builder.build())
}

pub async fn send(config: &ServerConfig, message: Message) -> Result<(), MailError> {
    transport(config)?.send(message).await.map_err(|error| {
        let permanent = error.is_permanent();
        // shortcut: lettre has no is_network(), so its pinned Display names the kind; the test
        // below breaks if an upgrade changes it.
        if error.is_response() || error.to_string().starts_with("network error") {
            MailError::SmtpUnconfirmed(error.to_string())
        } else {
            match smtp_error(error) {
                MailError::Smtp(reason) if permanent => MailError::SmtpRefused(reason),
                other => other,
            }
        }
    })?;
    Ok(())
}

/// Connects, negotiates TLS and logs in, without sending anything.
pub async fn check_smtp(config: &ServerConfig) -> Result<(), MailError> {
    if transport(config)?
        .test_connection()
        .await
        .map_err(smtp_error)?
    {
        Ok(())
    } else {
        Err(MailError::Smtp("the server closed the connection".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Sends a message to a server that answers `to_rcpt` to the recipient and hangs up once it
    /// has the message.
    async fn send_to_fake(to_rcpt: &'static str) -> Result<(), MailError> {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let (read, mut write) = stream.into_split();
            let mut lines = BufReader::new(read).lines();
            write.write_all(b"220 fake\r\n").await.unwrap();
            let mut in_data = false;
            while let Ok(Some(line)) = lines.next_line().await {
                let reply = if in_data {
                    if line == "." {
                        return;
                    }
                    continue;
                } else if line.starts_with("DATA") {
                    in_data = true;
                    "354 go on\r\n"
                } else if line.starts_with("RCPT") {
                    to_rcpt
                } else {
                    "250 ok\r\n"
                };
                write.write_all(reply.as_bytes()).await.unwrap();
            }
        });
        let config = ServerConfig {
            host: "127.0.0.1".into(),
            port,
            security: Security::Plain,
            username: String::new(),
            credential: Credential::Password(String::new()),
        };
        let (message, _) = build_message(&Outgoing {
            from: address("thomas@orbit.test"),
            to: vec![address("camille@example.com")],
            subject: "Budget".into(),
            text: "Hello".into(),
            ..Outgoing::default()
        })
        .unwrap();
        send(&config, message).await
    }

    #[tokio::test]
    async fn a_reply_lost_after_the_message_is_not_a_plain_failure() {
        assert!(matches!(
            send_to_fake("250 ok\r\n").await,
            Err(MailError::SmtpUnconfirmed(_))
        ));
    }

    #[tokio::test]
    async fn a_refusal_for_good_ends_sending_and_a_busy_server_does_not() {
        let refused = send_to_fake("550 no such user\r\n").await.unwrap_err();
        assert!(matches!(refused, MailError::SmtpRefused(_)));
        assert!(refused.ends_sending());
        let busy = send_to_fake("451 try later\r\n").await.unwrap_err();
        assert!(matches!(busy, MailError::Smtp(_)));
        assert!(!busy.ends_sending());
    }

    fn address(email: &str) -> Address {
        Address {
            name: None,
            address: email.into(),
        }
    }

    #[test]
    fn builds_a_threaded_reply() {
        let (_, raw) = build_message(&Outgoing {
            from: Address {
                name: Some("Thomas".into()),
                address: "thomas@orbit.test".into(),
            },
            to: vec![address("camille@example.com")],
            cc: vec![address("ana@orbit.test")],
            bcc: Vec::new(),
            subject: "Re: Budget".into(),
            text: "Merci, c'est noté.".into(),
            html: None,
            in_reply_to: Some("b@example.com".into()),
            references: vec!["a@example.com".into(), "b@example.com".into()],
            attachments: Vec::new(),
        })
        .unwrap();
        let parsed = crate::parse_message(&raw).unwrap();
        assert_eq!(parsed.in_reply_to.as_deref(), Some("b@example.com"));
        assert_eq!(parsed.references, vec!["a@example.com", "b@example.com"]);
        assert_eq!(parsed.cc[0].address, "ana@orbit.test");
        assert_eq!(parsed.text, "Merci, c'est noté.");
        assert!(parsed.message_id.is_some());
    }

    #[test]
    fn an_invitation_answer_carries_the_calendar_reply() {
        let ics = "BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\nEND:VCALENDAR\r\n";
        let (message, raw) = build_invite_reply(
            &Outgoing {
                from: address("thomas@orbit.test"),
                to: vec![address("camille@example.com")],
                subject: "Accepté : Budget".into(),
                text: "Thomas a accepté.".into(),
                in_reply_to: Some("invite@example.com".into()),
                ..Outgoing::default()
            },
            ics,
        )
        .unwrap();
        assert_eq!(message.envelope().to().len(), 1);
        let text = String::from_utf8_lossy(&raw);
        assert!(text.contains("multipart/alternative"));
        assert!(
            text.contains("text/calendar; charset=utf-8; method=REPLY"),
            "{text}"
        );
        let parsed = crate::parse_message(&raw).unwrap();
        assert_eq!(parsed.calendar.as_deref(), Some(ics));
        assert_eq!(parsed.text, "Thomas a accepté.");
        assert_eq!(parsed.in_reply_to.as_deref(), Some("invite@example.com"));
        assert!(parsed.attachments.is_empty());
    }

    #[test]
    fn a_draft_keeps_its_message_id_and_bcc_and_skips_unfinished_addresses() {
        let draft = Outgoing {
            from: address("thomas@orbit.test"),
            to: vec![address("camille@example.com"), address("ana@")],
            bcc: vec![address("secret@example.com")],
            subject: "Plan".into(),
            text: "Half written".into(),
            ..Outgoing::default()
        };
        let raw = build_draft(&draft, "d1@orbit.test").unwrap();
        let parsed = crate::parse_message(&raw).unwrap();
        assert_eq!(parsed.message_id.as_deref(), Some("d1@orbit.test"));
        assert_eq!(parsed.to.len(), 1);
        assert!(String::from_utf8_lossy(&raw).contains("secret@example.com"));

        let empty = build_draft(
            &Outgoing {
                from: address("thomas@orbit.test"),
                ..Outgoing::default()
            },
            "d2@orbit.test",
        );
        assert!(empty.is_ok(), "a draft needs no recipient");
    }

    #[test]
    fn bcc_goes_to_the_envelope_but_not_in_the_headers() {
        let (message, raw) = build_message(&Outgoing {
            from: address("thomas@orbit.test"),
            to: vec![address("camille@example.com")],
            bcc: vec![address("secret@example.com")],
            subject: "Budget".into(),
            text: "Hello".into(),
            ..Outgoing::default()
        })
        .unwrap();
        let envelope: Vec<String> = message
            .envelope()
            .to()
            .iter()
            .map(ToString::to_string)
            .collect();
        assert_eq!(envelope, ["camille@example.com", "secret@example.com"]);
        let text = String::from_utf8_lossy(&raw);
        assert!(!text.contains("secret@example.com"));
        assert!(!text.to_ascii_lowercase().contains("bcc:"));

        let only_bcc = Outgoing {
            from: address("thomas@orbit.test"),
            bcc: vec![address("secret@example.com")],
            ..Outgoing::default()
        };
        assert!(build_message(&only_bcc).is_ok());
    }

    #[test]
    fn refuses_messages_without_recipients_and_bad_addresses() {
        let base = Outgoing {
            from: address("thomas@orbit.test"),
            ..Outgoing::default()
        };
        assert!(matches!(build_message(&base), Err(MailError::Build(_))));
        let bad = Outgoing {
            to: vec![address("not an address")],
            ..base
        };
        assert!(matches!(build_message(&bad), Err(MailError::Build(_))));
    }

    fn with_files(files: Vec<OutgoingFile>) -> Outgoing {
        Outgoing {
            from: address("thomas@orbit.test"),
            to: vec![address("camille@example.com")],
            subject: "Budget".into(),
            text: "Voici les fichiers.".into(),
            attachments: files,
            ..Outgoing::default()
        }
    }

    #[test]
    fn attachments_round_trip_through_the_parser() {
        let pdf = vec![0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x10];
        let (_, raw) = build_message(&with_files(vec![
            OutgoingFile {
                name: "budget.pdf".into(),
                data: pdf.clone(),
            },
            OutgoingFile {
                name: "notes.txt".into(),
                data: b"plain text".to_vec(),
            },
        ]))
        .unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert!(text.contains("multipart/mixed"));
        assert!(text.contains("Content-Type: application/pdf"));
        assert!(text.contains("Content-Type: text/plain"));
        assert_eq!(text.matches("Content-Transfer-Encoding: base64").count(), 2);

        let parsed = crate::parse_message(&raw).unwrap();
        assert_eq!(parsed.text, "Voici les fichiers.");
        let described: Vec<_> = parsed
            .attachments
            .iter()
            .map(|a| (a.name.as_str(), a.size))
            .collect();
        assert_eq!(
            described,
            [("budget.pdf", pdf.len() as u64), ("notes.txt", 10)]
        );
        let message = mail_parser::MessageParser::default().parse(&raw).unwrap();
        let first = message.attachments().next().unwrap();
        assert_eq!(first.decoded().as_ref(), pdf.as_slice());
    }

    #[test]
    fn non_ascii_and_quoted_names_are_encoded_and_read_back() {
        let names = ["Résumé été.pdf", "say \"hi\".txt"];
        let (_, raw) = build_message(&with_files(
            names
                .iter()
                .map(|name| OutgoingFile {
                    name: (*name).into(),
                    data: vec![1, 2, 3],
                })
                .collect(),
        ))
        .unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert!(text.contains("filename*"), "RFC 2231 parameter expected");
        assert!(!text.contains("Résumé"), "headers stay ASCII");
        let read: Vec<_> = crate::parse_message(&raw)
            .unwrap()
            .attachments
            .into_iter()
            .map(|a| a.name)
            .collect();
        assert_eq!(read, names);
    }

    const PIXEL: &str = "iVBORw0KGgo=";

    #[test]
    fn a_formatted_message_has_a_text_and_an_html_version() {
        let (_, raw) = build_message(&Outgoing {
            html: Some("<p>Voici les <strong>fichiers</strong>.</p>".into()),
            ..with_files(Vec::new())
        })
        .unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert!(text.contains("multipart/alternative"));
        assert!(!text.contains("multipart/mixed"));
        let plain = text.find("Content-Type: text/plain").unwrap();
        assert!(plain < text.find("Content-Type: text/html").unwrap());
        let parsed = crate::parse_message(&raw).unwrap();
        assert_eq!(parsed.text, "Voici les fichiers.");
        assert!(parsed.html.unwrap().contains("<strong>fichiers</strong>"));
    }

    #[test]
    fn a_plain_message_stays_plain() {
        let (_, raw) = build_message(&with_files(Vec::new())).unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert!(!text.contains("multipart/"));
        assert_eq!(crate::parse_message(&raw).unwrap().html, None);
    }

    #[test]
    fn pictures_travel_as_parts_next_to_the_attachments() {
        let picture = format!("<img src=\"data:image/png;base64,{PIXEL}\" alt=\"a\">");
        let outgoing = Outgoing {
            html: Some(format!("<p>{picture}</p><p>{picture}</p>")),
            ..with_files(vec![OutgoingFile {
                name: "budget.pdf".into(),
                data: b"%PDF".to_vec(),
            }])
        };
        let (_, raw) = build_message(&outgoing).unwrap();
        let text = String::from_utf8_lossy(&raw);
        for kind in ["mixed", "alternative", "related"] {
            assert!(text.contains(&format!("multipart/{kind}")), "{kind}");
        }
        assert!(!text.contains("data:image"));
        assert_eq!(text.matches("Content-ID:").count(), 1, "same picture once");

        // Read back (a draft from the server), the picture is in the HTML and not a file.
        let parsed = crate::parse_message(&raw).unwrap();
        let html = parsed.html.unwrap();
        assert_eq!(
            html.matches(&format!("data:image/png;base64,{PIXEL}"))
                .count(),
            2
        );
        let names: Vec<_> = parsed.attachments.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, ["budget.pdf"]);

        let draft = build_draft(&outgoing, "d1@orbit.test").unwrap();
        assert!(crate::parse_message(&draft).unwrap().html.is_some());
    }

    #[test]
    fn what_is_not_a_picture_is_left_alone() {
        for html in [
            "<img src=\"data:image/png;base64,***\">",
            "<img src=\"data:image/svg+xml,%3Csvg%3E\">",
            "<img src=\"https://x.ch/a.png\">",
        ] {
            let (kept, pictures) = held_pictures(html);
            assert_eq!(kept, html);
            assert!(pictures.is_empty());
        }
    }

    #[test]
    fn refuses_attachments_over_the_limit() {
        let big = OutgoingFile {
            name: "video.mp4".into(),
            data: vec![0; MAX_ATTACHMENTS_BYTES / 2 + 1],
        };
        let result = build_message(&with_files(vec![big.clone(), big]));
        assert!(matches!(result, Err(MailError::TooLarge)));
    }

    #[test]
    fn guesses_content_types_from_the_extension() {
        assert_eq!(content_type_of("Photo.JPG"), "image/jpeg");
        assert_eq!(content_type_of("a.tar.zip"), "application/zip");
        assert_eq!(content_type_of("README"), "application/octet-stream");
    }
}
