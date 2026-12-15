use base64::Engine;
use mail_parser::{html_to_text, Message, MessageParser, MessagePart};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Address {
    pub name: Option<String>,
    pub address: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attachment {
    pub name: String,
    /// Decoded size in bytes.
    pub size: u64,
}

/// What Orbit keeps of a message.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ParsedMessage {
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub subject: String,
    pub from: Option<Address>,
    /// Where answers go, when the sender asks for another address.
    pub reply_to: Vec<Address>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    /// Unix seconds from the Date header.
    pub date: Option<i64>,
    /// Plain text body (the HTML converted to text when there is no usable text part).
    pub text: String,
    /// The HTML body when the message has one, inline `cid:` images turned into `data:` URIs.
    /// Not sanitized: whoever shows it must.
    pub html: Option<String>,
    pub attachments: Vec<Attachment>,
    pub list_unsubscribe: bool,
    /// The List-Unsubscribe link to act on (RFC 2369): `https:` first, else `mailto:`.
    pub unsubscribe: Option<String>,
    /// The `https:` link takes a one-click POST (RFC 8058 List-Unsubscribe-Post).
    pub unsubscribe_one_click: bool,
    pub list_id: bool,
    pub precedence: Option<String>,
    pub auto_submitted: Option<String>,
    /// The iCalendar part (an invitation, an answer…), as sent.
    pub calendar: Option<String>,
}

fn addresses(list: Option<mail_parser::AddressList<'_>>) -> Vec<Address> {
    list.map(|list| {
        list.mailboxes()
            .filter_map(|mailbox| {
                Some(Address {
                    name: mailbox
                        .name()
                        .map(str::to_owned)
                        .filter(|name| !name.is_empty()),
                    address: mailbox.address()?.to_ascii_lowercase(),
                })
            })
            .collect()
    })
    .unwrap_or_default()
}

fn raw_header(message: &mail_parser::Message<'_>, name: &str) -> Option<String> {
    let header = message.headers().get(name)?;
    let value = String::from_utf8_lossy(header.raw_value())
        .trim()
        .to_owned();
    (!value.is_empty()).then_some(value)
}

/// Inline images (`cid:` references) replaced by `data:` URIs, so the HTML stands alone.
fn inline_images(message: &Message<'_>, html: &str) -> String {
    let mut html = html.to_owned();
    for part in message.parts() {
        let (Some(id), Some(content_type)) = (part.content_id(), part.content_type()) else {
            continue;
        };
        if !content_type.ctype().eq_ignore_ascii_case("image") {
            continue;
        }
        let reference = format!("cid:{}", id.trim_matches(['<', '>']));
        if !html.contains(&reference) {
            continue;
        }
        let subtype = content_type.subtype().unwrap_or("png");
        if !subtype
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        {
            continue;
        }
        let data = base64::engine::general_purpose::STANDARD.encode(part.decoded());
        html = html.replace(&reference, &format!("data:image/{subtype};base64,{data}"));
    }
    html
}

fn has_scheme(link: &str, scheme: &str) -> bool {
    link.get(..scheme.len())
        .is_some_and(|start| start.eq_ignore_ascii_case(scheme))
}

/// The List-Unsubscribe link Orbit can act on, and whether it takes a one-click POST. Plain
/// `http:` links are left out.
fn unsubscribe(message: &Message<'_>) -> (Option<String>, bool) {
    let Some(value) = raw_header(message, "List-Unsubscribe") else {
        return (None, false);
    };
    let links: Vec<String> = value
        .split(',')
        .filter_map(|part| part.trim().strip_prefix('<')?.split_once('>'))
        .map(|(link, _)| link.split_whitespace().collect())
        .collect();
    let https = links.iter().find(|link| has_scheme(link, "https://"));
    let link = https.or_else(|| links.iter().find(|link| has_scheme(link, "mailto:")));
    let one_click = https.is_some()
        && raw_header(message, "List-Unsubscribe-Post")
            .is_some_and(|post| post.eq_ignore_ascii_case("List-Unsubscribe=One-Click"));
    (link.cloned(), one_click)
}

/// The HTML of every HTML body part, `cid:` references still in.
fn raw_html(message: &Message<'_>) -> String {
    message
        .html_body()
        .filter_map(|part| part.html_utf8())
        .collect()
}

