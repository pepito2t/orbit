//! Older messages: from the disk first, then from the phone. WhatsApp's servers keep no history;
//! only the phone can send it, while it is online. One request is in flight at a time, the
//! answer arrives as a [`WhatsAppEvent::Older`](crate::WhatsAppEvent::Older) handed to
//! [`History::receive`], and a chat for which the phone has nothing older is remembered.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::oneshot;

use crate::store::{MessageStore, StoreError};
use crate::{Message, WhatsAppApi};

/// Messages asked from the phone, or read from the disk, at a time.
pub const PAGE: u32 = 50;

/// Why a page of older messages came back empty.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppHistoryEnd")]
#[serde(rename_all = "snake_case")]
pub enum End {
    /// The phone has nothing older: this is the start of the conversation.
    Start,
    /// The phone didn't answer in time.
    Offline,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppOlder")]
pub struct Older {
    /// Oldest first, all before the message asked about.
    pub messages: Vec<Message>,
    /// Set when there is nothing more to show for now.
    pub end: Option<End>,
}

/// What one request to the phone gave.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fetched {
    /// This many messages Orbit didn't have.
    Added(u64),
    Start,
    Offline,
}

struct Waiting {
    request: Option<String>,
    answer: oneshot::Sender<Fetched>,
}

