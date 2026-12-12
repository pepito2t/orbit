#![allow(clippy::unwrap_used)]

use orbit_core::ports::BlockRepository;
use orbit_core::BlockKind;
use orbit_store::agents::create_chat;
use orbit_store::workspace::take_index_batch;
use orbit_store::Store;
use serde_json::json;

#[tokio::test]
async fn a_chat_keeps_its_history_verbatim_and_its_words_are_searchable() {
    let store = Store::in_memory().await.unwrap();
    let id = create_chat(
        &store,
        "Mails de Camille",
        "anthropic",
        "claude-opus-5-5",
        true,
        false,
        false,
    )
    .await
    .unwrap();
    assert_eq!(
        store.blocks().get(id).await.unwrap().unwrap().kind,
        BlockKind::AgentChat
    );
    take_index_batch(&store, 100).await.unwrap();

    let history = vec![
        json!({ "role": "user", "content": [{ "type": "text", "text": "Résume la semaine" }] }),
        json!({ "role": "assistant", "content": [
            { "type": "thinking", "thinking": "secret", "signature": "sig" },
            { "type": "text", "text": "Deux mails sur le budget." }
        ] }),
        json!({ "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "t", "content": "corps du mail" }] }),
    ];
    store.agents().save_history(id, &history).await.unwrap();
    let chat = store.agents().chat(id).await.unwrap().unwrap();
    assert_eq!(chat.history, history);
    assert_eq!(chat.model, "claude-opus-5-5");
    assert!(chat.reads_mail);

    let (sources, _) = take_index_batch(&store, 100).await.unwrap();
    let body = &sources
        .iter()
        .find(|source| source.block.id == id)
        .unwrap()
        .body;
    assert_eq!(body, "Résume la semaine\nDeux mails sur le budget.");
}

#[tokio::test]
async fn deleting_a_chat_removes_its_history_and_leaves_other_blocks() {
    let store = Store::in_memory().await.unwrap();
    let chat = create_chat(&store, "Pricing", "anthropic", "m", false, false, false)
        .await
        .unwrap();
    let doc = orbit_store::workspace::create_block(&store, BlockKind::Doc, "Pricing")
        .await
        .unwrap();

    store.agents().delete(doc.id).await.unwrap();
    store.agents().delete(chat).await.unwrap();

    assert!(store.blocks().get(chat).await.unwrap().is_none());
    assert!(store.agents().chat(chat).await.unwrap().is_none());
    assert!(store.blocks().get(doc.id).await.unwrap().is_some());
}

#[tokio::test]
async fn saving_times_new_messages_and_keeps_the_times_of_older_ones() {
    let store = Store::in_memory().await.unwrap();
    let id = create_chat(&store, "Pricing", "anthropic", "m", false, false, false)
        .await
        .unwrap();
    let first = vec![json!({ "role": "user", "content": "What changed?" })];
    store.agents().save_history(id, &first).await.unwrap();
    let before = store
        .agents()
        .chat(id)
        .await
        .unwrap()
        .unwrap()
        .message_times;
    assert_eq!(before.len(), 1);
    assert!(before[0].is_some());

    let mut longer = first.clone();
    longer.push(json!({ "role": "assistant", "content": "Three tiers now." }));
    store.agents().save_history(id, &longer).await.unwrap();
    let after = store
        .agents()
        .chat(id)
        .await
        .unwrap()
        .unwrap()
        .message_times;
    assert_eq!(after.len(), 2);
    assert_eq!(after[0], before[0]);
    assert!(after[1].is_some());
}

#[tokio::test]
async fn message_counts_skip_tool_calls_and_results() {
    let store = Store::in_memory().await.unwrap();
    let chat = create_chat(&store, "Pricing", "anthropic", "m", false, false, false)
        .await
        .unwrap();
    let empty = create_chat(&store, "Empty", "openai", "m", false, false, false)
        .await
        .unwrap();
    let history = vec![
        json!({ "role": "user", "content": "What changed?" }),
        json!({ "role": "assistant", "content": [
            { "type": "thinking", "thinking": "…", "signature": "s" },
            { "type": "tool_use", "id": "t", "name": "read_block", "input": {} }
        ] }),
        json!({ "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "t", "content": "doc" }] }),
        json!({ "role": "assistant", "content": [{ "type": "text", "text": "Three tiers." }] }),
        json!({ "role": "assistant", "content": null, "tool_calls": [] }),
        json!({ "role": "tool", "tool_call_id": "x", "content": "result" }),
        json!({ "role": "assistant", "content": "" }),
    ];
    store.agents().save_history(chat, &history).await.unwrap();

    let counts = store.agents().message_counts().await.unwrap();
    assert!(counts.contains(&(chat, 2)));
    assert!(counts.contains(&(empty, 0)));
}