/// Files sent along, by name. An image the HTML shows inline (an Outlook signature logo) is
/// part of the text, not a file, unless the sender marked it as an attachment.
fn listed_attachments<'a>(
    message: &'a Message<'a>,
    html: &'a str,
) -> impl Iterator<Item = (String, MessagePart<'a>)> {
    message.attachments().filter_map(move |part| {
        let shown = part
            .content_id()
            .is_some_and(|id| html.contains(&format!("cid:{}", id.trim_matches(['<', '>']))));
        let attached = part
            .content_disposition()
            .is_some_and(|disposition| disposition.ctype().eq_ignore_ascii_case("attachment"));
        let name = part.attachment_name()?.to_owned();
        (!shown || attached).then_some((name, part))
    })
}

/// More than any real invitation, long descriptions and time zones included.
const MAX_CALENDAR_BYTES: usize = 256 * 1024;

/// The `text/calendar` part, else an attached `.ics` file sent as `application/ics`.
fn calendar_part(message: &Message<'_>) -> Option<String> {
    let find = |kind: &str, subtype: &str| {
        message.parts().find(|part| {
            part.content_type().is_some_and(|found| {
                found.ctype().eq_ignore_ascii_case(kind)
                    && found
                        .subtype()
                        .is_some_and(|found| found.eq_ignore_ascii_case(subtype))
            })
        })
    };
    let part = find("text", "calendar").or_else(|| find("application", "ics"))?;
    if part.decoded_len() > MAX_CALENDAR_BYTES {
        return None;
    }
    Some(match part.text() {
        Some(text) => text.into_owned(),
        None => String::from_utf8_lossy(&part.decoded()).into_owned(),
    })
}

