#![allow(clippy::unwrap_used, clippy::expect_used)] // Test helpers are not `#[test]` fns.

use orbit_mcp::OrbitServer;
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
            "create_doc",
            "create_task",
            "list_tasks",
            "read_block",
            "search_blocks",
            "update_task"
        ]
    );
}

#[tokio::test]
async fn creates_tasks_and_docs_and_follows_mentions() {
    let mut client = connect().await;

    let task = client
        .call(
            "create_task",
            json!({"title": "Préparer la démo", "priority": "high", "due": "2026-12-12"}),
        )
        .await
        .unwrap();
    let task_id = task["id"].as_str().unwrap().to_owned();
    assert_eq!(task["status"], "todo");
    assert_eq!(task["priority"], "high");
    assert_eq!(task["due"], "2026-12-12");

    let doc = client
        .call(
            "create_doc",
            json!({
                "title": "Plan de la semaine",
                "markdown": format!("Lundi : [Préparer la démo](orbit://block/{task_id}).")
            }),
        )
        .await
        .unwrap();
    let doc_id = doc["id"].as_str().unwrap().to_owned();

    let read = client
        .call("read_block", json!({"id": task_id}))
        .await
        .unwrap();
    assert_eq!(read["backlinks"][0]["id"], json!(doc_id));
    assert_eq!(read["backlinks"][0]["context"], "Lundi : Préparer la démo.");

    let found = client
        .call("search_blocks", json!({"query": "preparer"}))
        .await
        .unwrap();
    assert_eq!(found[0]["id"], json!(task_id));

    let updated = client
        .call(
            "update_task",
            json!({"id": task_id, "status": "done", "priority": "none"}),
        )
        .await
        .unwrap();
    assert_eq!(updated["status"], "done");
    assert!(updated.get("priority").is_none());
    let open = client.call("list_tasks", json!({})).await.unwrap();
    assert_eq!(open, json!([]));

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
        json!(task_id),
        "earlier mentions survive the append"
    );
}

#[tokio::test]
async fn explains_bad_input_instead_of_failing_silently() {
    let mut client = connect().await;
    let error = client
        .call("create_task", json!({"title": "X", "status": "later"}))
        .await
        .unwrap_err();
    assert!(
        error.contains("todo, in_progress, done, cancelled"),
        "{error}"
    );
    let error = client
        .call("read_block", json!({"id": "nope"}))
        .await
        .unwrap_err();
    assert!(error.contains("not a block id"), "{error}");
    let error = client
        .call("create_task", json!({"title": "X", "due": "12.12.2026"}))
        .await
        .unwrap_err();
    assert!(error.contains("YYYY-MM-DD"), "{error}");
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
    assert_eq!(tools.len(), 7);
    let create = tools
        .iter()
        .find(|tool| tool.name == "create_task")
        .unwrap();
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
            "create_task",
            serde_json::json!({ "title": "Valider le budget" }),
        )
        .await
        .unwrap();
    assert!(made.contains("Valider le budget"));
    let wrong = server
        .call("create_task", serde_json::json!({ "titre": 3 }))
        .await
        .unwrap_err();
    assert!(wrong.starts_with("invalid input"));
    assert!(server
        .call("send_mail", serde_json::json!({}))
        .await
        .is_err());
}

#[tokio::test]
async fn a_bad_field_leaves_no_half_made_task() {
    let mut client = connect().await;
    let error = client
        .call(
            "create_task",
            json!({"title": "Facture", "priority": "high", "due": "12.12.2026"}),
        )
        .await
        .unwrap_err();
    assert!(error.contains("YYYY-MM-DD"), "{error}");
    let found = client
        .call("search_blocks", json!({"query": "facture"}))
        .await
        .unwrap();
    assert_eq!(found, json!([]), "nothing created before the error");

    let task = client
        .call("create_task", json!({"title": "Facture"}))
        .await
        .unwrap();
    let error = client
        .call(
            "update_task",
            json!({"id": task["id"], "title": "Renommée", "status": "later"}),
        )
        .await
        .unwrap_err();
    assert!(error.contains("todo"), "{error}");
    let read = client
        .call("read_block", json!({"id": task["id"]}))
        .await
        .unwrap();
    assert_eq!(read["title"], "Facture", "not renamed either");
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
    let task = Block::new(BlockKind::Task, "Plan", OffsetDateTime::now_utc());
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
