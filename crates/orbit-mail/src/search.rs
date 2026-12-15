//! IMAP SEARCH built from a [`MailQuery`]. What the user typed only ever leaves as an escaped
//! quoted string or as a counted literal, never as command text.

use async_imap::imap_proto::{MailboxDatum, Response, Status};
use orbit_core::MailQuery;

use crate::{ImapSession, MailError};

/// What is searched, the folder being selected apart. Gmail keeps every message in All Mail and
/// its folders are labels, so a folder there is a condition of the search.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchIn<'a> {
    /// The selected folder of an ordinary server.
    Folder,
    /// The selected folder, with Gmail's own search (X-GM-RAW).
    Gmail,
    /// A Gmail system folder, in its search syntax: "in:inbox".
    GmailPlace(&'a str),
    /// A Gmail label, by its IMAP folder name.
    GmailLabel(&'a str),
}

#[derive(Debug, PartialEq, Eq)]
enum Key {
    Atom(String),
    Text(String),
}

fn atom(text: &str) -> Key {
    Key::Atom(text.to_owned())
}

/// Searches `folder`. Returns its UIDVALIDITY and the matching UIDs, oldest first.
pub async fn search_folder(
    session: &mut ImapSession,
    folder: &str,
    query: &MailQuery,
    place: SearchIn<'_>,
) -> Result<(u32, Vec<u32>), MailError> {
    let validity = session.select(folder).await?.uid_validity.unwrap_or(0);
    let keys = match place {
        SearchIn::Folder => imap_keys(query),
        _ => gmail_keys(query, place),
    };
    let mut uids = run(session, &command_parts(&keys)).await?;
    uids.sort_unstable();
    uids.dedup();
    Ok((validity, uids))
}

/// Sends the command part by part: each part but the last ends with a literal's size, and the
/// next one goes out once the server says it is ready for it.
async fn run(session: &mut ImapSession, parts: &[String]) -> Result<Vec<u32>, MailError> {
    use async_imap::error::Error;
    let mut waiting = parts.iter();
    let first = waiting.next().map(String::as_str).unwrap_or_default();
    let tag = session.run_command(first).await?;
    let mut uids = Vec::new();
    loop {
        let response = session
            .read_response()
            .await
            .map_err(Error::Io)?
            .ok_or(Error::ConnectionLost)?;
        let next = match response.parsed() {
            Response::Continue(_) => waiting.next(),
            Response::MailboxData(MailboxDatum::Search(found)) => {
                uids.extend(found);
                None
            }
            Response::Done {
                tag: done,
                status,
                outcome,
            } if *done == tag => {
                let reason = || {
                    outcome
                        .information
                        .as_deref()
                        .unwrap_or_default()
                        .to_owned()
                };
                return match status {
                    Status::Ok => Ok(uids),
                    Status::No => Err(Error::No(reason()).into()),
                    _ => Err(Error::Bad(reason()).into()),
                };
            }
            _ => None,
        };
        if let Some(part) = next {
            session.run_command_untagged(part).await?;
        }
    }
}

/// shortcut: IMAP cannot ask for attachments, `multipart/mixed` is what mail with files uses;
/// FETCH BODYSTRUCTURE would be exact but costs a round trip over every match.
fn imap_keys(query: &MailQuery) -> Vec<Key> {
    let mut keys = Vec::new();
    let mut field = |name: &str, values: &[String]| {
        for value in values {
            keys.extend([atom(name), Key::Text(value.clone())]);
        }
    };
    for part in &query.text {
        field("TEXT", std::slice::from_ref(&part.text));
    }
    field("FROM", &query.from);
    field("SUBJECT", &query.subject);
    for to in &query.to {
        field("OR TO", std::slice::from_ref(to));
        field("CC", std::slice::from_ref(to));
    }
    if query.has_attachment {
        field("HEADER Content-Type", &["multipart/mixed".to_owned()]);
    }
    if query.unread {
        keys.push(atom("UNSEEN"));
    }
    if query.starred {
        keys.push(atom("FLAGGED"));
    }
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    for (name, day) in [("SENTSINCE", query.after), ("SENTBEFORE", query.before)] {
        if let Some(day) = day {
            let month = MONTHS[usize::from(u8::from(day.month())) - 1];
            keys.push(Key::Atom(format!(
                "{name} {}-{month}-{:04}",
                day.day(),
                day.year()
            )));
        }
    }
    if keys.is_empty() {
        keys.push(atom("ALL"));
    }
    keys
}

fn gmail_keys(query: &MailQuery, place: SearchIn<'_>) -> Vec<Key> {
    let quoted = |text: &str| format!("\"{}\"", text.replace('"', " "));
    let mut raw: Vec<String> = Vec::new();
    for part in &query.text {
        // Unquoted, a plain word also finds its other forms; lowercase, it is never Gmail's OR.
        let plain = !part.phrase && part.text.chars().all(char::is_alphanumeric);
        raw.push(if plain {
            part.text.to_lowercase()
        } else {
            quoted(&part.text)
        });
    }
    for (name, values) in [("from", &query.from), ("subject", &query.subject)] {
        raw.extend(
            values
                .iter()
                .map(|value| format!("{name}:{}", quoted(value))),
        );
    }
    raw.extend(
        query
            .to
            .iter()
            .map(|to| format!("{{to:{0} cc:{0}}}", quoted(to))),
    );
    for (wanted, filter) in [
        (query.has_attachment, "has:attachment"),
        (query.unread, "is:unread"),
        (query.starred, "is:starred"),
    ] {
        raw.extend(wanted.then(|| filter.to_owned()));
    }
    for (name, day) in [("after", query.after), ("before", query.before)] {
        raw.extend(day.map(|day| {
            let month = u8::from(day.month());
            format!("{name}:{:04}/{month:02}/{:02}", day.year(), day.day())
        }));
    }
    let mut keys = Vec::new();
    match place {
        SearchIn::GmailPlace(place) => raw.push(place.to_owned()),
        SearchIn::GmailLabel(name) => {
            keys.extend([atom("X-GM-LABELS"), Key::Text(name.to_owned())]);
        }
        SearchIn::Folder | SearchIn::Gmail => {}
    }
    if !raw.is_empty() {
        keys.extend([atom("X-GM-RAW"), Key::Text(raw.join(" "))]);
    }
    if keys.is_empty() {
        keys.push(atom("ALL"));
    }
    keys
}

/// The command, cut after each literal's size. Plain ASCII goes as a quoted string; anything
/// else (accents, control characters) as a literal, the only form RFC 3501 allows for it.
fn command_parts(keys: &[Key]) -> Vec<String> {
    let ascii = keys
        .iter()
        .all(|key| matches!(key, Key::Atom(text) | Key::Text(text) if text.is_ascii()));
    let charset = if ascii { "" } else { " CHARSET UTF-8" };
    let mut parts = Vec::new();
    let mut current = format!("UID SEARCH{charset}");
    for key in keys {
        match key {
            Key::Atom(text) => {
                current.push(' ');
                current.push_str(text);
            }
            Key::Text(text) if text.bytes().all(|byte| (0x20..0x7f).contains(&byte)) => {
                let escaped = text.replace('\\', "\\\\").replace('"', "\\\"");
                current.push_str(&format!(" \"{escaped}\""));
            }
            Key::Text(text) => {
                current.push_str(&format!(" {{{}}}", text.len()));
                parts.push(std::mem::replace(&mut current, text.clone()));
            }
        }
    }
    parts.push(current);
    parts
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fake_server::FakeServer;

    fn imap(input: &str) -> Vec<String> {
        command_parts(&imap_keys(&MailQuery::parse(input)))
    }

    fn gmail(input: &str, place: SearchIn<'_>) -> Vec<String> {
        command_parts(&gmail_keys(&MailQuery::parse(input), place))
    }

    #[test]
    fn filters_become_search_keys() {
        assert_eq!(
            imap("budget \"two words\" from:ana to:leo subject:q1 has:attachment is:unread is:starred after:2026-01-31 before:2026-12-01"),
            ["UID SEARCH TEXT \"budget\" TEXT \"two words\" FROM \"ana\" SUBJECT \"q1\" \
              OR TO \"leo\" CC \"leo\" HEADER Content-Type \"multipart/mixed\" UNSEEN FLAGGED \
              SENTSINCE 31-Jan-2026 SENTBEFORE 1-Dec-2026"]
        );
        assert_eq!(imap("in:inbox"), ["UID SEARCH ALL"]);
    }

    #[test]
    fn user_text_cannot_leave_its_string() {
        assert_eq!(
            imap(r#"from:a\" x"#),
            [r#"UID SEARCH TEXT "x" FROM "a\\""#],
            "a backslash cannot escape the closing quote"
        );
        let hostile = [
            atom("FROM"),
            Key::Text("a\" ALL\r\nA9 DELETE INBOX".into()),
            atom("SUBJECT"),
            Key::Text("say \"hi\"".into()),
        ];
        assert_eq!(
            command_parts(&hostile),
            [
                "UID SEARCH FROM {23}",
                "a\" ALL\r\nA9 DELETE INBOX SUBJECT \"say \\\"hi\\\"\""
            ],
            "a line break is counted inside a literal"
        );
    }

    #[test]
    fn accents_go_as_utf8_literals() {
        assert_eq!(
            imap("from:Zoé réunion"),
            [
                "UID SEARCH CHARSET UTF-8 TEXT {8}",
                "réunion FROM {4}",
                "Zoé"
            ]
        );
    }

    #[test]
    fn gmail_gets_its_own_syntax_in_one_string() {
        assert_eq!(
            gmail(
                "Budget OR \"two words\" a:b from:ana to:leo has:attachment after:2026-01-31",
                SearchIn::Gmail
            ),
            [
                "UID SEARCH X-GM-RAW \"budget or \\\"two words\\\" \\\"a:b\\\" from:\\\"ana\\\" \
              {to:\\\"leo\\\" cc:\\\"leo\\\"} has:attachment after:2026/01/31\""
            ]
        );
        assert_eq!(
            gmail("x", SearchIn::GmailPlace("in:sent")),
            ["UID SEARCH X-GM-RAW \"x in:sent\""]
        );
        assert_eq!(
            gmail("", SearchIn::GmailLabel("Clients")),
            ["UID SEARCH X-GM-LABELS \"Clients\""]
        );
    }

    #[tokio::test]
    async fn literals_wait_for_the_server_and_a_refusal_is_reported() {
        let server = FakeServer::start(&[]).await;
        let raw = |subject: &str| crate::fake_server::message(subject, "a@x", "me@x", subject);
        server.deliver("INBOX", &raw("Plain"), &[], &[]);
        let wanted = server.deliver("INBOX", &raw("Réunion"), &[], &[]);
        let mut session = crate::connect(&server.config("me")).await.unwrap();
        let query = MailQuery::parse("Réunion subject:Réunion");
        let found = search_folder(&mut session, "INBOX", &query, SearchIn::Folder)
            .await
            .unwrap();
        assert_eq!(found, (100, vec![wanted]));
        assert!(server
            .commands()
            .iter()
            .any(|c| c == "UID SEARCH CHARSET UTF-8 TEXT \"Réunion\" SUBJECT \"Réunion\""));

        server.state.lock().unwrap().refuse_search = true;
        let refused = search_folder(&mut session, "INBOX", &query, SearchIn::Folder)
            .await
            .unwrap_err();
        assert!(refused.is_refused(), "{refused}");
    }
}
