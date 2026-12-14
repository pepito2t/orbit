#![allow(clippy::unwrap_used, clippy::expect_used)] // Test helpers are not `#[test]` fns.

use std::sync::{Arc, Mutex};

use orbit_core::{KanbanBoard, KanbanCard, KanbanCardChanges, KanbanColumn, KanbanContent};
use orbit_mcp::{Kanban, KanbanFuture, OrbitServer};
use orbit_store::Store;
use rmcp::ServiceExt;
use serde_json::{json, Value};
use tokio::io::{
    AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines, ReadHalf, WriteHalf,
};

/// A fake MCP client speaking raw JSON-RPC lines, as Claude Code does over stdio.
struct Client {
    writer: WriteHalf<DuplexStream>,
    lines: Lines<BufReader<ReadHalf<DuplexStream>>>,
    next_id: u64,
}

impl Client {
    async fn send(&mut self, message: Value) {
        let mut line = message.to_string();
        line.push('\n');
        self.writer.write_all(line.as_bytes()).await.unwrap();
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let id = self.next_id;
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
            .await;
        loop {
            let line = self
                .lines
                .next_line()
                .await
                .unwrap()
                .expect("server closed");
            let message: Value = serde_json::from_str(&line).unwrap();
            if message["id"] == json!(id) {
                return message;
            }
        }
    }

    /// Calls a tool and returns its text result parsed as JSON, or the error text.
    async fn call(&mut self, tool: &str, arguments: Value) -> Result<Value, String> {
        let response = self
            .request("tools/call", json!({"name": tool, "arguments": arguments}))
            .await;
        let result = &response["result"];
        let text = result["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        if result["isError"] == json!(true) {
            Err(text)
        } else {
            Ok(serde_json::from_str(&text).unwrap())
        }
    }
}

async fn connect() -> Client {
    connect_to(Store::in_memory().await.unwrap()).await
}

async fn connect_to(store: Store) -> Client {
    let (client_side, server_side) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move {
        let running = OrbitServer::new(store).serve(server_side).await.unwrap();
        let _ = running.waiting().await;
    });
    let (reader, writer) = tokio::io::split(client_side);
    let mut client = Client {
        writer,
        lines: BufReader::new(reader).lines(),
        next_id: 0,
    };
    let init = client
        .request(
            "initialize",
            json!({
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "test", "version": "1"}
            }),
        )
        .await;
    assert_eq!(init["result"]["serverInfo"]["name"], "orbit");
    assert!(init["result"]["instructions"]
        .as_str()
        .unwrap()
        .contains("orbit://block/"));
    client
        .send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
        .await;
    client
}

#[tokio::test]
async fn lists_every_tool() {
    let mut client = connect().await;
    let tools = client.request("tools/list", json!({})).await;
    let mut names: Vec<&str> = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "append_to_doc",
            "archive_card",
            "create_card",
            "create_doc",
            "list_boards",
            "list_cards",
            "move_card",
            "read_block",
            "search_blocks"
        ]
    );
}

#[tokio::test]
async fn creates_docs_and_follows_mentions() {
    let mut client = connect().await;

    let target = client
        .call("create_doc", json!({"title": "Préparer la démo"}))
        .await
        .unwrap();
    let target_id = target["id"].as_str().unwrap().to_owned();

    let doc = client
        .call(
            "create_doc",
            json!({
                "title": "Plan de la semaine",
                "markdown": format!("Lundi : [Préparer la démo](orbit://block/{target_id}).")
            }),
        )
        .await
        .unwrap();
    let doc_id = doc["id"].as_str().unwrap().to_owned();

    let read = client
        .call("read_block", json!({"id": target_id}))
        .await
        .unwrap();
    assert_eq!(read["backlinks"][0]["id"], json!(doc_id));
    assert_eq!(read["backlinks"][0]["context"], "Lundi : Préparer la démo.");

    let found = client
        .call("search_blocks", json!({"query": "preparer"}))
        .await
        .unwrap();
    assert_eq!(found[0]["id"], json!(target_id));

    client
        .call(
            "append_to_doc",
            json!({"id": doc_id, "markdown": "Mardi : revue."}),
        )
        .await
        .unwrap();
    let doc = client
        .call("read_block", json!({"id": doc_id}))
        .await
        .unwrap();
    assert!(doc["markdown"]
        .as_str()
        .unwrap()
        .ends_with("Mardi : revue."));
    assert_eq!(
        doc["mentions"][0]["id"],
        json!(target_id),
        "earlier mentions survive the append"
    );
}

