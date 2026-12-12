#![allow(clippy::unwrap_used)]

use orbit_core::ports::BlockRepository;
use orbit_core::{BlockKind, Uuid};
use orbit_store::code::{create_session, NewCodeSession};
use orbit_store::workspace::take_index_batch;
use orbit_store::Store;
use serde_json::json;

fn new_session(orchestrator: Option<Uuid>) -> NewCodeSession<'static> {
    NewCodeSession {
        title: "Fix the parser",
        agent: "claude",
        mode: "accept_edits",
        repo: "/repo",
        folder: "/repo-orbit/fix",
        branch: Some("orbit/fix"),
        orchestrator_id: orchestrator,
    }
}

#[tokio::test]
async fn a_session_keeps_its_items_and_its_words_are_searchable_but_not_tool_output() {
    let store = Store::in_memory().await.unwrap();
    let id = create_session(&store, new_session(None)).await.unwrap();
    assert_eq!(
        store.blocks().get(id).await.unwrap().unwrap().kind,
        BlockKind::CodeSession
    );
    take_index_batch(&store, 100).await.unwrap();

    let items = vec![
        json!({ "type": "user", "text": "Corrige le parseur" }),
        json!({ "type": "tool", "id": "t1", "name": "Bash", "input": "cargo test", "output": "secret output" }),
        json!({ "type": "text", "text": "Le parseur est corrigé." }),
    ];
    store.code().save_items(id, &items).await.unwrap();
    store.code().set_cli_session(id, "cli-1").await.unwrap();
    let session = store.code().session(id).await.unwrap().unwrap();
    assert_eq!(session.items, items);
    assert_eq!(session.cli_session.as_deref(), Some("cli-1"));
    assert_eq!(session.branch.as_deref(), Some("orbit/fix"));

    let (sources, _) = take_index_batch(&store, 100).await.unwrap();
    let body = &sources.iter().find(|s| s.block.id == id).unwrap().body;
    assert_eq!(body, "Corrige le parseur\nLe parseur est corrigé.");
}

#[tokio::test]
async fn sessions_are_listed_under_their_orchestrator_and_never_shown_to_mcp() {
    let store = Store::in_memory().await.unwrap();
    let chat = orbit_store::agents::create_chat(&store, "Plan", "p", "m", false, false, false)
        .await
        .unwrap();
    store.agents().set_orchestrator(chat, "ask").await.unwrap();
    assert_eq!(
        store
            .agents()
            .chat(chat)
            .await
            .unwrap()
            .unwrap()
            .orchestrator
            .as_deref(),
        Some("ask")
    );
    let child = create_session(&store, new_session(Some(chat)))
        .await
        .unwrap();
    create_session(&store, new_session(None)).await.unwrap();
    let children = store.code().children(chat).await.unwrap();
    assert_eq!(children.len(), 1);
    assert_eq!(children[0].block_id, child);

    assert!(store
        .blocks()
        .recent_without_mail(50)
        .await
        .unwrap()
        .is_empty());
    assert!(store
        .blocks()
        .search_title_without_mail("parser", None, 50)
        .await
        .unwrap()
        .is_empty());

    store.code().delete(child).await.unwrap();
    assert!(store.code().session(child).await.unwrap().is_none());
    assert!(store.blocks().get(child).await.unwrap().is_none());
}
