//! Anthropic Messages API over raw HTTP (no Rust SDK), streamed. Content blocks are rebuilt
//! from the stream and appended to the history exactly as received: thinking blocks with
//! their signature must come back unchanged on the next request.

use futures::StreamExt;
use serde_json::{json, Value};

use crate::sse::SseReader;
use crate::{checked_base, http, send, AiError, Stop, ToolCall, ToolOutcome, ToolSpec, Turn};

pub(crate) const VERSION: &str = "2026-10-21";
const MAX_TOKENS: u32 = 16_000;

/// No `Debug`: holds the API key.
pub struct Anthropic {
    base: String,
    key: String,
    model: String,
    http: reqwest::Client,
}

impl Anthropic {
    /// `base`: `https://api.anthropic.com` (a fake server in tests).
    pub fn new(base: &str, key: &str, model: &str) -> Result<Self, AiError> {
        Ok(Anthropic {
            base: checked_base(base)?,
            key: key.to_owned(),
            model: model.to_owned(),
            http: http()?,
        })
    }

    pub(crate) async fn turn(
        &self,
        system: &str,
        history: &[Value],
        tools: &[ToolSpec],
        on_text: &mut (dyn FnMut(&str) + Send),
        cancel: &tokio::sync::Notify,
    ) -> Result<Turn, AiError> {
        let tools: Vec<Value> = tools
            .iter()
            .map(|tool| {
                json!({
                    "name": tool.name,
                    "description": tool.description,
                    "input_schema": tool.schema,
                    // Streamed requests with tools: fragments arrive as generated; the input is
                    // parsed strictly below and refused if it is not valid JSON.
                    "eager_input_streaming": true,
                })
            })
            .collect();
        let request = self
            .http
            .post(format!("{}/v1/messages", self.base))
            .header("x-api-key", &self.key)
            .header("anthropic-version", VERSION)
            .json(&json!({
                "model": self.model,
                "max_tokens": MAX_TOKENS,
                "system": system,
                "messages": history,
                "tools": tools,
                "stream": true,
            }));
        let response = send(request, cancel).await?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(match status.as_u16() {
                401 | 403 => AiError::Unauthorized,
                429 | 529 => AiError::RateLimited,
                _ => AiError::Api(format!(
                    "{status}: {}",
                    body.chars().take(300).collect::<String>()
                )),
            });
        }

        let mut blocks: Vec<Value> = Vec::new();
        let mut partial_json: Vec<String> = Vec::new();
        // Stays `None` if the stream breaks before saying why it stopped.
        let mut stop: Option<Stop> = None;
        let mut reader = SseReader::default();
        let mut stream = response.bytes_stream();
        loop {
            let chunk = tokio::select! {
                () = cancel.notified() => return Err(AiError::Cancelled),
                chunk = stream.next() => chunk,
            };
            let Some(chunk) = chunk else { break };
            for event in reader.push(&chunk?) {
                let Ok(data) = serde_json::from_str::<Value>(&event.data) else {
                    continue;
                };
                let index = data["index"].as_u64().unwrap_or(0) as usize;
                match data["type"].as_str().unwrap_or_default() {
                    "content_block_start" => {
                        if blocks.len() <= index {
                            blocks.resize(index + 1, Value::Null);
                            partial_json.resize(index + 1, String::new());
                        }
                        blocks[index] = data["content_block"].clone();
                    }
                    "content_block_delta" => {
                        let delta = &data["delta"];
                        let Some(block) = blocks.get_mut(index) else {
                            continue;
                        };
                        match delta["type"].as_str().unwrap_or_default() {
                            "text_delta" => {
                                let piece = delta["text"].as_str().unwrap_or_default();
                                append(block, "text", piece);
                                on_text(piece);
                            }
                            "thinking_delta" => append(
                                block,
                                "thinking",
                                delta["thinking"].as_str().unwrap_or_default(),
                            ),
                            "signature_delta" => block["signature"] = delta["signature"].clone(),
                            "input_json_delta" => {
                                if let Some(partial) = partial_json.get_mut(index) {
                                    partial.push_str(
                                        delta["partial_json"].as_str().unwrap_or_default(),
                                    );
                                }
                            }
                            _ => {}
                        }
                    }
                    "message_delta" => {
                        stop = Some(
                            match data["delta"]["stop_reason"].as_str().unwrap_or_default() {
                                "end_turn" | "stop_sequence" => Stop::EndTurn,
                                "tool_use" => Stop::ToolUse,
                                "max_tokens" | "model_context_window_exceeded" => Stop::MaxTokens,
                                "refusal" => Stop::Refusal,
                                other => Stop::Other(other.to_owned()),
                            },
                        );
                    }
                    "error" => {
                        return Err(AiError::Api(
                            data["error"]["message"]
                                .as_str()
                                .unwrap_or("stream error")
                                .to_owned(),
                        ));
                    }
                    _ => {}
                }
            }
        }

        let stop = stop.ok_or_else(|| AiError::Network("reply interrupted".into()))?;
        let mut calls = Vec::new();
        let mut text = String::new();
        for (index, block) in blocks.iter_mut().enumerate() {
            match block["type"].as_str().unwrap_or_default() {
                "text" => text.push_str(block["text"].as_str().unwrap_or_default()),
                "tool_use" => {
                    let raw = partial_json
                        .get(index)
                        .map(String::as_str)
                        .unwrap_or_default();
                    let input = if raw.trim().is_empty() {
                        Ok(json!({}))
                    } else {
                        serde_json::from_str::<Value>(raw)
                            .map_err(|error| format!("invalid JSON input: {error}"))
                    };
                    // What is replayed must be an object even when the model's was broken.
                    block["input"] = input.clone().unwrap_or_else(|_| json!({}));
                    calls.push(ToolCall {
                        id: block["id"].as_str().unwrap_or_default().to_owned(),
                        name: block["name"].as_str().unwrap_or_default().to_owned(),
                        input,
                    });
                }
                _ => {}
            }
        }
        blocks.retain(|block| !block.is_null());
        Ok(Turn {
            assistant: json!({ "role": "assistant", "content": blocks }),
            text,
            calls,
            stop,
        })
    }
}

fn append(block: &mut Value, field: &str, piece: &str) {
    let current = block[field].as_str().unwrap_or_default().to_owned();
    block[field] = Value::String(current + piece);
}

pub(crate) fn push_user(history: &mut Vec<Value>, text: &str) {
    let block = json!({ "type": "text", "text": text });
    match history.last_mut() {
        Some(last) if last["role"] == "user" => {
            if let Some(content) = last["content"].as_array_mut() {
                content.push(block);
                return;
            }
            let previous = last["content"].clone();
            last["content"] = json!([{ "type": "text", "text": previous }, block]);
        }
        _ => history.push(json!({ "role": "user", "content": [block] })),
    }
}

pub(crate) fn push_results(history: &mut Vec<Value>, results: &[ToolOutcome]) {
    let blocks: Vec<Value> = results
        .iter()
        .map(|result| {
            json!({ "type": "tool_result", "tool_use_id": result.id, "content": result.content, "is_error": result.is_error })
        })
        .collect();
    history.push(json!({ "role": "user", "content": blocks }));
}

pub(crate) fn dangling(history: &[Value]) -> Vec<String> {
    let Some(last) = history.last() else {
        return Vec::new();
    };
    if last["role"] != "assistant" {
        return Vec::new();
    }
    last["content"]
        .as_array()
        .map(|blocks| {
            blocks
                .iter()
                .filter(|block| block["type"] == "tool_use")
                .filter_map(|block| block["id"].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}