#[tokio::test]
async fn explains_bad_input_instead_of_failing_silently() {
    let mut client = connect().await;
    let error = client
        .call("read_block", json!({"id": "nope"}))
        .await
        .unwrap_err();
    assert!(error.contains("not a block id"), "{error}");
    let error = client
        .call("list_cards", json!({"board": "../members/me"}))
        .await
        .unwrap_err();
    assert!(error.contains("not a Trello board id"), "{error}");
}

#[tokio::test]
async fn old_orbit_tasks_are_hidden() {
    use orbit_core::ports::BlockRepository;
    use orbit_core::{Block, BlockKind, OffsetDateTime};
    let store = Store::in_memory().await.unwrap();
    let task = Block::new(BlockKind::Task, "Budget task", OffsetDateTime::now_utc());
    store.blocks().insert(&task).await.unwrap();
    let mut client = connect_to(store).await;

    let recent = client
        .call("search_blocks", json!({"query": ""}))
        .await
        .unwrap();
    assert_eq!(recent, json!([]));
    let found = client
        .call("search_blocks", json!({"query": "budget"}))
        .await
        .unwrap();
    assert_eq!(found, json!([]));
    let by_kind = client
        .call("search_blocks", json!({"query": "", "kind": "task"}))
        .await;
    assert!(by_kind.unwrap_err().contains("Trello"));
    let read = client
        .call("read_block", json!({"id": task.id.to_string()}))
        .await;
    assert!(read.unwrap_err().contains("Trello"));
}

#[tokio::test]
async fn mail_is_never_shared() {
    use orbit_core::ports::BlockRepository;
    let store = Store::in_memory().await.unwrap();
    let mail = orbit_core::Block::new(
        orbit_core::BlockKind::MailThread,
        "Salaire confidentiel",
        orbit_core::OffsetDateTime::now_utc(),
    );
    store.blocks().insert(&mail).await.unwrap();
    let mut client = connect_to(store).await;

    let recent = client
        .call("search_blocks", json!({"query": ""}))
        .await
        .unwrap();
    assert_eq!(recent, json!([]));
    let found = client
        .call("search_blocks", json!({"query": "salaire"}))
        .await
        .unwrap();
    assert_eq!(found, json!([]));
    let by_kind = client
        .call("search_blocks", json!({"query": "", "kind": "mail_thread"}))
        .await;
    assert!(by_kind.unwrap_err().contains("not shared"));
    let read = client
        .call("read_block", json!({"id": mail.id.to_string()}))
        .await;
    assert!(read.unwrap_err().contains("not shared"));
}

#[tokio::test]
async fn in_app_callers_get_the_same_tools_and_checks() {
    let store = orbit_store::Store::in_memory().await.unwrap();
    let tools = orbit_mcp::OrbitServer::tools();
    assert_eq!(tools.len(), 9);
    let create = tools.iter().find(|tool| tool.name == "create_doc").unwrap();
    assert!(create.writes);
    assert_eq!(create.schema["type"], "object");
    assert!(
        !tools
            .iter()
            .find(|tool| tool.name == "search_blocks")
            .unwrap()
            .writes
    );

    let server = orbit_mcp::OrbitServer::new(store);
    let made = server
        .call(
            "create_doc",
            serde_json::json!({ "title": "Valider le budget" }),
        )
        .await
        .unwrap();
    assert!(made.contains("Valider le budget"));
    let wrong = server
        .call("create_doc", serde_json::json!({ "titre": 3 }))
        .await
        .unwrap_err();
    assert!(wrong.starts_with("invalid input"));
    assert!(server
        .call("send_mail", serde_json::json!({}))
        .await
        .is_err());
    let unplugged = server
        .call("list_boards", serde_json::json!({}))
        .await
        .unwrap_err();
    assert!(unplugged.contains("not connected"), "{unplugged}");
}

/// A board service in memory: one board, lists `l1` and `l2`, and the cards made on it.
#[derive(Default)]
struct FakeKanban {
    cards: Mutex<Vec<KanbanCard>>,
    default_list: Option<String>,
}

fn ready<'a, T: Send + 'a>(value: Result<T, String>) -> KanbanFuture<'a, T> {
    Box::pin(async move { value })
}