pub struct History {
    api: Arc<dyn WhatsAppApi>,
    store: MessageStore,
    /// How long the phone has to answer.
    timeout: Duration,
    /// Held for a whole request, so only one is in flight.
    turn: tokio::sync::Mutex<()>,
    waiting: Mutex<Option<Waiting>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl History {
    pub fn new(api: Arc<dyn WhatsAppApi>, store: MessageStore, timeout: Duration) -> History {
        History {
            api,
            store,
            timeout,
            turn: tokio::sync::Mutex::new(()),
            waiting: Mutex::new(None),
        }
    }

    pub fn store(&self) -> &MessageStore {
        &self.store
    }

    /// Stores the phone's answer and wakes the request waiting for it. `sent` is how many
    /// messages the phone sent, before any was dropped: only 0 means the start of the chat.
    /// Returns how many messages were new.
    pub async fn receive(
        &self,
        request: Option<&str>,
        messages: &[Message],
        sent: usize,
    ) -> Result<u64, StoreError> {
        let added = self.store.insert(messages).await?;
        let mut waiting = lock(&self.waiting);
        // An answer naming another request is a late one, for a request that timed out.
        let expected = waiting
            .as_ref()
            .and_then(|waiting| waiting.request.as_deref());
        let late =
            matches!((expected, request), (Some(expected), Some(request)) if expected != request);
        if !late {
            if let Some(waiting) = waiting.take() {
                let fetched = if sent == 0 {
                    Fetched::Start
                } else {
                    Fetched::Added(added)
                };
                if waiting.answer.send(fetched).is_err() {
                    tracing::debug!("older WhatsApp messages came after their request gave up");
                }
            }
        }
        Ok(added)
    }

    /// Asks the phone for the messages before the oldest stored one, and waits for its answer.
    pub async fn fetch(&self, chat: &str) -> Result<Fetched, StoreError> {
        // The guard lives to the end of the function: the next request waits for this answer.
        let _turn = self.turn.lock().await;
        let oldest = self.store.oldest(chat).await?;
        let (answer, answered) = oneshot::channel();
        // Waiting before asking: the answer may come before `fetch_older` returns.
        *lock(&self.waiting) = Some(Waiting {
            request: None,
            answer,
        });
        let request = match self.api.fetch_older(chat, oldest.as_ref(), PAGE).await {
            Ok(request) => request,
            Err(error) => {
                tracing::warn!(%error, "older WhatsApp messages not asked");
                lock(&self.waiting).take();
                return Ok(Fetched::Offline);
            }
        };
        if let Some(waiting) = lock(&self.waiting).as_mut() {
            waiting.request = Some(request);
        }
        let answer = tokio::time::timeout(self.timeout, answered).await;
        lock(&self.waiting).take();
        Ok(match answer {
            Ok(Ok(Fetched::Start)) => {
                // Without an anchor the phone may not have understood: no conclusion then.
                if oldest.is_some() {
                    self.store.mark_complete(chat).await?;
                }
                Fetched::Start
            }
            Ok(Ok(fetched)) => fetched,
            Ok(Err(_)) | Err(_) => Fetched::Offline,
        })
    }

    /// A page of messages before the message `before` (the oldest one shown; `None` when none
    /// is): from the disk, else from the phone.
    pub async fn older(&self, chat: &str, before: Option<&str>) -> Result<Older, StoreError> {
        let page = || async {
            match before {
                Some(id) => self.store.before(chat, id, PAGE).await,
                None => self.store.latest(chat, PAGE).await,
            }
        };
        let messages = page().await?;
        if !messages.is_empty() {
            return Ok(Older {
                messages,
                end: None,
            });
        }
        if self.store.is_complete(chat).await? {
            return Ok(Older {
                messages,
                end: Some(End::Start),
            });
        }
        let end = match self.fetch(chat).await? {
            Fetched::Added(_) => None,
            Fetched::Start => Some(End::Start),
            Fetched::Offline => Some(End::Offline),
        };
        Ok(Older {
            messages: page().await?,
            end,
        })
    }

    /// At launch: older messages for the chats (most recent first) with less than a page on
    /// disk, one request per chat in turn, `pause` apart, at most `budget` requests. A chat drops
    /// out once it holds a page or the phone has nothing new; older pages come when scrolled to.
    /// Everything stops when the phone doesn't answer or `go_on` says so. Returns the number of
    /// requests made.
    pub async fn backfill(
        &self,
        chats: Vec<String>,
        budget: u32,
        pause: Duration,
        go_on: impl Fn() -> bool,
    ) -> u32 {
        let mut made = 0;
        let mut pending = Vec::new();
        for chat in chats {
            match self.needs_backfill(&chat).await {
                Ok(true) => pending.push(chat),
                Ok(false) => {}
                Err(error) => {
                    tracing::warn!(%error, "WhatsApp history not read");
                    return made;
                }
            }
        }
        while !pending.is_empty() {
            let mut again = Vec::new();
            for chat in pending {
                if made >= budget || !go_on() {
                    return made;
                }
                made += 1;
                match self.fetch(&chat).await {
                    Ok(Fetched::Added(0)) => {}
                    Ok(Fetched::Added(_)) => match self.needs_backfill(&chat).await {
                        Ok(true) => again.push(chat),
                        Ok(false) => {}
                        Err(error) => {
                            tracing::warn!(%error, "WhatsApp history not read");
                            return made;
                        }
                    },
                    Ok(Fetched::Start) => {}
                    Ok(Fetched::Offline) => return made,
                    Err(error) => {
                        tracing::warn!(%error, "WhatsApp history not kept");
                        return made;
                    }
                }
                tokio::time::sleep(pause).await;
            }
            pending = again;
        }
        made
    }

    /// Each request shows a sync notice on the phone: at launch, only fill a chat's first screen.
    async fn needs_backfill(&self, chat: &str) -> Result<bool, StoreError> {
        if self.store.is_complete(chat).await? {
            return Ok(false);
        }
        Ok(self.store.latest(chat, PAGE).await?.len() < PAGE as usize)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use tokio::sync::mpsc;

    use super::*;
    use crate::store::tests::{folder, message, ANA};
    use crate::{Attachment, BoxFuture, WhatsAppError, WhatsAppEvent};

    const BEN: &str = "33600000002@s.whatsapp.net";
    const CLUB: &str = "120363000000001@g.us";

    /// A phone that answers each request with the next batch scripted for its chat (nothing once
    /// they run out), through a channel the test turns into `receive` calls.
    struct Phone {
        asked: mpsc::UnboundedSender<(String, String)>,
        requests: Mutex<Vec<(String, Option<String>)>>,
    }

    impl WhatsAppApi for Phone {
        fn archive<'a>(
            &'a self,
            _: &'a str,
            _: bool,
            _: Option<&'a Message>,
        ) -> BoxFuture<'a, Result<(), WhatsAppError>> {
            Box::pin(async { Ok(()) })
        }
        fn pair_with_phone<'a>(
            &'a self,
            _: &'a str,
        ) -> BoxFuture<'a, Result<String, WhatsAppError>> {
            Box::pin(async { Err(WhatsAppError::Refused) })
        }
        fn send<'a>(
            &'a self,
            _: &'a str,
            _: &'a str,
            _: Option<&'a Message>,
            _: Option<crate::LinkPreview>,
        ) -> BoxFuture<'a, Result<Message, WhatsAppError>> {
            Box::pin(async { Err(WhatsAppError::Refused) })
        }
        fn react<'a>(
            &'a self,
            _: &'a Message,
            _: &'a str,
        ) -> BoxFuture<'a, Result<(), WhatsAppError>> {
            Box::pin(async { Err(WhatsAppError::Refused) })
        }
        fn download<'a>(
            &'a self,
            _: &'a Message,
            _: bool,
        ) -> BoxFuture<'a, Result<Vec<u8>, WhatsAppError>> {
            Box::pin(async { Err(WhatsAppError::MediaUnavailable) })
        }
        fn send_file<'a>(
            &'a self,
            _: &'a str,
            _: Attachment,
            _: &'a str,
        ) -> BoxFuture<'a, Result<Message, WhatsAppError>> {
            Box::pin(async { Err(WhatsAppError::Refused) })
        }
        fn send_voice<'a>(
            &'a self,
            _: &'a str,
            _: Vec<u8>,
            _: u32,
            _: Vec<u8>,
        ) -> BoxFuture<'a, Result<Message, WhatsAppError>> {
            Box::pin(async { Err(WhatsAppError::Refused) })
        }
        fn mark_read<'a>(
            &'a self,
            _: &'a str,
            _: &'a [Message],
        ) -> BoxFuture<'a, Result<(), WhatsAppError>> {
            Box::pin(async { Ok(()) })
        }
        fn find_number<'a>(
            &'a self,
            _: &'a str,
        ) -> BoxFuture<'a, Result<Option<String>, WhatsAppError>> {
            Box::pin(async { Ok(None) })
        }
        fn photo<'a>(
            &'a self,
            _: &'a str,
        ) -> BoxFuture<'a, Result<Option<Vec<u8>>, WhatsAppError>> {
            Box::pin(async { Ok(None) })
        }
        fn watch<'a>(&'a self, _: Option<&'a str>) -> BoxFuture<'a, Result<(), WhatsAppError>> {
            Box::pin(async { Ok(()) })
        }
        fn fetch_older<'a>(
            &'a self,
            chat: &'a str,
            oldest: Option<&'a Message>,
            _: u32,
        ) -> BoxFuture<'a, Result<String, WhatsAppError>> {
            Box::pin(async move {
                let mut requests = lock(&self.requests);
                let id = format!("r{}", requests.len());
                requests.push((chat.to_owned(), oldest.map(|message| message.id.clone())));
                drop(requests);
                self.asked
                    .send((id.clone(), chat.to_owned()))
                    .map_err(|_| WhatsAppError::Unreachable)?;
                Ok(id)
            })
        }
        fn next_event(&self) -> BoxFuture<'_, Result<WhatsAppEvent, WhatsAppError>> {
            Box::pin(std::future::pending())
        }
        fn sign_out(&self) -> BoxFuture<'_, Result<(), WhatsAppError>> {
            Box::pin(async { Ok(()) })
        }
        fn close(&self) -> BoxFuture<'_, ()> {
            Box::pin(async {})
        }
    }

    /// The history, its phone, and the task answering for the phone: `None` in a chat's script
    /// is a request left unanswered.
    async fn history(
        script: HashMap<&'static str, Vec<Option<Vec<Message>>>>,
    ) -> (Arc<History>, Arc<Phone>) {
        let (asked, mut requests) = mpsc::unbounded_channel();
        let phone = Arc::new(Phone {
            asked,
            requests: Mutex::new(Vec::new()),
        });
        let store = MessageStore::open(&folder().join("messages.db"))
            .await
            .unwrap();
        // Only a left-unanswered request needs the timeout to fire; an answered one writes to
        // SQLite first, which under load can outlast a short wait.
        let unanswered = script.values().flatten().any(Option::is_none);
        let timeout = if unanswered {
            Duration::from_millis(200)
        } else {
            Duration::from_secs(10)
        };
        let history = Arc::new(History::new(phone.clone(), store, timeout));
        let answering = Arc::clone(&history);
        tokio::spawn(async move {
            let mut script: HashMap<String, _> = script
                .into_iter()
                .map(|(chat, batches)| (chat.to_owned(), batches))
                .collect();
            while let Some((id, chat)) = requests.recv().await {
                let batches = script.entry(chat).or_default();
                let answer = if batches.is_empty() {
                    Some(Vec::new())
                } else {
                    batches.remove(0)
                };
                if let Some(messages) = answer {
                    answering
                        .receive(Some(&id), &messages, messages.len())
                        .await
                        .unwrap();
                }
            }
        });
        (history, phone)
    }

    fn asked(phone: &Phone) -> Vec<(String, Option<String>)> {
        lock(&phone.requests).clone()
    }

    #[tokio::test]
    async fn the_backfill_stops_for_a_chat_when_the_phone_has_nothing_older() {
        let older = vec![message(ANA, "a1", 10), message(ANA, "a2", 20)];
        let (history, phone) = history(HashMap::from([(ANA, vec![Some(older)])])).await;
        history
            .store()
            .insert(&[message(ANA, "a3", 30)])
            .await
            .unwrap();

        let made = history
            .backfill(vec![ANA.into()], 60, Duration::ZERO, || true)
            .await;

        assert_eq!(made, 2);
        assert_eq!(
            asked(&phone),
            [
                (ANA.to_owned(), Some("a3".to_owned())),
                (ANA.to_owned(), Some("a1".to_owned()))
            ]
        );
        assert!(history.store().is_complete(ANA).await.unwrap());
        assert_eq!(
            history
                .backfill(vec![ANA.into()], 60, Duration::ZERO, || true)
                .await,
            0
        );
    }

    #[tokio::test]
    async fn the_backfill_leaves_chats_with_a_page_on_disk_and_stops_when_nothing_is_new() {
        let known = message(BEN, "b0", 5);
        let (history, phone) =
            history(HashMap::from([(BEN, vec![Some(vec![known.clone()])])])).await;
        let page: Vec<Message> = (0..i64::from(PAGE))
            .map(|at| message(ANA, &format!("a{at}"), 100 + at))
            .collect();
        history.store().insert(&page).await.unwrap();
        history.store().insert(&[known]).await.unwrap();

        let made = history
            .backfill(vec![ANA.into(), BEN.into()], 60, Duration::ZERO, || true)
            .await;

        assert_eq!(made, 1);
        assert_eq!(asked(&phone), [(BEN.to_owned(), Some("b0".to_owned()))]);
    }

    #[tokio::test]
    async fn the_backfill_takes_chats_in_turn_and_respects_its_budget() {
        let batch = |chat: &str, from: i64| {
            Some(
                (from..from + 3)
                    .map(|at| message(chat, &format!("{chat}-{at}"), at))
                    .collect(),
            )
        };
        let (history, phone) = history(HashMap::from([
            (ANA, vec![batch(ANA, 100), batch(ANA, 50), batch(ANA, 10)]),
            (BEN, vec![batch(BEN, 100), batch(BEN, 50), batch(BEN, 10)]),
        ]))
        .await;

        let made = history
            .backfill(vec![ANA.into(), BEN.into()], 3, Duration::ZERO, || true)
            .await;

        assert_eq!(made, 3);
        let chats: Vec<String> = asked(&phone).into_iter().map(|(chat, _)| chat).collect();
        assert_eq!(chats, [ANA, BEN, ANA]);
    }

    #[tokio::test]
    async fn the_backfill_stops_when_the_phone_is_offline() {
        let (history, phone) = history(HashMap::from([(ANA, vec![None])])).await;
        let made = history
            .backfill(vec![ANA.into(), BEN.into()], 60, Duration::ZERO, || true)
            .await;
        assert_eq!(made, 1);
        assert_eq!(asked(&phone).len(), 1);
        assert!(!history.store().is_complete(ANA).await.unwrap());
    }

    #[tokio::test]
    async fn older_pages_come_from_the_disk_then_the_phone_then_end() {
        let (history, phone) = history(HashMap::from([(
            CLUB,
            vec![Some(vec![message(CLUB, "c1", 10)])],
        )]))
        .await;
        history
            .store()
            .insert(&[message(CLUB, "c2", 20), message(CLUB, "c3", 30)])
            .await
            .unwrap();

        let disk = history.older(CLUB, Some("c3")).await.unwrap();
        assert_eq!(disk.messages, [message(CLUB, "c2", 20)]);
        assert!(asked(&phone).is_empty());

        let phone_page = history.older(CLUB, Some("c2")).await.unwrap();
        assert_eq!(phone_page.messages, [message(CLUB, "c1", 10)]);
        assert_eq!(phone_page.end, None);

        let start = history.older(CLUB, Some("c1")).await.unwrap();
        assert_eq!(start.end, Some(End::Start));
        assert_eq!(asked(&phone).len(), 2);
        let again = history.older(CLUB, Some("c1")).await.unwrap();
        assert_eq!(again.end, Some(End::Start));
        assert_eq!(asked(&phone).len(), 2);
    }

    #[tokio::test]
    async fn a_late_answer_is_kept_but_wakes_no_other_request() {
        let (history, _) = history(HashMap::from([(ANA, vec![None])])).await;
        history
            .store()
            .insert(&[message(ANA, "a2", 20)])
            .await
            .unwrap();
        let older = history.older(ANA, Some("a2")).await.unwrap();
        assert_eq!(older.end, Some(End::Offline));

        let late = [message(ANA, "a1", 10)];
        assert_eq!(history.receive(Some("r0"), &late, 1).await.unwrap(), 1);
        assert_eq!(history.older(ANA, Some("a2")).await.unwrap().messages, late);
    }

    #[tokio::test]
    async fn an_answer_of_messages_already_kept_is_not_the_start() {
        let (history, _) = history(HashMap::from([(
            ANA,
            vec![Some(vec![message(ANA, "a2", 20)])],
        )]))
        .await;
        history
            .store()
            .insert(&[message(ANA, "a2", 20), message(ANA, "a3", 30)])
            .await
            .unwrap();

        let older = history.older(ANA, Some("a2")).await.unwrap();

        assert_eq!(older.end, None);
        assert!(!history.store().is_complete(ANA).await.unwrap());
    }
}
