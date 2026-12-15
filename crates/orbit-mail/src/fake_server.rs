//! A small in-memory IMAP server for tests: folders with SPECIAL-USE attributes, UIDs,
//! flags, Gmail labels, MOVE / COPY / UID EXPUNGE, CONDSTORE and QRESYNC (MODSEQ,
//! CHANGEDSINCE, VANISHED). Enough of RFC 3501 for Orbit's sync, nothing more.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::sync::{Arc, Mutex};

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::broadcast;

use crate::{Credential, Security, ServerConfig};

#[derive(Debug, Clone)]
pub struct FakeMessage {
    pub uid: u32,
    pub raw: Vec<u8>,
    pub flags: Vec<String>,
    pub labels: Vec<String>,
    pub modseq: u64,
}

#[derive(Debug, Clone)]
pub struct FakeFolder {
    pub name: String,
    pub attributes: Vec<String>,
    pub validity: u32,
    pub next_uid: u32,
    pub messages: Vec<FakeMessage>,
    /// Expunged UIDs with the MODSEQ of their removal, for VANISHED.
    pub expunged: Vec<(u32, u64)>,
}

#[derive(Debug, Default)]
pub struct Mailboxes {
    pub folders: Vec<FakeFolder>,
    pub capabilities: Vec<String>,
    pub modseq: u64,
    /// Every command received, without its tag.
    pub log: Vec<String>,
    /// UIDs whose content a body fetch leaves out, as a flaky server can.
    pub withheld: Vec<u32>,
    /// Every content search is answered NO.
    pub refuse_search: bool,
}

impl Mailboxes {
    fn folder(&mut self, name: &str) -> Option<&mut FakeFolder> {
        self.folders.iter_mut().find(|folder| folder.name == name)
    }

    fn has(&self, capability: &str) -> bool {
        self.capabilities.iter().any(|c| c == capability)
    }

    fn bump(&mut self) -> u64 {
        self.modseq += 1;
        self.modseq
    }

    fn add(&mut self, folder: &str, raw: Vec<u8>, flags: Vec<String>, labels: Vec<String>) -> u32 {
        let modseq = self.bump();
        let folder = self.folder(folder).expect("unknown folder");
        let uid = folder.next_uid;
        folder.next_uid += 1;
        folder.messages.push(FakeMessage {
            uid,
            raw,
            flags,
            labels,
            modseq,
        });
        uid
    }

    fn remove(&mut self, folder: &str, uid: u32) -> Option<FakeMessage> {
        let modseq = self.bump();
        let folder = self.folder(folder)?;
        let at = folder.messages.iter().position(|m| m.uid == uid)?;
        folder.expunged.push((uid, modseq));
        Some(folder.messages.remove(at))
    }
}

/// What a connection in IDLE is told about.
#[derive(Debug, Clone)]
enum Event {
    /// This folder changed: idling sessions on it get its message count.
    Changed(String),
    /// Every open connection is dropped, as a server restart or a network cut would.
    Hangup,
}

/// A running fake server on 127.0.0.1; every connection shares the same mailboxes.
#[derive(Clone)]
pub struct FakeServer {
    pub port: u16,
    pub state: Arc<Mutex<Mailboxes>>,
    events: broadcast::Sender<Event>,
}