impl Kanban for FakeKanban {
    fn boards(&self) -> KanbanFuture<'_, Vec<KanbanBoard>> {
        ready(Ok(vec![KanbanBoard {
            id: "b1".into(),
            name: "Launch".into(),
            workspace: None,
            workspace_id: None,
            url: "https://trello.com/b/b1".into(),
            account: Some("ada".into()),
        }]))
    }

    fn content<'a>(&'a self, _board: &'a str) -> KanbanFuture<'a, KanbanContent> {
        let column = |id: &str, name: &str| KanbanColumn {
            id: id.into(),
            name: name.into(),
        };
        ready(Ok(KanbanContent {
            columns: vec![column("l1", "To do"), column("l2", "Done")],
            cards: self.cards.lock().unwrap().clone(),
            labels: vec![],
            members: vec![],
        }))
    }

    fn create_card<'a>(
        &'a self,
        list: &'a str,
        title: &'a str,
        description: Option<&'a str>,
    ) -> KanbanFuture<'a, KanbanCard> {
        let mut cards = self.cards.lock().unwrap();
        let card = KanbanCard {
            id: format!("c{}", cards.len() + 1),
            column_id: list.into(),
            title: format!(
                "{title}{}",
                description.map(|d| format!(" / {d}")).unwrap_or_default()
            ),
            pos: 1.0,
            url: "https://trello.com/c/c1".into(),
            labels: vec![],
            members: vec![],
            due: None,
            due_complete: false,
            checklist: None,
        };
        cards.push(card.clone());
        ready(Ok(card))
    }

    fn update_card<'a>(
        &'a self,
        card: &'a str,
        changes: &'a KanbanCardChanges,
    ) -> KanbanFuture<'a, ()> {
        let mut cards = self.cards.lock().unwrap();
        if changes.archived == Some(true) {
            cards.retain(|entry| entry.id != card);
        }
        if let Some(column) = &changes.column_id {
            for entry in cards.iter_mut().filter(|entry| entry.id == card) {
                entry.column_id = column.clone();
            }
        }
        ready(Ok(()))
    }

    fn default_list(&self) -> Option<String> {
        self.default_list.clone()
    }
}

#[tokio::test]
async fn trello_tools_list_create_move_and_archive_cards() {
    let store = Store::in_memory().await.unwrap();
    let kanban = Arc::new(FakeKanban {
        default_list: Some("l1".into()),
        ..FakeKanban::default()
    });
    let server = OrbitServer::new(store).with_kanban(kanban);
    let call = |name: &'static str, input: Value| {
        let server = server.clone();
        async move {
            server
                .call(name, input)
                .await
                .map(|text| serde_json::from_str::<Value>(&text).unwrap())
        }
    };

    let boards = call("list_boards", json!({})).await.unwrap();
    assert_eq!(boards[0]["id"], "b1");
    assert_eq!(boards[0]["account"], "ada");

    let card = call(
        "create_card",
        json!({"title": "Reply to Ana", "description": "[Mail](orbit://block/x)"}),
    )
    .await
    .unwrap();
    assert_eq!(card["title"], "Reply to Ana / [Mail](orbit://block/x)");
    call("create_card", json!({"title": "Ship", "list": "l2"}))
        .await
        .unwrap();

    let lists = call("list_cards", json!({"board": "b1"})).await.unwrap();
    assert_eq!(lists[0]["name"], "To do");
    assert_eq!(lists[0]["cards"][0]["id"], "c1");
    assert_eq!(lists[1]["cards"][0]["title"], "Ship");

    call("move_card", json!({"card": "c1", "list": "l2"}))
        .await
        .unwrap();
    call("archive_card", json!({"card": "c2"})).await.unwrap();
    let lists = call("list_cards", json!({"board": "b1"})).await.unwrap();
    assert_eq!(lists[0]["cards"], json!([]));
    assert_eq!(lists[1]["cards"][0]["id"], "c1");

    let error = call("create_card", json!({"title": "  "}))
        .await
        .unwrap_err();
    assert!(error.contains("title"), "{error}");
}

#[tokio::test]
async fn a_card_without_a_list_needs_the_default_one() {
    let store = Store::in_memory().await.unwrap();
    let server = OrbitServer::new(store).with_kanban(Arc::new(FakeKanban::default()));
    let error = server
        .call("create_card", json!({"title": "Reply"}))
        .await
        .unwrap_err();
    assert!(error.contains("default list"), "{error}");
}

