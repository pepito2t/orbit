//! The read-only WhatsApp and Telegram tools, for chats allowed to read messages.

use std::collections::HashMap;

use serde_json::{json, Value};
use tauri::{Manager, Runtime};
use time::{Date, OffsetDateTime};

use super::{day, json_text, text_arg, AppTools};
use crate::telegram::TelegramState;
use crate::whatsapp::WhatsAppState;

/// Like a mail excerpt: the most one message weighs in a tool result.
const MAX_MESSAGE_CHARS: usize = 1_500;
const MAX_LAST_CHARS: usize = 300;
const WHATSAPP_OFF: &str = "WhatsApp is not connected.";
const TELEGRAM_OFF: &str = "Telegram is not connected.";

fn excerpt(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// One line per message, whatever the app.
struct Line<'a> {
    chat: String,
    chat_name: &'a str,
    from: Option<&'a str>,
    outgoing: bool,
    text: &'a str,
    media: Value,
    at: i64,
}

impl<R: Runtime> AppTools<R> {
    fn stamp_seconds(&self, at: i64) -> String {
        OffsetDateTime::from_unix_timestamp(at)
            .map(|time| self.stamp(time))
            .unwrap_or_default()
    }

    fn line(&self, line: Line<'_>) -> Value {
        let from = if line.outgoing {
            "me"
        } else {
            line.from.unwrap_or(line.chat_name)
        };
        json!({
            "chat": line.chat,
            "chat_name": line.chat_name,
            "from": from,
            "date": self.stamp_seconds(line.at),
            "text": excerpt(line.text, MAX_MESSAGE_CHARS),
            "media": line.media,
        })
    }

    fn whatsapp_chats(&self) -> Result<Vec<Value>, String> {
        let state = self.app.try_state::<WhatsAppState>().ok_or(WHATSAPP_OFF)?;
        let chats = state.chats().map_err(|_| WHATSAPP_OFF)?;
        Ok(chats
            .iter()
            .map(|chat| {
                json!({
                    "app": "whatsapp",
                    "chat": chat.id,
                    "name": chat.name,
                    "group": chat.group,
                    "unread": chat.unread,
                    "last_date": chat.last.as_ref().map(|last| self.stamp_seconds(last.at)),
                    "last": chat.last.as_ref().map(|last| excerpt(&last.text, MAX_LAST_CHARS)),
                })
            })
            .collect())
    }

    async fn telegram_chats(&self) -> Result<Vec<Value>, String> {
        let state = self.app.try_state::<TelegramState>().ok_or(TELEGRAM_OFF)?;
        let chats = state.chats().await.map_err(|_| TELEGRAM_OFF)?;
        Ok(chats
            .iter()
            .map(|chat| {
                json!({
                    "app": "telegram",
                    "chat": chat.id.to_string(),
                    "name": chat.name,
                    "unread": chat.unread,
                    "last_date": chat.last.as_ref().map(|last| self.stamp_seconds(last.at)),
                    "last": chat.last.as_ref().map(|last| excerpt(&last.text, MAX_LAST_CHARS)),
                })
            })
            .collect())
    }

    pub(super) async fn list_chats(&self, input: &Value) -> Result<String, String> {
        let unread_only = input["unread_only"].as_bool().unwrap_or(false);
        let limit = input["limit"].as_u64().unwrap_or(30).clamp(1, 100) as usize;
        let keep = |chats: Vec<Value>| -> Vec<Value> {
            chats
                .into_iter()
                .filter(|chat| !unread_only || chat["unread"].as_u64().unwrap_or(0) > 0)
                .take(limit)
                .collect()
        };
        let found = match text_arg(input, "app") {
            Some("whatsapp") => keep(self.whatsapp_chats()?),
            Some("telegram") => keep(self.telegram_chats().await?),
            Some(_) => return Err("app must be whatsapp or telegram".into()),
            // Both: an app that isn't connected is left out, unless neither is.
            None => match (self.whatsapp_chats(), self.telegram_chats().await) {
                (Err(_), Err(_)) => {
                    return Err("Neither WhatsApp nor Telegram is connected.".into())
                }
                (whatsapp, telegram) => [whatsapp, telegram]
                    .into_iter()
                    .flat_map(|chats| keep(chats.unwrap_or_default()))
                    .collect(),
            },
        };
        json_text(&found)
    }

