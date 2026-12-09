//! OpenAI-compatible Chat Completions (OpenAI, OpenCode Zen, Ollama, LM Studio…), streamed.

use futures::StreamExt;
use serde_json::{json, Value};

use crate::sse::SseReader;
use crate::{checked_base, http, send, AiError, Stop, ToolCall, ToolOutcome, ToolSpec, Turn};

/// No `Debug`: holds the API key.
pub struct OpenAiCompatible {
    base: String,
    key: Option<String>,
    model: String,
    http: reqwest::Client,
}

#[derive(Default)]
struct PartialCall {
    id: String,
    name: String,
    arguments: String,
}

impl OpenAiCompatible {
    /// `base`: up to `/v1` (`https://api.openai.com/v1`, `http://localhost:11434/v1`).
    pub fn new(base: &str, key: Option<&str>, model: &str) -> Result<Self, AiError> {
        Ok(OpenAiCompatible {
            base: checked_base(base)?,
            key: key.map(str::to_owned).filter(|key| !key.is_empty()),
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
        let mut messages = vec![json!({ "role": "system", "content": system })];
        messages.extend(history.iter().cloned());
        let tools: Vec<Value> = tools
            .iter()
            .map(|tool| json!({ "type": "function", "function": { "name": tool.name, "description": tool.description, "parameters": tool.schema } }))
            .collect();
        let mut request = self
            .http
            .post(format!("{}/chat/completions", self.base))
            .json(&json!({ "model": self.model, "messages": messages, "tools": tools, "stream": true }));
        if let Some(key) = &self.key {
            request = request.bearer_auth(key);
        }
        let response = send(request, cancel).await?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(match status.as_u16() {
                401 | 403 => AiError::Unauthorized,
                429 => AiError::RateLimited,
                _ => AiError::Api(format!(
                    "{status}: {}",
                    body.chars().take(300).collect::<String>()
                )),
            });
        }
        let mut text = String::new();
        let mut partial: Vec<PartialCall> = Vec::new();
        // Stays `None` if the stream breaks before saying why it stopped.
        let mut stop: Option<Stop> = None;
        let mut reader = SseReader::default();
        let mut stream = response.bytes_stream();
        'read: loop {
            let chunk = tokio::select! {
                () = cancel.notified() => return Err(AiError::Cancelled),
                chunk = stream.next() => chunk,
            };
            let Some(chunk) = chunk else { break };
            for event in reader.push(&chunk?) {
                if event.data.trim() == "[DONE]" {
                    break 'read;
                }
                let Ok(data) = serde_json::from_str::<Value>(&event.data) else {
                    continue;
                };
                // A failure after the stream started comes as a chunk with a top-level error.
                if let Some(message) = data["error"]["message"].as_str() {
                    return Err(AiError::Api(message.to_owned()));
                }
                let choice = &data["choices"][0];
                if let Some(piece) = choice["delta"]["content"].as_str() {
                    text.push_str(piece);
                    on_text(piece);
                }
                for call in choice["delta"]["tool_calls"]
                    .as_array()
                    .into_iter()
                    .flatten()
                {
                    let index = call["index"].as_u64().unwrap_or(0) as usize;
                    if partial.len() <= index {
                        partial.resize_with(index + 1, PartialCall::default);
                    }
                    let entry = &mut partial[index];
                    if let Some(id) = call["id"].as_str() {
                        entry.id = id.to_owned();
                    }
                    if let Some(name) = call["function"]["name"].as_str() {
                        entry.name.push_str(name);
                    }
                    if let Some(arguments) = call["function"]["arguments"].as_str() {
                        entry.arguments.push_str(arguments);
                    }
                }
                if let Some(reason) = choice["finish_reason"].as_str() {
                    stop = Some(match reason {
                        "stop" => Stop::EndTurn,
                        "tool_calls" | "function_call" => Stop::ToolUse,
                        "length" => Stop::MaxTokens,
                        "content_filter" => Stop::Refusal,
                        other => Stop::Other(other.to_owned()),
                    });
                }
            }
        }
        let mut stop = stop.ok_or_else(|| AiError::Network("reply interrupted".into()))?;
        // Some local servers send no call id: results must still match their call.
        for call in partial.iter_mut().filter(|call| call.id.is_empty()) {
            call.id = format!("call_{}", uuid::Uuid::now_v7().simple());
        }
        let calls: Vec<ToolCall> = partial
            .iter()
            .map(|call| ToolCall {
                id: call.id.clone(),
                name: call.name.clone(),
                input: if call.arguments.trim().is_empty() {
                    Ok(json!({}))
                } else {
                    serde_json::from_str(&call.arguments)
                        .map_err(|error| format!("invalid JSON input: {error}"))
                },
            })
            .collect();
        let mut assistant = json!({ "role": "assistant", "content": if text.is_empty() { Value::Null } else { Value::String(text.clone()) } });
        if !partial.is_empty() {
            assistant["tool_calls"] = partial
                .iter()
                .map(|call| json!({ "id": call.id, "type": "function", "function": { "name": call.name, "arguments": call.arguments } }))
                .collect();
        }
        // Some local servers end with "stop" even after calling tools.
        if !calls.is_empty() && stop == Stop::EndTurn {
            stop = Stop::ToolUse;
        }
        Ok(Turn {
            assistant,
            text,
            calls,
            stop,
        })
    }
}

pub(crate) fn push_results(history: &mut Vec<Value>, results: &[ToolOutcome]) {
    for result in results {
        let content = if result.is_error {
            format!("Error: {}", result.content)
        } else {
            result.content.clone()
        };
        history.push(json!({ "role": "tool", "tool_call_id": result.id, "content": content }));
    }
}

pub(crate) fn dangling(history: &[Value]) -> Vec<String> {
    let Some(at) = history
        .iter()
        .rposition(|message| message["role"] == "assistant")
    else {
        return Vec::new();
    };
    let answered: Vec<&str> = history[at + 1..]
        .iter()
        .filter(|message| message["role"] == "tool")
        .filter_map(|message| message["tool_call_id"].as_str())
        .collect();
    history[at]["tool_calls"]
        .as_array()
        .map(|calls| {
            calls
                .iter()
                .filter_map(|call| call["id"].as_str())
                .filter(|id| !answered.contains(id))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}