#[tokio::test]
async fn mail_matching_a_search_does_not_hide_the_docs() {
    use orbit_core::ports::BlockRepository;
    use orbit_core::{Block, BlockKind, OffsetDateTime};
    let store = Store::in_memory().await.unwrap();
    let earlier = OffsetDateTime::now_utc() - time::Duration::days(1);
    let doc = Block::new(BlockKind::Doc, "Budget 2027", earlier);
    store.blocks().insert(&doc).await.unwrap();
    for n in 0..3 {
        let mail = Block::new(
            BlockKind::MailThread,
            format!("Budget mail {n}"),
            OffsetDateTime::now_utc(),
        );
        store.blocks().insert(&mail).await.unwrap();
    }
    let mut client = connect_to(store).await;
    let found = client
        .call("search_blocks", json!({"query": "budget", "limit": 1}))
        .await
        .unwrap();
    assert_eq!(found[0]["id"], json!(doc.id.to_string()));
    let docs = client
        .call("search_blocks", json!({"query": "budget", "kind": "doc"}))
        .await
        .unwrap();
    assert_eq!(docs.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn docs_claude_creates_are_files_of_the_notes_folder() {
    use orbit_core::ports::VaultRepository;
    let folder =
        std::env::temp_dir().join(format!("orbit-mcp-notes-{}", orbit_core::Uuid::now_v7()));
    std::fs::create_dir_all(&folder).unwrap();
    let store = Store::in_memory().await.unwrap();
    let notes = orbit_core::Vault {
        id: orbit_core::Uuid::now_v7(),
        path: folder.to_string_lossy().into_owned(),
        name: "orbit/notes".into(),
        notes: true,
    };
    store.vaults().insert(&notes).await.unwrap();
    let mut client = connect_to(store).await;

    let doc = client
        .call("create_doc", json!({"title": "Plan", "markdown": "Lundi"}))
        .await
        .unwrap();
    let id = doc["id"].as_str().unwrap().to_owned();
    client
        .call("append_to_doc", json!({"id": id, "markdown": "Mardi"}))
        .await
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(folder.join("Plan.md")).unwrap(),
        format!("---\norbit-id: {id}\n---\n\nLundi\n\nMardi\n")
    );
    std::fs::remove_dir_all(folder).ok();
}

/// `crates/orbit-store/tests/fixtures/base.loro`: a Loro doc reading "Plan".
const BASE_LORO: &str = "bG9ybwAAAAAAAAAAAAAAADjOUDgAA4QAAABMT1JPAAAEAAQBEAEBAAAAAAAAAAEBAAAAAAAFAQAAAQAGAQQBAgAABQR0ZXh0AA4BBAIBAAIBAAIBBQIBBAAFBFBsYW4AAgBmcgEBBgACAHZ2AQEIAABAAEgAAwCFobxCAQAAAAUAAAAMAAAAAAAAAAABAAAAAAACAHZ2lijVh2EAAABPAAAATE9STwACAQAEUGxhbgEBAAAAAAAAAAMEAgEAAgEAAgEAAgEIAAAAAAEAI49a6AEAAAAFAAAABgCCBHRleHQABgCCBHRleHRlND5vLgAAAAAAAAA=";

#[tokio::test]
async fn appending_waits_until_a_body_merged_from_another_device_is_rendered() {
    use orbit_core::ports::{BlockRepository, DocRepository};
    use orbit_core::{Block, BlockKind, OffsetDateTime};
    use orbit_store::sync::{Fields, RemoteRecord};
    let store = Store::in_memory().await.unwrap();
    let task = Block::new(BlockKind::Doc, "Plan", OffsetDateTime::now_utc());
    store.blocks().insert(&task).await.unwrap();
    let mut data = Fields::new();
    data.insert("snapshot".into(), json!(BASE_LORO));
    data.insert("markdown".into(), json!("Plan"));
    let record = RemoteRecord {
        entity: "doc".into(),
        key: task.id.to_string(),
        data: Some(data),
        seq: 1,
    };
    store.sync().apply(&[record]).await.unwrap();
    assert!(
        store
            .docs()
            .render_state(task.id)
            .await
            .unwrap()
            .unwrap()
            .stale
    );

    let mut client = connect_to(store.clone()).await;
    let error = client
        .call(
            "append_to_doc",
            json!({"id": task.id.to_string(), "markdown": "Mardi"}),
        )
        .await
        .unwrap_err();
    assert!(error.contains("open it in Orbit"), "{error}");
    let content = store.docs().get(task.id).await.unwrap().unwrap();
    assert!(content.snapshot.is_some(), "the merged doc is untouched");
}