    pub(super) async fn read_messages(&self, input: &Value) -> Result<String, String> {
        let since = text_arg(input, "since")
            .map(day)
            .transpose()?
            .map(|date| self.start_of(date).unix_timestamp());
        let until = text_arg(input, "until")
            .map(day)
            .transpose()?
            .and_then(Date::next_day)
            .map(|date| self.start_of(date).unix_timestamp());
        let limit = input["limit"].as_u64().unwrap_or(50).clamp(1, 200) as u32;
        let chat = text_arg(input, "chat");
        let query = text_arg(input, "query");
        let out = match text_arg(input, "app") {
            Some("whatsapp") => {
                self.whatsapp_messages(chat, query, since, until, limit)
                    .await?
            }
            Some("telegram") => {
                let chat = chat.ok_or("chat missing: Telegram is read one chat at a time")?;
                self.telegram_messages(chat, query, since, until, limit as usize)
                    .await?
            }
            _ => return Err("app must be whatsapp or telegram".into()),
        };
        json_text(&out)
    }

    async fn whatsapp_messages(
        &self,
        chat: Option<&str>,
        query: Option<&str>,
        since: Option<i64>,
        until: Option<i64>,
        limit: u32,
    ) -> Result<Vec<Value>, String> {
        let state = self.app.try_state::<WhatsAppState>().ok_or(WHATSAPP_OFF)?;
        let names: HashMap<String, String> = state
            .chats()
            .map_err(|_| WHATSAPP_OFF)?
            .into_iter()
            .map(|chat| (chat.id, chat.name))
            .collect();
        let history = state
            .history()
            .ok_or("WhatsApp messages are not saved on this computer.")?;
        let found = history
            .store()
            .find(chat, query, since, until, limit)
            .await
            .map_err(|error| error.to_string())?;
        Ok(found
            .iter()
            .map(|message| {
                self.line(Line {
                    chat: message.chat.clone(),
                    chat_name: names.get(&message.chat).map_or("", String::as_str),
                    from: message.sender.as_deref(),
                    outgoing: message.outgoing,
                    text: &message.text,
                    media: json!(message.media),
                    at: message.at,
                })
            })
            .collect())
    }

    async fn telegram_messages(
        &self,
        chat: &str,
        query: Option<&str>,
        since: Option<i64>,
        until: Option<i64>,
        limit: usize,
    ) -> Result<Vec<Value>, String> {
        let id: i64 = chat.parse().map_err(|_| format!("invalid chat: {chat}"))?;
        let state = self.app.try_state::<TelegramState>().ok_or(TELEGRAM_OFF)?;
        let name = state
            .chats()
            .await
            .map_err(|_| TELEGRAM_OFF)?
            .into_iter()
            .find(|found| found.id == id)
            .map(|found| found.name)
            .unwrap_or_default();
        let client = state.signed_in_client().map_err(|_| TELEGRAM_OFF)?;
        let messages = client
            .messages(id)
            .await
            .map_err(|error| error.to_string())?;
        let words = query.map(str::to_lowercase);
        let kept: Vec<_> = messages
            .iter()
            .filter(|message| since.is_none_or(|since| message.at >= since))
            .filter(|message| until.is_none_or(|until| message.at < until))
            .filter(|message| {
                words
                    .as_deref()
                    .is_none_or(|words| message.text.to_lowercase().contains(words))
            })
            .collect();
        Ok(kept[kept.len().saturating_sub(limit)..]
            .iter()
            .map(|message| {
                self.line(Line {
                    chat: chat.to_owned(),
                    chat_name: &name,
                    from: message.sender.as_deref(),
                    outgoing: message.outgoing,
                    text: &message.text,
                    media: json!(message.media),
                    at: message.at,
                })
            })
            .collect())
    }
}