impl FakeServer {
    /// Starts a server announcing `capabilities` (besides IMAP4rev1), with an empty INBOX.
    pub async fn start(capabilities: &[&str]) -> FakeServer {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(Mutex::new(Mailboxes {
            capabilities: capabilities.iter().map(|c| (*c).to_owned()).collect(),
            ..Mailboxes::default()
        }));
        let (events, _) = broadcast::channel(64);
        let server = FakeServer {
            port,
            state,
            events,
        };
        server.add_folder("INBOX", &[]);
        let shared = server.state.clone();
        let events = server.events.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(serve(stream, shared.clone(), events.clone()));
            }
        });
        server
    }

    pub fn config(&self, user: &str) -> ServerConfig {
        ServerConfig {
            host: "127.0.0.1".into(),
            port: self.port,
            security: Security::Plain,
            username: user.into(),
            credential: Credential::Password("secret".into()),
        }
    }

    pub fn add_folder(&self, name: &str, attributes: &[&str]) {
        let mut state = self.state.lock().unwrap();
        let validity = 100 + u32::try_from(state.folders.len()).unwrap();
        state.folders.push(FakeFolder {
            name: name.into(),
            attributes: attributes.iter().map(|a| (*a).to_owned()).collect(),
            validity,
            next_uid: 1,
            messages: Vec::new(),
            expunged: Vec::new(),
        });
    }

    /// Delivers a message; returns its UID. Connections idling on `folder` are told.
    pub fn deliver(&self, folder: &str, raw: &[u8], flags: &[&str], labels: &[&str]) -> u32 {
        let own = |items: &[&str]| items.iter().map(|item| (*item).to_owned()).collect();
        let uid = self
            .state
            .lock()
            .unwrap()
            .add(folder, raw.to_vec(), own(flags), own(labels));
        // No receiver (nobody idling) is fine.
        let _ = self.events.send(Event::Changed(folder.to_owned()));
        uid
    }

    /// Closes every open connection; new ones are still accepted.
    pub fn hang_up(&self) {
        let _ = self.events.send(Event::Hangup);
    }

    /// Moves a message as another device would; returns its new UID.
    pub fn move_to(&self, from: &str, uid: u32, to: &str) -> u32 {
        let mut state = self.state.lock().unwrap();
        let message = state.remove(from, uid).expect("no such message");
        state.add(to, message.raw, message.flags, message.labels)
    }

    pub fn expunge(&self, folder: &str, uid: u32) {
        self.state.lock().unwrap().remove(folder, uid);
    }

    pub fn set_flags(&self, folder: &str, uid: u32, flags: &[&str]) {
        let mut state = self.state.lock().unwrap();
        let modseq = state.bump();
        let message = state
            .folder(folder)
            .and_then(|f| f.messages.iter_mut().find(|m| m.uid == uid))
            .expect("no such message");
        message.flags = flags.iter().map(|f| (*f).to_owned()).collect();
        message.modseq = modseq;
    }

    pub fn set_labels(&self, folder: &str, uid: u32, labels: &[&str]) {
        let mut state = self.state.lock().unwrap();
        let modseq = state.bump();
        let message = state
            .folder(folder)
            .and_then(|f| f.messages.iter_mut().find(|m| m.uid == uid))
            .expect("no such message");
        message.labels = labels.iter().map(|l| (*l).to_owned()).collect();
        message.modseq = modseq;
    }

    pub fn flags(&self, folder: &str, uid: u32) -> Vec<String> {
        let mut state = self.state.lock().unwrap();
        state
            .folder(folder)
            .and_then(|f| f.messages.iter().find(|m| m.uid == uid))
            .map(|m| m.flags.clone())
            .unwrap_or_default()
    }

    /// The UIDs in `folder` of messages whose raw text contains `needle`.
    pub fn find(&self, folder: &str, needle: &str) -> Vec<u32> {
        let mut state = self.state.lock().unwrap();
        state
            .folder(folder)
            .map(|f| {
                f.messages
                    .iter()
                    .filter(|m| contains(&m.raw, needle))
                    .map(|m| m.uid)
                    .collect()
            })
            .unwrap_or_default()
    }

    /// New UIDVALIDITY, and the messages renumbered in reverse order (UID 1 becomes the last).
    pub fn renumber(&self, folder: &str) {
        let mut state = self.state.lock().unwrap();
        let folder = state.folder(folder).expect("unknown folder");
        folder.validity += 1000;
        let count = u32::try_from(folder.messages.len()).unwrap();
        for (index, message) in folder.messages.iter_mut().enumerate() {
            message.uid = count - u32::try_from(index).unwrap();
        }
        folder.messages.sort_by_key(|message| message.uid);
        folder.next_uid = count + 1;
        folder.expunged.clear();
    }

    /// A body fetch of `uid` returns nothing until called again with `false`.
    pub fn withhold(&self, uid: u32, withheld: bool) {
        let mut state = self.state.lock().unwrap();
        state.withheld.retain(|known| *known != uid);
        if withheld {
            state.withheld.push(uid);
        }
    }

    pub fn commands(&self) -> Vec<String> {
        self.state.lock().unwrap().log.clone()
    }

    pub fn clear_commands(&self) {
        self.state.lock().unwrap().log.clear();
    }
}

/// A plain-text message with a Message-ID, for tests.
pub fn message(id: &str, from: &str, to: &str, subject: &str) -> Vec<u8> {
    format!(
        "Message-ID: <{id}>\r\nFrom: {from}\r\nTo: {to}\r\nSubject: {subject}\r\n\
         Date: Tue, 1 Dec 2026 10:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nAbout {subject}.\r\n"
    )
    .into_bytes()
}

fn contains(haystack: &[u8], needle: &str) -> bool {
    haystack
        .windows(needle.len().max(1))
        .any(|window| window.eq_ignore_ascii_case(needle.as_bytes()))
}

