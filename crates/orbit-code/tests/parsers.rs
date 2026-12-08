#![allow(clippy::unwrap_used)]

//! The three parsers on recorded output. The fixtures are written from each CLI's documented
//! shapes (Claude Code stream-json, the Codex app-server README, opencode's v2 OpenAPI spec),
//! not captured from a real run: Orbit never runs a real agent in its tests.

use orbit_ai::sse::SseReader;
use orbit_code::{ClaudeParser, CodexParser, Item, OpencodeParser, Parsed};
use serde_json::Value;

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

fn fixture(name: &str) -> String {
    std::fs::read_to_string(format!("{FIXTURES}/{name}")).unwrap()
}

fn tool(id: &str, name: &str, input: &str) -> Parsed {
    Parsed::Item(Item::Tool {
        id: id.into(),
        name: name.into(),
        input: input.into(),
        output: None,
        error: false,
    })
}

fn text(words: &str) -> Parsed {
    Parsed::Item(Item::Text { text: words.into() })
}

#[test]
fn claude_stream_json_becomes_items() {
    let mut parser = ClaudeParser::default();
    let parsed: Vec<Parsed> = fixture("claude.jsonl")
        .lines()
        .flat_map(|line| parser.line(line))
        .collect();
    let edit_input = "{\n  \"file_path\": \"/repo/src/parse.rs\",\n  \"new_string\": \"b\",\n  \"old_string\": \"a\"\n}";
    assert_eq!(
        parsed,
        [
            Parsed::SessionId("0b9c8f5e-3f0e-4d7a-9a51-6a2f6c1d2e3f".into()),
            Parsed::Delta("Looking ".into()),
            Parsed::Delta("at it.".into()),
            text("Looking at it."),
            tool("toolu_1", "Bash", "{\n  \"command\": \"cargo test\"\n}"),
            Parsed::ToolOutput {
                id: "toolu_1".into(),
                output: "1 failed".into(),
                error: true
            },
            tool("toolu_2", "Edit", edit_input),
            Parsed::ToolOutput {
                id: "toolu_2".into(),
                output: "The file was updated.".into(),
                error: false
            },
            Parsed::Item(Item::FileEdit {
                path: "/repo/src/parse.rs".into()
            }),
            text("Fixed the parser."),
            Parsed::Item(Item::Result { error: false }),
            Parsed::Done,
        ]
    );
}

#[test]
fn a_failed_claude_turn_says_why() {
    let mut parser = ClaudeParser::default();
    let parsed = parser.line(
        r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["Not logged in"],"session_id":"x"}"#,
    );
    assert_eq!(
        parsed[0],
        Parsed::Item(Item::Error {
            text: "The coding agent reported an error.".into(),
            detail: Some("Not logged in".into())
        })
    );
    assert_eq!(parsed[2], Parsed::Done);
    assert!(parser.line("not json").is_empty());
}

#[test]
fn codex_notifications_become_items() {
    let mut parser = CodexParser;
    let parsed: Vec<Parsed> = fixture("codex.jsonl")
        .lines()
        .flat_map(|line| parser.notification(&serde_json::from_str::<Value>(line).unwrap()))
        .collect();
    assert_eq!(
        parsed,
        [
            tool("item_1", "command", "cargo test"),
            Parsed::ToolOutput {
                id: "item_1".into(),
                output: "1 failed".into(),
                error: true
            },
            Parsed::Item(Item::FileEdit {
                path: "src/parse.rs".into()
            }),
            Parsed::Delta("Fixed ".into()),
            text("Fixed the parser."),
            Parsed::Item(Item::Result { error: false }),
            Parsed::Done,
        ]
    );
}

#[test]
fn opencode_events_of_this_session_become_items() {
    let mut reader = SseReader::default();
    let mut parser = OpencodeParser::new("ses_1");
    let raw = fixture("opencode.sse");
    // Network chunks cut events anywhere.
    let (a, b) = raw.as_bytes().split_at(raw.len() / 3);
    let parsed: Vec<Parsed> = [a, b]
        .into_iter()
        .flat_map(|chunk| reader.push(chunk))
        .flat_map(|event| parser.event(&serde_json::from_str::<Value>(&event.data).unwrap()))
        .collect();
    assert_eq!(
        parsed,
        [
            tool("call_1", "bash", "{\n  \"command\": \"cargo test\"\n}"),
            Parsed::ToolOutput {
                id: "call_1".into(),
                output: "1 failed".into(),
                error: true
            },
            Parsed::Item(Item::FileEdit {
                path: "src/parse.rs".into()
            }),
            Parsed::Delta("Fixed ".into()),
            text("Fixed the parser."),
            Parsed::Item(Item::Result { error: false }),
            Parsed::Done,
        ]
    );
}