/// `None` when the bytes are not a mail message at all.
pub fn parse_message(raw: &[u8]) -> Option<ParsedMessage> {
    let message = MessageParser::default().parse(raw)?;
    let text_list = |list: Option<mail_parser::TextList<'_>>| -> Vec<String> {
        list.map(|list| {
            (0..list.len())
                .filter_map(|i| list.get(i).map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
    };
    let html = message
        .html_body()
        .find_map(|part| part.html_utf8())
        .map(|html| html.into_owned());
    let all_html = raw_html(&message);
    let (unsubscribe, unsubscribe_one_click) = unsubscribe(&message);
    Some(ParsedMessage {
        message_id: message.message_id().map(str::to_owned),
        in_reply_to: text_list(message.in_reply_to()).into_iter().next(),
        references: text_list(message.references()),
        subject: message.subject().unwrap_or_default().trim().to_owned(),
        from: addresses(message.from()).into_iter().next(),
        reply_to: addresses(message.reply_to()),
        to: addresses(message.to()),
        cc: addresses(message.cc()),
        date: message.date().map(|date| date.to_timestamp()),
        // Newsletters often send a blank or stub text part next to the real HTML one.
        text: message
            .body_text(0)
            .map(|text| text.trim().to_owned())
            .filter(|text| !text.is_empty())
            .or_else(|| {
                html.as_deref()
                    .map(|html| html_to_text(html).trim().to_owned())
            })
            .unwrap_or_default(),
        html: html.map(|html| inline_images(&message, &html)),
        attachments: listed_attachments(&message, &all_html)
            .map(|(name, part)| Attachment {
                name,
                size: part.decoded().len() as u64,
            })
            .collect(),
        list_unsubscribe: message.list_unsubscribe().is_some(),
        unsubscribe,
        unsubscribe_one_click,
        list_id: message.list_id().is_some(),
        precedence: raw_header(&message, "Precedence"),
        auto_submitted: raw_header(&message, "Auto-Submitted"),
        calendar: calendar_part(&message),
    })
}

/// The decoded bytes of the `index`-th attachment, counted like `attachments`, when it is
/// named `name`. Mail stored before inline images were left out counted them: such an index
/// can point further, so the first attachment of that name is taken instead.
pub fn attachment_data(raw: &[u8], index: usize, name: &str) -> Option<(String, Vec<u8>)> {
    let message = MessageParser::default().parse(raw)?;
    let html = raw_html(&message);
    // Bound to a local so the iterators borrowing `message` are dropped before it.
    let found = listed_attachments(&message, &html)
        .nth(index)
        .filter(|(found, _)| *found == name)
        .or_else(|| {
            message.attachments().find_map(|part| {
                let found = part.attachment_name()?.to_owned();
                (found == name).then_some((found, part))
            })
        })
        .map(|(found, part)| (found, part.decoded().to_vec()));
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPLY: &str = "From: Camille Rochat <Camille@Example.com>\r\n\
To: Thomas <thomas@orbit.test>, bob@orbit.test\r\n\
Cc: Ana <ana@orbit.test>\r\n\
Reply-To: Budget <Budget@Example.com>\r\n\
Subject: Re: Budget Q1\r\n\
Date: Mon, 07 Dec 2026 10:00:00 +0100\r\n\
Message-ID: <b@example.com>\r\n\
In-Reply-To: <a@example.com>\r\n\
References: <a@example.com>\r\n\
Content-Type: text/plain; charset=utf-8\r\n\
\r\n\
Les chiffres sont prêts.\r\n";

    #[test]
    fn reads_people_threading_and_body() {
        let message = parse_message(REPLY.as_bytes()).unwrap();
        assert_eq!(message.subject, "Re: Budget Q1");
        assert_eq!(
            message.from,
            Some(Address {
                name: Some("Camille Rochat".into()),
                address: "camille@example.com".into()
            })
        );
        assert_eq!(message.to.len(), 2);
        assert_eq!(message.reply_to[0].address, "budget@example.com");
        assert_eq!(message.cc[0].address, "ana@orbit.test");
        assert_eq!(message.message_id.as_deref(), Some("b@example.com"));
        assert_eq!(message.in_reply_to.as_deref(), Some("a@example.com"));
        assert_eq!(message.references, vec!["a@example.com"]);
        assert_eq!(message.date, Some(1_796_634_000));
        assert_eq!(message.text, "Les chiffres sont prêts.");
        assert!(!message.list_unsubscribe);
        assert_eq!(message.html, None);
    }

    fn fixture(name: &str) -> ParsedMessage {
        let path = format!("{}/tests/fixtures/{name}.eml", env!("CARGO_MANIFEST_DIR"));
        parse_message(&std::fs::read(path).unwrap()).unwrap()
    }

    #[test]
    fn a_blank_text_part_falls_back_to_the_html() {
        let message = fixture("alternative-stub");
        assert!(message.text.contains("Three things shipped this week."));
        let html = message.html.unwrap();
        assert!(html.contains("<table"));
        assert!(html.contains("https://news.example/read?id=42"));
    }

    #[test]
    fn keeps_quoted_printable_and_base64_html() {
        for name in ["html-only-newsletter", "base64-html"] {
            let message = fixture(name);
            let html = message.html.unwrap();
            assert!(html.contains("<style"), "{name}");
            assert!(html.contains("https://cdn.news.example/hero.jpg"), "{name}");
            assert!(message.text.starts_with("Orbit Weekly"), "{name}");
        }
    }

    #[test]
    fn inline_images_become_data_uris() {
        let message = fixture("related-cid");
        assert_eq!(message.text, "Here is the new logo.");
        let html = message.html.unwrap();
        assert!(html.contains(r#"src="data:image/png;base64,iVBORw0KGgo"#));
        assert!(!html.contains("cid:"));
    }

    #[test]
    fn keeps_a_large_newsletter_whole() {
        let raw = format!(
            "From: a@news.example\r\nSubject: Big\r\nContent-Type: text/html; charset=utf-8\r\n\r\n\
             <html><head><style>{}</style></head><body><p>Hello big</p></body></html>\r\n",
            ".rule { color: red; }\n".repeat(15_000)
        );
        let message = parse_message(raw.as_bytes()).unwrap();
        assert!(message.html.unwrap().len() > 300_000);
        assert_eq!(message.text, "Hello big");
    }

    #[test]
    fn reads_list_headers_and_html_only_bodies() {
        let raw = "From: News <noreply@shop.example>\r\n\
Subject: Promo\r\n\
List-Unsubscribe: <mailto:unsub@shop.example>\r\n\
Precedence: bulk\r\n\
Content-Type: text/html; charset=utf-8\r\n\
\r\n\
<p>Hello <b>world</b></p>\r\n";
        let message = parse_message(raw.as_bytes()).unwrap();
        assert!(message.list_unsubscribe);
        assert_eq!(message.precedence.as_deref(), Some("bulk"));
        assert!(message.text.contains("Hello"));
        assert!(!message.text.contains("<b>"));
    }

    #[test]
    fn reads_an_attachment_by_its_place_among_named_ones() {
        let outgoing = crate::Outgoing {
            from: Address {
                name: None,
                address: "me@orbit.test".into(),
            },
            to: vec![Address {
                name: None,
                address: "ana@orbit.test".into(),
            }],
            cc: Vec::new(),
            bcc: Vec::new(),
            subject: "Files".into(),
            text: "Two files.".into(),
            html: None,
            in_reply_to: None,
            references: Vec::new(),
            attachments: vec![
                crate::OutgoingFile {
                    name: "a.txt".into(),
                    data: b"first".to_vec(),
                },
                crate::OutgoingFile {
                    name: "pricing.xlsx".into(),
                    data: vec![0, 159, 146, 150],
                },
            ],
        };
        let (_, raw) = crate::build_message(&outgoing).unwrap();
        assert_eq!(
            attachment_data(&raw, 1, "pricing.xlsx"),
            Some(("pricing.xlsx".into(), vec![0, 159, 146, 150]))
        );
        assert_eq!(
            attachment_data(&raw, 0, "pricing.xlsx").unwrap().0,
            "pricing.xlsx"
        );
        assert_eq!(attachment_data(&raw, 2, "gone.txt"), None);
    }

    #[test]
    fn an_inline_signature_logo_is_not_an_attachment() {
        let path = format!(
            "{}/tests/fixtures/outlook-signature.eml",
            env!("CARGO_MANIFEST_DIR")
        );
        let raw = std::fs::read(path).unwrap();
        let message = parse_message(&raw).unwrap();
        let names: Vec<&str> = message
            .attachments
            .iter()
            .map(|a| a.name.as_str())
            .collect();
        assert_eq!(names, vec!["report.pdf"]);
        // Still shown in the body.
        assert!(message.html.unwrap().contains("data:image/png;base64,"));
        assert_eq!(
            attachment_data(&raw, 0, "report.pdf").unwrap().1,
            b"%PDF-1.4\n"
        );
        // An index stored when the logo still counted (report.pdf was second) still works.
        assert_eq!(
            attachment_data(&raw, 1, "report.pdf").unwrap().1,
            b"%PDF-1.4\n"
        );
    }

    #[test]
    fn finds_the_calendar_part_of_invitations() {
        let google = fixture("google-invite");
        assert!(google.calendar.unwrap().starts_with("BEGIN:VCALENDAR"));
        assert_eq!(google.text, "Camille invites you to Budget review, Q1.");
        assert_eq!(google.attachments[0].name, "invite.ics");
        // Exchange: the calendar part is the only one, in base64.
        let outlook = fixture("outlook-invite");
        assert!(outlook.calendar.unwrap().contains("METHOD:REQUEST"));
        assert_eq!(fixture("base64-html").calendar, None);
    }

    #[test]
    fn keeps_the_unsubscribe_link_to_act_on() {
        let with = |headers: &str| {
            let raw = format!("From: a@shop.example\r\n{headers}Subject: x\r\n\r\nHi\r\n");
            let message = parse_message(raw.as_bytes()).unwrap();
            (message.unsubscribe, message.unsubscribe_one_click)
        };
        assert_eq!(
            with("List-Unsubscribe: <mailto:u@shop.example?subject=stop>,\r\n <https://shop.example/u?id=1>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n"),
            (Some("https://shop.example/u?id=1".into()), true)
        );
        assert_eq!(
            with("List-Unsubscribe: <https://shop.example/u>, <mailto:u@shop.example>\r\n"),
            (Some("https://shop.example/u".into()), false)
        );
        assert_eq!(
            with("List-Unsubscribe: <http://shop.example/u>, <mailto:u@shop.example>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n"),
            (Some("mailto:u@shop.example".into()), false)
        );
        assert_eq!(
            with("List-Unsubscribe: <http://shop.example/u>\r\n"),
            (None, false)
        );
        assert_eq!(with(""), (None, false));
    }
}