/// Splits a command line into words, quoted strings and parenthesised groups.
fn tokens(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut chars = line.chars().peekable();
    while let Some(&c) = chars.peek() {
        match c {
            ' ' => {
                chars.next();
            }
            '"' => {
                chars.next();
                let mut word = String::new();
                while let Some(c) = chars.next() {
                    match c {
                        '\\' => word.extend(chars.next()),
                        '"' => break,
                        other => word.push(other),
                    }
                }
                out.push(word);
            }
            '(' => {
                let mut depth = 0;
                let mut group = String::new();
                for c in chars.by_ref() {
                    group.push(c);
                    match c {
                        '(' => depth += 1,
                        ')' => {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        _ => {}
                    }
                }
                out.push(group);
            }
            _ => {
                let mut word = String::new();
                while let Some(&c) = chars.peek() {
                    if c == ' ' {
                        break;
                    }
                    word.push(c);
                    chars.next();
                }
                out.push(word);
            }
        }
    }
    out
}

fn in_set(set: &str, uid: u32, max: u32) -> bool {
    set.split(',').any(|part| match part.split_once(':') {
        Some((low, high)) => {
            let bound = |text: &str| {
                if text == "*" {
                    max
                } else {
                    text.parse().unwrap_or(0)
                }
            };
            let (low, high) = (bound(low), bound(high));
            (low.min(high)..=low.max(high)).contains(&uid)
        }
        None => {
            (if part == "*" {
                max
            } else {
                part.parse().unwrap_or(0)
            }) == uid
        }
    })
}

fn quote(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

fn literal(name: &str, data: &[u8]) -> Vec<u8> {
    let mut out = format!(" {name} {{{}}}\r\n", data.len()).into_bytes();
    out.extend_from_slice(data);
    out
}

fn header_of(raw: &[u8]) -> Vec<u8> {
    let text = String::from_utf8_lossy(raw);
    let end = text.find("\r\n\r\n").map_or(text.len(), |at| at + 4);
    text[..end].as_bytes().to_vec()
}

fn message_id_header(raw: &[u8]) -> Vec<u8> {
    let text = String::from_utf8_lossy(raw);
    let line = text
        .lines()
        .find(|line| line.to_ascii_lowercase().starts_with("message-id:"))
        .unwrap_or("");
    format!("{line}\r\n\r\n").into_bytes()
}

struct Session {
    selected: Option<String>,
}

async fn serve(
    stream: tokio::net::TcpStream,
    state: Arc<Mutex<Mailboxes>>,
    events: broadcast::Sender<Event>,
) {
    let (reader, mut writer) = stream.into_split();
    let mut lines = BufReader::new(reader).lines();
    if writer.write_all(b"* OK fake IMAP ready\r\n").await.is_err() {
        return;
    }
    let mut session = Session { selected: None };
    let mut hangups = events.subscribe();
    loop {
        let line = tokio::select! {
            line = lines.next_line() => line,
            event = hangups.recv() => match event {
                Ok(Event::Hangup) => return,
                _ => continue,
            },
        };
        let Ok(Some(line)) = line else {
            return;
        };
        let (tag, command) = line.split_once(' ').unwrap_or((&line, ""));
        if command.eq_ignore_ascii_case("IDLE") && state.lock().unwrap().has("IDLE") {
            state.lock().unwrap().log.push(command.to_owned());
            let mut changes = events.subscribe();
            if writer.write_all(b"+ idling\r\n").await.is_err() {
                return;
            }
            loop {
                tokio::select! {
                    line = lines.next_line() => match line {
                        Ok(Some(done)) if done.eq_ignore_ascii_case("DONE") => break,
                        _ => return,
                    },
                    event = changes.recv() => match event {
                        Ok(Event::Changed(folder)) if session.selected.as_ref() == Some(&folder) => {
                            let count = state.lock().unwrap().folder(&folder).map_or(0, |f| f.messages.len());
                            if writer.write_all(format!("* {count} EXISTS\r\n").as_bytes()).await.is_err() {
                                return;
                            }
                        }
                        Ok(Event::Hangup) => return,
                        _ => {}
                    },
                }
            }
            if writer
                .write_all(format!("{tag} OK IDLE terminated\r\n").as_bytes())
                .await
                .is_err()
            {
                return;
            }
            continue;
        }
        if let Some(size) = append_literal(command) {
            if writer.write_all(b"+ Ready\r\n").await.is_err() {
                return;
            }
            let mut raw = vec![0; size];
            if lines.get_mut().read_exact(&mut raw).await.is_err() {
                return;
            }
            // The CRLF ending the command after the literal.
            if lines.next_line().await.is_err() {
                return;
            }
            let reply = append(&state, tag, command, raw);
            if writer.write_all(&reply).await.is_err() {
                return;
            }
            continue;
        }
        let mut command = command.to_owned();
        while let Some(size) = search_literal(&command) {
            if writer.write_all(b"+ Ready\r\n").await.is_err() {
                return;
            }
            let mut raw = vec![0; size];
            if lines.get_mut().read_exact(&mut raw).await.is_err() {
                return;
            }
            let Ok(Some(after)) = lines.next_line().await else {
                return;
            };
            let open = command.rfind('{').unwrap_or_default();
            command.truncate(open);
            command.push_str(&quote(&String::from_utf8_lossy(&raw)));
            command.push_str(&after);
        }
        let reply = answer(&state, &mut session, tag, &command);
        if writer.write_all(&reply).await.is_err() {
            return;
        }
        if command.eq_ignore_ascii_case("LOGOUT") {
            return;
        }
    }
}

/// The literal's size when a `UID SEARCH` command stops at one: `… FROM {4}`.
fn search_literal(command: &str) -> Option<usize> {
    if !command.to_ascii_uppercase().starts_with("UID SEARCH ") {
        return None;
    }
    let open = command.rfind('{')?;
    command[open + 1..].strip_suffix('}')?.parse().ok()
}

/// Reads one search key and says whether the message has it.
fn has_key(message: &FakeMessage, words: &mut std::slice::Iter<'_, String>, key: &str) -> bool {
    let raw = &message.raw;
    let line_has = |name: &str, value: &str| {
        String::from_utf8_lossy(&header_of(raw))
            .lines()
            .any(|line| {
                line.to_lowercase()
                    .starts_with(&format!("{}:", name.to_lowercase()))
                    && contains(line.as_bytes(), value)
            })
    };
    let has_flag = |wanted: &str| message.flags.iter().any(|flag| flag == wanted);
    let mut next = || words.next().cloned().unwrap_or_default();
    match key {
        "ALL" => true,
        "UNSEEN" => !has_flag("\\Seen"),
        "FLAGGED" => has_flag("\\Flagged"),
        "TEXT" => contains(raw, &next()),
        "FROM" | "TO" | "CC" | "SUBJECT" => line_has(key, &next()),
        "HEADER" => {
            let name = next();
            line_has(&name, &next())
        }
        "X-GM-LABELS" => {
            let label = next();
            message.labels.contains(&label)
        }
        "X-GM-RAW" => next()
            .split_whitespace()
            .filter(|word| !word.contains(':'))
            .all(|word| contains(raw, word.trim_matches('"'))),
        "OR" => {
            let first = next();
            let left = has_key(message, words, &first);
            let second = words.next().cloned().unwrap_or_default();
            has_key(message, words, &second) | left
        }
        other => panic!("search key not handled: {other}"),
    }
}

fn matches_search(message: &FakeMessage, keys: &[String]) -> bool {
    let keys = match keys.first().map(String::as_str) {
        Some("CHARSET") => &keys[2..],
        _ => keys,
    };
    let mut words = keys.iter();
    let mut all = true;
    while let Some(key) = words.next() {
        all &= has_key(message, &mut words, key);
    }
    all
}

/// The literal's size of an `APPEND folder (flags) {size}` command.
fn append_literal(command: &str) -> Option<usize> {
    if !command.to_ascii_uppercase().starts_with("APPEND ") {
        return None;
    }
    let open = command.rfind('{')?;
    command[open + 1..].strip_suffix('}')?.parse().ok()
}

fn append(state: &Arc<Mutex<Mailboxes>>, tag: &str, command: &str, raw: Vec<u8>) -> Vec<u8> {
    let mut state = state.lock().unwrap();
    state.log.push(command.to_owned());
    let words = tokens(command);
    let folder = words.get(1).cloned().unwrap_or_default();
    if state.folder(&folder).is_none() {
        return format!("{tag} NO [TRYCREATE] no such folder\r\n").into_bytes();
    }
    let flags = words
        .get(2)
        .filter(|group| group.starts_with('('))
        .map(|group| {
            group
                .trim_matches(|c| c == '(' || c == ')')
                .split_whitespace()
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    state.add(&folder, raw, flags, Vec::new());
    format!("{tag} OK APPEND completed\r\n").into_bytes()
}

fn answer(
    state: &Arc<Mutex<Mailboxes>>,
    session: &mut Session,
    tag: &str,
    command: &str,
) -> Vec<u8> {
    let mut state = state.lock().unwrap();
    state.log.push(command.to_owned());
    let words = tokens(command);
    let verb = words
        .first()
        .map(|w| w.to_ascii_uppercase())
        .unwrap_or_default();
    let mut out: Vec<u8> = Vec::new();
    let ok = |out: &mut Vec<u8>, text: &str| {
        out.extend_from_slice(format!("{tag} OK {text}\r\n").as_bytes());
    };
    let no = |out: &mut Vec<u8>, text: &str| {
        out.extend_from_slice(format!("{tag} NO {text}\r\n").as_bytes());
    };
    match verb.as_str() {
        "CAPABILITY" => {
            let extra = state.capabilities.join(" ");
            out.extend_from_slice(format!("* CAPABILITY IMAP4rev1 {extra}\r\n").as_bytes());
            ok(&mut out, "done");
        }
        "LOGIN" | "NOOP" | "CHECK" => ok(&mut out, "done"),
        "LOGOUT" => {
            out.extend_from_slice(b"* BYE bye\r\n");
            ok(&mut out, "done");
        }
        "ENABLE" => {
            out.extend_from_slice(b"* ENABLED QRESYNC\r\n");
            ok(&mut out, "done");
        }
        "LIST" => {
            for folder in &state.folders {
                let attributes = folder.attributes.join(" ");
                out.extend_from_slice(
                    format!("* LIST ({attributes}) \"/\" {}\r\n", quote(&folder.name)).as_bytes(),
                );
            }
            ok(&mut out, "done");
        }
        "CREATE" => {
            let name = words.get(1).cloned().unwrap_or_default();
            if state.folders.iter().any(|f| f.name == name) {
                no(&mut out, "exists");
            } else {
                let validity = 100 + u32::try_from(state.folders.len()).unwrap();
                state.folders.push(FakeFolder {
                    name,
                    attributes: Vec::new(),
                    validity,
                    next_uid: 1,
                    messages: Vec::new(),
                    expunged: Vec::new(),
                });
                ok(&mut out, "created");
            }
        }
        "SELECT" | "EXAMINE" => {
            let name = words.get(1).cloned().unwrap_or_default();
            let condstore = state.has("CONDSTORE") || state.has("QRESYNC");
            let modseq = state.modseq.max(1);
            match state.folder(&name) {
                Some(folder) => {
                    out.extend_from_slice(
                        format!(
                            "* {} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY {}] ok\r\n* OK [UIDNEXT {}] ok\r\n",
                            folder.messages.len(),
                            folder.validity,
                            folder.next_uid
                        )
                        .as_bytes(),
                    );
                    if condstore {
                        out.extend_from_slice(
                            format!("* OK [HIGHESTMODSEQ {modseq}] ok\r\n").as_bytes(),
                        );
                    }
                    session.selected = Some(name);
                    ok(&mut out, "[READ-WRITE] selected");
                }
                None => {
                    session.selected = None;
                    no(&mut out, "[NONEXISTENT] no such folder");
                }
            }
        }
        "UID" => uid_command(&mut state, session, &words[1..], &mut out, tag),
        "FETCH" => {
            // By position: turned into the matching UIDs.
            let positions = words.get(1).cloned().unwrap_or_default();
            let uids: Vec<String> = session
                .selected
                .clone()
                .and_then(|name| state.folder(&name).map(|f| f.messages.clone()))
                .unwrap_or_default()
                .iter()
                .enumerate()
                .filter(|(index, _)| {
                    in_set(&positions, u32::try_from(index + 1).unwrap(), u32::MAX)
                })
                .map(|(_, m)| m.uid.to_string())
                .collect();
            let mut rest = vec!["FETCH".to_owned(), uids.join(",")];
            rest.extend(words.iter().skip(2).cloned());
            if uids.is_empty() {
                ok(&mut out, "nothing");
            } else {
                uid_command(&mut state, session, &rest, &mut out, tag);
            }
        }
        _ => out.extend_from_slice(format!("{tag} BAD unknown command\r\n").as_bytes()),
    }
    out
}

fn uid_command(
    state: &mut Mailboxes,
    session: &Session,
    words: &[String],
    out: &mut Vec<u8>,
    tag: &str,
) {
    let Some(selected) = session.selected.clone() else {
        out.extend_from_slice(format!("{tag} BAD nothing selected\r\n").as_bytes());
        return;
    };
    let verb = words
        .first()
        .map(|w| w.to_ascii_uppercase())
        .unwrap_or_default();
    let set = words.get(1).cloned().unwrap_or_default();
    let gmail = state.has("X-GM-EXT-1");
    let can_move = state.has("MOVE");
    let condstore = state.has("CONDSTORE") || state.has("QRESYNC");
    let max = state
        .folder(&selected)
        .and_then(|f| f.messages.last().map(|m| m.uid))
        .unwrap_or(0);
    let done = |out: &mut Vec<u8>| out.extend_from_slice(format!("{tag} OK done\r\n").as_bytes());
    match verb.as_str() {
        "FETCH" => {
            let items = words
                .get(2)
                .cloned()
                .unwrap_or_default()
                .to_ascii_uppercase();
            let modifiers = words
                .get(3)
                .cloned()
                .unwrap_or_default()
                .to_ascii_uppercase();
            let since: Option<u64> = modifiers
                .split_whitespace()
                .skip_while(|w| !w.contains("CHANGEDSINCE"))
                .nth(1)
                .and_then(|n| n.trim_end_matches(')').parse().ok());
            let folder = state.folder(&selected).unwrap().clone();
            if modifiers.contains("VANISHED") {
                let gone: Vec<String> = folder
                    .expunged
                    .iter()
                    .filter(|(uid, at)| {
                        in_set(&set, *uid, u32::MAX) && since.is_none_or(|s| *at > s)
                    })
                    .map(|(uid, _)| uid.to_string())
                    .collect();
                if !gone.is_empty() {
                    out.extend_from_slice(
                        format!("* VANISHED (EARLIER) {}\r\n", gone.join(",")).as_bytes(),
                    );
                }
            }
            let withheld = state.withheld.clone();
            for (index, message) in folder.messages.iter().enumerate() {
                if !in_set(&set, message.uid, max) || since.is_some_and(|s| message.modseq <= s) {
                    continue;
                }
                if items.contains("BODY.PEEK[]") && withheld.contains(&message.uid) {
                    continue;
                }
                let mut line = format!(
                    "* {} FETCH (UID {} FLAGS ({})",
                    index + 1,
                    message.uid,
                    message.flags.join(" ")
                )
                .into_bytes();
                if items.contains("RFC822.SIZE") {
                    line.extend_from_slice(
                        format!(" RFC822.SIZE {}", message.raw.len()).as_bytes(),
                    );
                }
                if gmail && items.contains("X-GM-LABELS") {
                    let labels: Vec<String> = message.labels.iter().map(|l| quote(l)).collect();
                    line.extend_from_slice(
                        format!(" X-GM-LABELS ({})", labels.join(" ")).as_bytes(),
                    );
                }
                if condstore && (since.is_some() || items.contains("MODSEQ")) {
                    line.extend_from_slice(format!(" MODSEQ ({})", message.modseq).as_bytes());
                }
                if items.contains("HEADER.FIELDS") {
                    line.extend(literal(
                        "BODY[HEADER.FIELDS (MESSAGE-ID)]",
                        &message_id_header(&message.raw),
                    ));
                } else if items.contains("BODY.PEEK[HEADER]") {
                    line.extend(literal("BODY[HEADER]", &header_of(&message.raw)));
                } else if items.contains("BODY.PEEK[]") {
                    line.extend(literal("BODY[]", &message.raw));
                }
                line.extend_from_slice(b")\r\n");
                out.extend(line);
            }
            done(out);
        }
        "SEARCH" if state.refuse_search => {
            out.extend_from_slice(format!("{tag} NO search refused\r\n").as_bytes());
        }
        "SEARCH" => {
            let query = words[1..].join(" ");
            let folder = state.folder(&selected).unwrap();
            let found: Vec<String> = if let Some(range) = query.strip_prefix("UID ") {
                folder
                    .messages
                    .iter()
                    .filter(|m| in_set(range, m.uid, max))
                    .map(|m| m.uid.to_string())
                    .collect()
            } else if let Some(at) = query.to_ascii_uppercase().find("MESSAGE-ID") {
                let wanted = query[at + "MESSAGE-ID".len()..].trim().to_owned();
                folder
                    .messages
                    .iter()
                    .filter(|m| contains(&message_id_header(&m.raw), &wanted))
                    .map(|m| m.uid.to_string())
                    .collect()
            } else {
                folder
                    .messages
                    .iter()
                    .filter(|m| matches_search(m, &words[1..]))
                    .map(|m| m.uid.to_string())
                    .collect()
            };
            out.extend_from_slice(format!("* SEARCH {}\r\n", found.join(" ")).as_bytes());
            done(out);
        }
        "STORE" => {
            let change = words.get(2).cloned().unwrap_or_default();
            let flags: Vec<String> = words
                .get(3)
                .map(|group| {
                    group
                        .trim_matches(['(', ')'])
                        .split_whitespace()
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let modseq = state.bump();
            let folder = state.folder(&selected).unwrap();
            for message in folder
                .messages
                .iter_mut()
                .filter(|m| in_set(&set, m.uid, max))
            {
                for flag in &flags {
                    message.flags.retain(|f| f != flag);
                    if change.starts_with('+') {
                        message.flags.push(flag.clone());
                    }
                }
                message.modseq = modseq;
            }
            done(out);
        }
        "COPY" | "MOVE" => {
            if verb == "MOVE" && !can_move {
                out.extend_from_slice(format!("{tag} BAD no MOVE here\r\n").as_bytes());
                return;
            }
            let target = words.get(2).cloned().unwrap_or_default();
            if !state.folders.iter().any(|f| f.name == target) {
                out.extend_from_slice(
                    format!("{tag} NO [TRYCREATE] no such folder\r\n").as_bytes(),
                );
                return;
            }
            let picked: Vec<FakeMessage> = state
                .folder(&selected)
                .unwrap()
                .messages
                .iter()
                .filter(|m| in_set(&set, m.uid, max))
                .cloned()
                .collect();
            for message in picked {
                if verb == "MOVE" {
                    state.remove(&selected, message.uid);
                }
                state.add(&target, message.raw, message.flags, message.labels);
            }
            done(out);
        }
        "EXPUNGE" => {
            let gone: Vec<u32> = state
                .folder(&selected)
                .unwrap()
                .messages
                .iter()
                .filter(|m| in_set(&set, m.uid, max) && m.flags.iter().any(|f| f == "\\Deleted"))
                .map(|m| m.uid)
                .collect();
            for uid in gone {
                state.remove(&selected, uid);
            }
            done(out);
        }
        _ => out.extend_from_slice(format!("{tag} BAD unknown UID command\r\n").as_bytes()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imap::{
        connect, features, find_folders, list_changes, list_older, move_message, set_flag,
        FolderRole, FolderState, MailFlag, Removed,
    };

    #[tokio::test]
    async fn lists_the_page_of_history_below_a_uid() {
        let server = FakeServer::start(&[]).await;
        for n in 1..=6 {
            server.deliver(
                "INBOX",
                &message(&format!("{n}@x"), "a@x", "me@x", "Old"),
                &[],
                &[],
            );
        }
        server.expunge("INBOX", 2);
        let mut session = connect(&server.config("me")).await.unwrap();
        let (validity, older) = list_older(&mut session, "INBOX", 5, 2, false)
            .await
            .unwrap();
        assert_eq!(validity, 100);
        let uids: Vec<u32> = older.iter().map(|m| m.uid).collect();
        assert_eq!(uids, [3, 4]);
        let (_, older) = list_older(&mut session, "INBOX", 3, 10, false)
            .await
            .unwrap();
        assert_eq!(older.iter().map(|m| m.uid).collect::<Vec<_>>(), [1]);
        let (_, none) = list_older(&mut session, "INBOX", 1, 10, false)
            .await
            .unwrap();
        assert!(none.is_empty());
    }

    async fn dovecot(capabilities: &[&str]) -> FakeServer {
        let server = FakeServer::start(capabilities).await;
        for (name, attributes) in [
            ("Sent", &["\\Sent"][..]),
            ("Drafts", &["\\Drafts"]),
            ("Archive", &["\\Archive"]),
            ("Junk", &["\\Junk"]),
            ("Trash", &["\\Trash"]),
            ("Projects", &["\\HasChildren"]),
            ("Projects/2026", &[]),
            ("Virtual/All", &["\\All"]),
            ("Virtual/Flagged", &["\\Flagged"]),
        ] {
            server.add_folder(name, attributes);
        }
        server
    }

    #[tokio::test]
    async fn finds_special_folders_and_user_folders_and_skips_virtual_ones() {
        let server = dovecot(&[]).await;
        let mut session = connect(&server.config("me")).await.unwrap();
        let folders = find_folders(&mut session).await.unwrap();
        let named: Vec<(&str, Option<FolderRole>)> =
            folders.iter().map(|f| (f.name.as_str(), f.role)).collect();
        assert_eq!(
            named,
            [
                ("INBOX", Some(FolderRole::Inbox)),
                ("Sent", Some(FolderRole::Sent)),
                ("Drafts", Some(FolderRole::Drafts)),
                ("Archive", Some(FolderRole::Archive)),
                ("Junk", Some(FolderRole::Junk)),
                ("Trash", Some(FolderRole::Trash)),
                ("Projects", None),
                ("Projects/2026", None),
            ]
        );
        assert_eq!(folders[7].delimiter.as_deref(), Some("/"));
    }

    #[tokio::test]
    async fn without_special_use_the_usual_names_are_recognised() {
        let server = FakeServer::start(&[]).await;
        for name in ["Sent Items", "Junk Email", "Deleted Items", "Drafts"] {
            server.add_folder(name, &[]);
        }
        let mut session = connect(&server.config("me")).await.unwrap();
        let roles: Vec<Option<FolderRole>> = find_folders(&mut session)
            .await
            .unwrap()
            .iter()
            .map(|f| f.role)
            .collect();
        assert_eq!(
            roles,
            [
                Some(FolderRole::Inbox),
                Some(FolderRole::Sent),
                Some(FolderRole::Junk),
                Some(FolderRole::Trash),
                Some(FolderRole::Drafts),
            ]
        );
    }

    fn state_of(listing: &crate::imap::Listing, last_uid: u32) -> FolderState {
        FolderState {
            last_uid,
            ..listing.state
        }
    }

    #[tokio::test]
    async fn condstore_skips_an_unchanged_folder_and_relists_a_changed_one() {
        let server = dovecot(&["CONDSTORE"]).await;
        let first = server.deliver(
            "Projects",
            &message("a@x", "a@x.ch", "me@x.ch", "A"),
            &[],
            &[],
        );
        let mut session = connect(&server.config("me")).await.unwrap();
        let found = features(&mut session).await.unwrap();
        assert!(found.condstore && !found.qresync);
        let listing = list_changes(
            &mut session,
            "Projects",
            &FolderState::default(),
            1,
            &found,
            1000,
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(listing.messages.len(), 1);
        let known = state_of(&listing, first);

        server.clear_commands();
        let again = list_changes(&mut session, "Projects", &known, 1, &found, 1000)
            .await
            .unwrap();
        assert!(again.is_none(), "nothing changed: nothing fetched");
        assert!(server.commands().iter().all(|c| !c.contains("FETCH")));

        server.set_flags("Projects", first, &["\\Seen"]);
        let changed = list_changes(&mut session, "Projects", &known, 1, &found, 1000)
            .await
            .unwrap()
            .unwrap();
        assert!(changed.messages[0].seen);
        assert_eq!(changed.removed, Removed::Unlisted { from_uid: 1 });
    }

    #[tokio::test]
    async fn qresync_fetches_only_changes_and_reports_expunged_mail() {
        let server = dovecot(&["CONDSTORE", "QRESYNC"]).await;
        let raw = |id: &str| message(id, "a@x.ch", "me@x.ch", id);
        let kept = server.deliver("INBOX", &raw("k@x"), &[], &[]);
        let read = server.deliver("INBOX", &raw("r@x"), &[], &[]);
        let deleted = server.deliver("INBOX", &raw("d@x"), &[], &[]);
        let mut session = connect(&server.config("me")).await.unwrap();
        let found = features(&mut session).await.unwrap();
        assert!(found.qresync);
        let listing = list_changes(
            &mut session,
            "INBOX",
            &FolderState::default(),
            1,
            &found,
            1000,
        )
        .await
        .unwrap()
        .unwrap();
        let known = state_of(&listing, deleted);

        server.set_flags("INBOX", read, &["\\Seen"]);
        server.expunge("INBOX", deleted);
        let fresh = server.deliver("INBOX", &raw("n@x"), &[], &[]);
        let changes = list_changes(&mut session, "INBOX", &known, kept, &found, 1000)
            .await
            .unwrap()
            .unwrap();
        let uids: Vec<u32> = changes.messages.iter().map(|m| m.uid).collect();
        assert_eq!(uids, [read, fresh], "the untouched message is not listed");
        assert_eq!(changes.removed, Removed::Vanished(vec![deleted]));
        assert!(server
            .commands()
            .iter()
            .any(|c| c.contains("CHANGEDSINCE") && c.contains("VANISHED")));
    }

    #[tokio::test]
    async fn moves_with_move_else_copy_and_expunge_of_that_uid_only() {
        let with_move = dovecot(&["MOVE", "UIDPLUS"]).await;
        let uid = with_move.deliver("INBOX", &message("a@x", "a@x.ch", "me@x.ch", "A"), &[], &[]);
        let mut session = connect(&with_move.config("me")).await.unwrap();
        move_message(&mut session, "INBOX", uid, "Projects/2026")
            .await
            .unwrap();
        assert_eq!(with_move.find("Projects/2026", "a@x").len(), 1);
        assert!(with_move.find("INBOX", "a@x").is_empty());

        let without = dovecot(&["UIDPLUS"]).await;
        let uid = without.deliver("INBOX", &message("b@x", "a@x.ch", "me@x.ch", "B"), &[], &[]);
        let other = without.deliver(
            "INBOX",
            &message("c@x", "a@x.ch", "me@x.ch", "C"),
            &["\\Deleted"],
            &[],
        );
        let mut session = connect(&without.config("me")).await.unwrap();
        move_message(&mut session, "INBOX", uid, "Archive")
            .await
            .unwrap();
        assert_eq!(without.find("Archive", "b@x").len(), 1);
        assert_eq!(
            without.find("INBOX", "c@x"),
            [other],
            "another client's deleted mail is not expunged"
        );
        assert!(without.commands().iter().all(|c| !c.contains("MOVE")));

        let neither = dovecot(&[]).await;
        let uid = neither.deliver("INBOX", &message("d@x", "a@x.ch", "me@x.ch", "D"), &[], &[]);
        let mut session = connect(&neither.config("me")).await.unwrap();
        assert!(move_message(&mut session, "INBOX", uid, "Archive")
            .await
            .is_err());
        assert_eq!(neither.find("INBOX", "d@x"), [uid]);
    }

    #[tokio::test]
    async fn flags_reach_the_server() {
        let server = dovecot(&[]).await;
        let uid = server.deliver(
            "INBOX",
            &message("a@x", "a@x.ch", "me@x.ch", "A"),
            &["\\Seen"],
            &[],
        );
        let mut session = connect(&server.config("me")).await.unwrap();
        set_flag(&mut session, "INBOX", uid, MailFlag::Answered, true)
            .await
            .unwrap();
        set_flag(&mut session, "INBOX", uid, MailFlag::Seen, false)
            .await
            .unwrap();
        assert_eq!(server.flags("INBOX", uid), ["\\Answered"]);
    }
}
