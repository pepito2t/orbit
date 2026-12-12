//! Trello, the parts Orbit uses: who signed in, their open boards, a board's open lists and
//! cards, and moving, adding and completing cards. Implements [`KanbanSource`].

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};

use orbit_core::ports::KanbanSource;
use orbit_core::{KanbanBoard, KanbanCard, KanbanColumn, KanbanContent, KanbanLabel, KanbanMember};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use tokio::sync::Mutex;

pub const API: &str = "https://api.trello.com/1";
const TIMEOUT: Duration = Duration::from_secs(20);
/// Trello allows 100 requests per 10 seconds per token.
const WINDOW: Duration = Duration::from_secs(10);
const WINDOW_REQUESTS: usize = 100;
const RETRIES: u32 = 3;

#[derive(Debug, thiserror::Error)]
pub enum TrelloError {
    #[error("the token was refused")]
    Unauthorized,
    #[error("rate limited")]
    RateLimited,
    #[error("not found")]
    NotFound,
    #[error("network error: {0}")]
    Network(String),
    #[error("unexpected answer: {0}")]
    Protocol(String),
}

impl From<reqwest::Error> for TrelloError {
    fn from(error: reqwest::Error) -> Self {
        TrelloError::Network(error.to_string())
    }
}

/// The page that hands the user a token for `key`. With `return_url` Trello redirects there
/// with `#token=…`; without it, it shows the token to copy.
pub fn authorize_url(key: &str, return_url: Option<&str>) -> Result<String, TrelloError> {
    let mut url = reqwest::Url::parse_with_params(
        "https://trello.com/1/authorize",
        &[
            ("expiration", "never"),
            ("scope", "read,write"),
            ("response_type", "token"),
            ("name", "Orbit"),
            ("key", key),
        ],
    )
    .map_err(|error| TrelloError::Protocol(error.to_string()))?;
    if let Some(return_url) = return_url {
        url.query_pairs_mut()
            .append_pair("callback_method", "fragment")
            .append_pair("return_url", return_url);
    }
    Ok(url.into())
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Me {
    #[serde(rename = "fullName")]
    pub full_name: String,
    pub username: String,
}

/// No `Debug`: holds the token. Cloning shares the rate-limit window.
#[derive(Clone)]
pub struct Trello {
    base: String,
    authorization: String,
    http: reqwest::Client,
    /// When the requests of the last `WINDOW` were sent, oldest first.
    sent: Arc<Mutex<VecDeque<Instant>>>,
}

impl Trello {
    pub fn new(base: &str, key: &str, token: &str) -> Result<Self, TrelloError> {
        Ok(Trello {
            base: base.trim_end_matches('/').to_owned(),
            // The header keeps the token out of URLs, and so out of logs and proxies.
            authorization: format!(r#"OAuth oauth_consumer_key="{key}", oauth_token="{token}""#),
            http: reqwest::Client::builder()
                .timeout(TIMEOUT)
                .user_agent("Orbit")
                .build()?,
            sent: Arc::default(),
        })
    }

    pub async fn me(&self) -> Result<Me, TrelloError> {
        self.get("/members/me", &[("fields", "fullName,username")])
            .await
    }

    /// Waits until one more request fits in Trello's window, then books it.
    async fn throttle(&self) {
        loop {
            let wait = {
                let mut sent = self.sent.lock().await;
                let now = Instant::now();
                match wait_needed(&mut sent, now) {
                    None => {
                        sent.push_back(now);
                        return;
                    }
                    Some(wait) => wait,
                }
            };
            tracing::debug!(?wait, "trello rate window full");
            tokio::time::sleep(wait).await;
        }
    }

    /// Sends `build`'s request, backing off and retrying on 429.
    async fn send(
        &self,
        build: impl Fn() -> reqwest::RequestBuilder,
    ) -> Result<reqwest::Response, TrelloError> {
        let mut attempt = 0;
        loop {
            self.throttle().await;
            let response = build()
                .header(reqwest::header::AUTHORIZATION, &self.authorization)
                .send()
                .await?;
            let status = response.status().as_u16();
            match status {
                200..=299 => return Ok(response),
                429 if attempt < RETRIES => {
                    attempt += 1;
                    let wait = Duration::from_secs(2u64.pow(attempt));
                    tracing::warn!(?wait, "trello rate limited, backing off");
                    tokio::time::sleep(wait).await;
                }
                429 => return Err(TrelloError::RateLimited),
                401 => return Err(TrelloError::Unauthorized),
                404 => return Err(TrelloError::NotFound),
                _ => {
                    let body = response.text().await.unwrap_or_default();
                    return Err(TrelloError::Protocol(format!(
                        "{status}: {}",
                        body.chars().take(200).collect::<String>()
                    )));
                }
            }
        }
    }

    async fn get<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, TrelloError> {
        let url = format!("{}{path}", self.base);
        let response = self.send(|| self.http.get(&url).query(query)).await?;
        response
            .json()
            .await
            .map_err(|error| TrelloError::Protocol(error.to_string()))
    }
}

/// How long to wait before one more request fits; drops the requests that left the window.
fn wait_needed(sent: &mut VecDeque<Instant>, now: Instant) -> Option<Duration> {
    while sent
        .front()
        .is_some_and(|first| now.duration_since(*first) >= WINDOW)
    {
        sent.pop_front();
    }
    if sent.len() < WINDOW_REQUESTS {
        return None;
    }
    sent.front()
        .map(|first| WINDOW.saturating_sub(now.duration_since(*first)))
}

#[derive(Deserialize)]
struct RawOrganization {
    #[serde(rename = "displayName")]
    display_name: String,
}

#[derive(Deserialize)]
struct RawBoard {
    id: String,
    name: String,
    url: String,
    organization: Option<RawOrganization>,
}

#[derive(Deserialize)]
struct RawList {
    id: String,
    name: String,
    pos: f64,
}

#[derive(Deserialize)]
struct RawLabel {
    name: String,
    color: Option<String>,
}

#[derive(Deserialize, Default)]
struct RawBadges {
    #[serde(rename = "checkItems", default)]
    check_items: u32,
    #[serde(rename = "checkItemsChecked", default)]
    check_items_checked: u32,
}

#[derive(Deserialize)]
struct RawCard {
    id: String,
    name: String,
    #[serde(rename = "idList")]
    id_list: String,
    pos: f64,
    #[serde(rename = "shortUrl")]
    short_url: String,
    #[serde(default)]
    labels: Vec<RawLabel>,
    #[serde(rename = "idMembers", default)]
    id_members: Vec<String>,
    due: Option<String>,
    #[serde(rename = "dueComplete", default)]
    due_complete: bool,
    #[serde(default)]
    badges: RawBadges,
}

#[derive(Deserialize)]
struct RawMember {
    id: String,
    #[serde(rename = "fullName")]
    full_name: String,
    #[serde(rename = "avatarUrl")]
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct RawContent {
    #[serde(default)]
    lists: Vec<RawList>,
    #[serde(default)]
    cards: Vec<RawCard>,
    #[serde(default)]
    members: Vec<RawMember>,
}

fn boards_from(raw: Vec<RawBoard>) -> Vec<KanbanBoard> {
    raw.into_iter()
        .map(|board| KanbanBoard {
            id: board.id,
            name: board.name,
            workspace: board.organization.map(|org| org.display_name),
            url: board.url,
        })
        .collect()
}

fn card_from(card: RawCard, members: &HashMap<String, KanbanMember>) -> KanbanCard {
    let total = card.badges.check_items;
    KanbanCard {
        id: card.id,
        column_id: card.id_list,
        title: card.name,
        pos: card.pos,
        url: card.short_url,
        labels: card
            .labels
            .into_iter()
            .map(|label| KanbanLabel {
                name: label.name,
                color: label.color,
            })
            .collect(),
        members: card
            .id_members
            .iter()
            .filter_map(|id| members.get(id).cloned())
            .collect(),
        due: card.due,
        due_complete: card.due_complete,
        checklist: (total > 0).then_some((card.badges.check_items_checked, total)),
    }
}

fn content_from(raw: RawContent) -> KanbanContent {
    let members: HashMap<String, KanbanMember> = raw
        .members
        .into_iter()
        .map(|member| {
            let member = KanbanMember {
                avatar_url: member.avatar_url.map(|url| format!("{url}/50.png")),
                id: member.id,
                name: member.full_name,
            };
            (member.id.clone(), member)
        })
        .collect();
    let mut lists = raw.lists;
    lists.sort_by(|a, b| a.pos.total_cmp(&b.pos));
    let mut cards: Vec<KanbanCard> = raw
        .cards
        .into_iter()
        .map(|card| card_from(card, &members))
        .collect();
    cards.sort_by(|a, b| a.pos.total_cmp(&b.pos));
    KanbanContent {
        columns: lists
            .into_iter()
            .map(|list| KanbanColumn {
                id: list.id,
                name: list.name,
            })
            .collect(),
        cards,
    }
}

const CARD_FIELDS: &str = "name,idList,pos,shortUrl,labels,idMembers,due,dueComplete,badges";

impl KanbanSource for Trello {
    type Error = TrelloError;

    async fn boards(&self) -> Result<Vec<KanbanBoard>, TrelloError> {
        let raw: Vec<RawBoard> = self
            .get(
                "/members/me/boards",
                &[
                    ("filter", "open"),
                    ("fields", "name,url"),
                    ("organization", "true"),
                    ("organization_fields", "displayName"),
                ],
            )
            .await?;
        Ok(boards_from(raw))
    }

    /// One request for lists, cards and members, to stay far under the rate limit.
    async fn content(&self, board: &str) -> Result<KanbanContent, TrelloError> {
        let raw: RawContent = self
            .get(
                &format!("/boards/{board}"),
                &[
                    ("fields", "id"),
                    ("lists", "open"),
                    ("list_fields", "name,pos"),
                    ("cards", "open"),
                    ("card_fields", CARD_FIELDS),
                    ("members", "all"),
                    ("member_fields", "fullName,avatarUrl"),
                ],
            )
            .await?;
        Ok(content_from(raw))
    }

    async fn move_card(&self, card: &str, column: &str, pos: f64) -> Result<(), TrelloError> {
        let url = format!("{}/cards/{card}", self.base);
        let pos = pos.to_string();
        self.send(|| {
            self.http
                .put(&url)
                .query(&[("idList", column), ("pos", pos.as_str())])
        })
        .await?;
        Ok(())
    }

    async fn create_card(&self, column: &str, title: &str) -> Result<KanbanCard, TrelloError> {
        let url = format!("{}/cards", self.base);
        let response = self
            .send(|| {
                self.http.post(&url).query(&[
                    ("idList", column),
                    ("name", title),
                    ("pos", "bottom"),
                ])
            })
            .await?;
        let card: RawCard = response
            .json()
            .await
            .map_err(|error| TrelloError::Protocol(error.to_string()))?;
        Ok(card_from(card, &HashMap::new()))
    }

    async fn set_due_complete(&self, card: &str, complete: bool) -> Result<(), TrelloError> {
        let url = format!("{}/cards/{card}", self.base);
        let complete = if complete { "true" } else { "false" };
        self.send(|| self.http.put(&url).query(&[("dueComplete", complete)]))
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn parses_boards_with_their_workspace() {
        let raw: Vec<RawBoard> =
            serde_json::from_str(include_str!("fixtures/boards.json")).unwrap();
        let boards = boards_from(raw);
        assert_eq!(boards.len(), 2);
        assert_eq!(boards[0].name, "Launch");
        assert_eq!(boards[0].workspace.as_deref(), Some("Acme"));
        assert_eq!(boards[1].workspace, None);
    }

    #[test]
    fn parses_a_board_in_order_with_card_details() {
        let raw: RawContent = serde_json::from_str(include_str!("fixtures/board.json")).unwrap();
        let content = content_from(raw);
        let columns: Vec<&str> = content.columns.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(columns, ["To do", "Doing"]);
        let titles: Vec<&str> = content.cards.iter().map(|c| c.title.as_str()).collect();
        assert_eq!(titles, ["Write copy", "Ship it"]);

        let card = &content.cards[0];
        assert_eq!(card.column_id, "l1");
        assert_eq!(card.checklist, Some((1, 3)));
        assert_eq!(card.due.as_deref(), Some("2026-12-14T09:00:00.000Z"));
        assert!(!card.due_complete);
        assert_eq!(card.labels[0].color.as_deref(), Some("green"));
        assert_eq!(card.labels[1].color, None);
        assert_eq!(card.members[0].name, "Ada Lovelace");
        assert_eq!(
            card.members[0].avatar_url.as_deref(),
            Some("https://trello-members.s3.amazonaws.com/m1/abc/50.png")
        );

        let other = &content.cards[1];
        assert_eq!(other.checklist, None);
        assert!(other.members.is_empty());
    }

    #[test]
    fn the_window_lets_100_requests_through_then_waits() {
        let start = Instant::now();
        let mut sent: VecDeque<Instant> = (0..WINDOW_REQUESTS).map(|_| start).collect();
        let wait = wait_needed(&mut sent, start + Duration::from_secs(4)).unwrap();
        assert_eq!(wait, Duration::from_secs(6));
        assert_eq!(wait_needed(&mut sent, start + WINDOW), None);
        assert!(sent.is_empty());
    }

    #[test]
    fn authorize_url_carries_the_return_url_only_when_given() {
        let pasted = authorize_url("k", None).unwrap();
        assert!(pasted.contains("key=k") && pasted.contains("scope=read%2Cwrite"));
        assert!(!pasted.contains("return_url"));
        let redirected = authorize_url("k", Some("http://127.0.0.1:1/")).unwrap();
        assert!(redirected.contains("callback_method=fragment"));
        assert!(redirected.contains("return_url=http%3A%2F%2F127.0.0.1%3A1%2F"));
    }
}
