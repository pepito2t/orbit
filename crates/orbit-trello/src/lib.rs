//! Trello, the parts Orbit uses: who signed in, their open boards, a board's open lists and
//! cards, and editing boards, lists, cards, checklists and comments. Implements [`KanbanSource`].

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};

use orbit_core::ports::KanbanSource;
use orbit_core::{
    KanbanAttachment, KanbanBoard, KanbanCard, KanbanCardChanges, KanbanCardDetail,
    KanbanCheckItem, KanbanChecklist, KanbanColumn, KanbanComment, KanbanContent, KanbanLabel,
    KanbanMember,
};
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};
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
            ("expiration", "30days"),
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
    pub id: String,
    #[serde(rename = "fullName")]
    pub full_name: String,
    pub username: String,
    /// The picture's base URL: Trello serves sizes at `{avatar_url}/50.png`.
    #[serde(rename = "avatarUrl", default)]
    pub avatar_url: Option<String>,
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
        self.get(
            "/members/me",
            &[("fields", "id,fullName,username,avatarUrl")],
        )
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
        parsed(response).await
    }

    /// A write with its parameters as a JSON body, which keeps long text out of the URL.
    async fn write(
        &self,
        method: Method,
        path: &str,
        body: &Value,
    ) -> Result<reqwest::Response, TrelloError> {
        let url = format!("{}{path}", self.base);
        self.send(|| self.http.request(method.clone(), &url).json(body))
            .await
    }
}

async fn parsed<T: DeserializeOwned>(response: reqwest::Response) -> Result<T, TrelloError> {
    response
        .json()
        .await
        .map_err(|error| TrelloError::Protocol(error.to_string()))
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
    id: String,
    #[serde(rename = "displayName")]
    display_name: String,
}

#[derive(Deserialize)]
struct RawBoard {
    id: String,
    name: String,
    url: String,
    #[serde(rename = "idOrganization")]
    id_organization: Option<String>,
}

#[derive(Deserialize)]
struct RawList {
    id: String,
    name: String,
    pos: f64,
}

#[derive(Deserialize)]
struct RawLabel {
    id: String,
    #[serde(default)]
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
    #[serde(default)]
    labels: Vec<RawLabel>,
}

#[derive(Deserialize)]
struct RawCheckItem {
    id: String,
    name: String,
    state: String,
    pos: f64,
}

#[derive(Deserialize)]
struct RawChecklist {
    id: String,
    name: String,
    #[serde(default)]
    pos: f64,
    #[serde(rename = "checkItems", default)]
    check_items: Vec<RawCheckItem>,
}

#[derive(Deserialize, Default)]
struct RawActionData {
    #[serde(default)]
    text: String,
}

#[derive(Deserialize)]
struct RawAction {
    id: String,
    date: String,
    #[serde(default)]
    data: RawActionData,
    #[serde(rename = "memberCreator")]
    member_creator: Option<RawMember>,
}

#[derive(Deserialize)]
struct RawAttachment {
    id: String,
    name: String,
    url: String,
}

#[derive(Deserialize)]
struct RawCardDetail {
    #[serde(flatten)]
    card: RawCard,
    #[serde(default)]
    desc: String,
    #[serde(default)]
    members: Vec<RawMember>,
    #[serde(default)]
    checklists: Vec<RawChecklist>,
    #[serde(default)]
    actions: Vec<RawAction>,
    #[serde(default)]
    attachments: Vec<RawAttachment>,
}

/// `workspaces` names the user's organizations; a board of one they are not in keeps its id only.
fn board_from(board: RawBoard, workspaces: &HashMap<String, String>) -> KanbanBoard {
    KanbanBoard {
        workspace: board
            .id_organization
            .as_ref()
            .and_then(|id| workspaces.get(id))
            .cloned(),
        id: board.id,
        name: board.name,
        workspace_id: board.id_organization,
        url: board.url,
        account: None,
    }
}

fn boards_from(raw: Vec<RawBoard>, organizations: Vec<RawOrganization>) -> Vec<KanbanBoard> {
    let workspaces: HashMap<String, String> = organizations
        .into_iter()
        .map(|org| (org.id, org.display_name))
        .collect();
    raw.into_iter()
        .map(|board| board_from(board, &workspaces))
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
        labels: card.labels.into_iter().map(label_from).collect(),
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

fn label_from(label: RawLabel) -> KanbanLabel {
    KanbanLabel {
        id: label.id,
        name: label.name,
        color: label.color,
    }
}

fn member_from(member: RawMember) -> KanbanMember {
    KanbanMember {
        avatar_url: member.avatar_url.map(|url| format!("{url}/50.png")),
        id: member.id,
        name: member.full_name,
    }
}

fn members_by_id(members: &[KanbanMember]) -> HashMap<String, KanbanMember> {
    members
        .iter()
        .map(|member| (member.id.clone(), member.clone()))
        .collect()
}

fn content_from(raw: RawContent) -> KanbanContent {
    let board_members: Vec<KanbanMember> = raw.members.into_iter().map(member_from).collect();
    let members = members_by_id(&board_members);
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
        labels: raw.labels.into_iter().map(label_from).collect(),
        members: board_members,
    }
}

fn check_item_from(item: RawCheckItem) -> KanbanCheckItem {
    KanbanCheckItem {
        id: item.id,
        name: item.name,
        checked: item.state == "complete",
    }
}

fn checklist_from(checklist: RawChecklist) -> KanbanChecklist {
    let mut items = checklist.check_items;
    items.sort_by(|a, b| a.pos.total_cmp(&b.pos));
    KanbanChecklist {
        id: checklist.id,
        name: checklist.name,
        items: items.into_iter().map(check_item_from).collect(),
    }
}

fn comment_from(action: RawAction) -> KanbanComment {
    KanbanComment {
        id: action.id,
        author: action.member_creator.map(member_from),
        text: action.data.text,
        date: action.date,
    }
}

fn detail_from(raw: RawCardDetail) -> KanbanCardDetail {
    let members: Vec<KanbanMember> = raw.members.into_iter().map(member_from).collect();
    let mut checklists = raw.checklists;
    checklists.sort_by(|a, b| a.pos.total_cmp(&b.pos));
    KanbanCardDetail {
        card: card_from(raw.card, &members_by_id(&members)),
        description: raw.desc,
        checklists: checklists.into_iter().map(checklist_from).collect(),
        comments: raw.actions.into_iter().map(comment_from).collect(),
        attachments: raw
            .attachments
            .into_iter()
            .map(|attachment| KanbanAttachment {
                id: attachment.id,
                name: attachment.name,
                url: attachment.url,
            })
            .collect(),
    }
}

/// The body of `PUT /cards/{id}` for `changes`; Trello takes id sets comma-separated and a
/// `null` due to remove it.
fn card_body(column: &str, title: &str, description: Option<&str>) -> Value {
    let mut body = json!({ "idList": column, "name": title, "pos": "bottom" });
    if let Some(description) = description.filter(|text| !text.trim().is_empty()) {
        body["desc"] = json!(description);
    }
    body
}

fn card_changes_body(changes: &KanbanCardChanges) -> Value {
    let mut body = Map::new();
    if let Some(title) = &changes.title {
        body.insert("name".into(), json!(title));
    }
    if let Some(description) = &changes.description {
        body.insert("desc".into(), json!(description));
    }
    if let Some(due) = &changes.due {
        let due = if due.is_empty() {
            Value::Null
        } else {
            json!(due)
        };
        body.insert("due".into(), due);
    }
    if let Some(complete) = changes.due_complete {
        body.insert("dueComplete".into(), json!(complete));
    }
    if let Some(column) = &changes.column_id {
        body.insert("idList".into(), json!(column));
        body.insert("pos".into(), json!("bottom"));
    }
    if let Some(labels) = &changes.label_ids {
        body.insert("idLabels".into(), json!(labels.join(",")));
    }
    if let Some(members) = &changes.member_ids {
        body.insert("idMembers".into(), json!(members.join(",")));
    }
    if let Some(archived) = changes.archived {
        body.insert("closed".into(), json!(archived));
    }
    Value::Object(body)
}

/// Query of `GET /cards/{id}`: the card, its members, checklists, attachments and comments in
/// one request.
const DETAIL_QUERY: &[(&str, &str)] = &[
    ("fields", DETAIL_FIELDS),
    ("members", "true"),
    ("member_fields", "fullName,avatarUrl"),
    ("checklists", "all"),
    ("checklist_fields", "name,pos"),
    ("attachments", "true"),
    ("attachment_fields", "name,url"),
    ("actions", "commentCard"),
    ("action_fields", "data,date"),
    ("action_memberCreator_fields", "fullName,avatarUrl"),
];
const DETAIL_FIELDS: &str = "name,idList,pos,shortUrl,labels,idMembers,due,dueComplete,badges,desc";

const CARD_FIELDS: &str = "name,idList,pos,shortUrl,labels,idMembers,due,dueComplete,badges";

impl KanbanSource for Trello {
    type Error = TrelloError;

    async fn boards(&self) -> Result<Vec<KanbanBoard>, TrelloError> {
        let raw: Vec<RawBoard> = self
            .get(
                "/members/me/boards",
                &[("filter", "open"), ("fields", "name,url,idOrganization")],
            )
            .await?;
        // One call for every workspace name, rather than one per board.
        let organizations: Vec<RawOrganization> = self
            .get("/members/me/organizations", &[("fields", "displayName")])
            .await?;
        Ok(boards_from(raw, organizations))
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
                    ("labels", "all"),
                    ("label_fields", "name,color"),
                    ("labels_limit", "1000"),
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

    async fn create_card(
        &self,
        column: &str,
        title: &str,
        description: Option<&str>,
    ) -> Result<KanbanCard, TrelloError> {
        let body = card_body(column, title, description);
        let response = self.write(Method::POST, "/cards", &body).await?;
        let card: RawCard = parsed(response).await?;
        Ok(card_from(card, &HashMap::new()))
    }

    async fn set_due_complete(&self, card: &str, complete: bool) -> Result<(), TrelloError> {
        let url = format!("{}/cards/{card}", self.base);
        let complete = if complete { "true" } else { "false" };
        self.send(|| self.http.put(&url).query(&[("dueComplete", complete)]))
            .await?;
        Ok(())
    }

    async fn create_board(
        &self,
        name: &str,
        workspace: Option<&str>,
    ) -> Result<KanbanBoard, TrelloError> {
        let mut body = json!({ "name": name, "defaultLists": true });
        if let Some(workspace) = workspace {
            body["idOrganization"] = json!(workspace);
        }
        let response = self.write(Method::POST, "/boards", &body).await?;
        let board: RawBoard = parsed(response).await?;
        Ok(board_from(board, &HashMap::new()))
    }

    async fn create_column(&self, board: &str, name: &str) -> Result<KanbanColumn, TrelloError> {
        let body = json!({ "name": name, "idBoard": board, "pos": "bottom" });
        let response = self.write(Method::POST, "/lists", &body).await?;
        let list: RawList = parsed(response).await?;
        Ok(KanbanColumn {
            id: list.id,
            name: list.name,
        })
    }

    async fn rename_column(&self, column: &str, name: &str) -> Result<(), TrelloError> {
        let body = json!({ "name": name });
        self.write(Method::PUT, &format!("/lists/{column}"), &body)
            .await?;
        Ok(())
    }

    async fn archive_column(&self, column: &str) -> Result<(), TrelloError> {
        let body = json!({ "value": true });
        self.write(Method::PUT, &format!("/lists/{column}/closed"), &body)
            .await?;
        Ok(())
    }

    async fn card(&self, card: &str) -> Result<KanbanCardDetail, TrelloError> {
        let raw: RawCardDetail = self.get(&format!("/cards/{card}"), DETAIL_QUERY).await?;
        Ok(detail_from(raw))
    }

    async fn update_card(
        &self,
        card: &str,
        changes: &KanbanCardChanges,
    ) -> Result<(), TrelloError> {
        self.write(
            Method::PUT,
            &format!("/cards/{card}"),
            &card_changes_body(changes),
        )
        .await?;
        Ok(())
    }

    async fn add_checklist(&self, card: &str, name: &str) -> Result<KanbanChecklist, TrelloError> {
        let body = json!({ "name": name });
        let response = self
            .write(Method::POST, &format!("/cards/{card}/checklists"), &body)
            .await?;
        Ok(checklist_from(parsed(response).await?))
    }

    async fn delete_checklist(&self, checklist: &str) -> Result<(), TrelloError> {
        self.write(
            Method::DELETE,
            &format!("/checklists/{checklist}"),
            &json!({}),
        )
        .await?;
        Ok(())
    }

    async fn add_check_item(
        &self,
        checklist: &str,
        name: &str,
    ) -> Result<KanbanCheckItem, TrelloError> {
        let body = json!({ "name": name, "pos": "bottom" });
        let response = self
            .write(
                Method::POST,
                &format!("/checklists/{checklist}/checkItems"),
                &body,
            )
            .await?;
        Ok(check_item_from(parsed(response).await?))
    }

    async fn update_check_item(
        &self,
        card: &str,
        item: &str,
        name: Option<&str>,
        checked: Option<bool>,
    ) -> Result<(), TrelloError> {
        self.write(
            Method::PUT,
            &format!("/cards/{card}/checkItem/{item}"),
            &check_item_body(name, checked),
        )
        .await?;
        Ok(())
    }

    async fn delete_check_item(&self, checklist: &str, item: &str) -> Result<(), TrelloError> {
        self.write(
            Method::DELETE,
            &format!("/checklists/{checklist}/checkItems/{item}"),
            &json!({}),
        )
        .await?;
        Ok(())
    }

    async fn add_comment(&self, card: &str, text: &str) -> Result<KanbanComment, TrelloError> {
        let body = json!({ "text": text });
        let response = self
            .write(
                Method::POST,
                &format!("/cards/{card}/actions/comments"),
                &body,
            )
            .await?;
        Ok(comment_from(parsed(response).await?))
    }
}

fn check_item_body(name: Option<&str>, checked: Option<bool>) -> Value {
    let mut body = Map::new();
    if let Some(name) = name {
        body.insert("name".into(), json!(name));
    }
    if let Some(checked) = checked {
        let state = if checked { "complete" } else { "incomplete" };
        body.insert("state".into(), json!(state));
    }
    Value::Object(body)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn parses_boards_with_their_workspace() {
        let raw: Vec<RawBoard> =
            serde_json::from_str(include_str!("fixtures/boards.json")).unwrap();
        let organizations: Vec<RawOrganization> =
            serde_json::from_str(r#"[{"id": "o1", "displayName": "Acme"}]"#).unwrap();
        let boards = boards_from(raw, organizations);
        assert_eq!(boards.len(), 2);
        assert_eq!(boards[0].name, "Launch");
        assert_eq!(boards[0].workspace.as_deref(), Some("Acme"));
        assert_eq!(boards[0].workspace_id.as_deref(), Some("o1"));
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
    fn parses_the_board_labels_and_members() {
        let raw: RawContent = serde_json::from_str(include_str!("fixtures/board.json")).unwrap();
        let content = content_from(raw);
        let labels: Vec<(&str, &str)> = content
            .labels
            .iter()
            .map(|label| (label.id.as_str(), label.name.as_str()))
            .collect();
        assert_eq!(labels, [("x", "copy"), ("y", "later"), ("z", "")]);
        assert_eq!(content.members.len(), 2);
        assert_eq!(content.members[1].avatar_url, None);
        assert_eq!(content.cards[0].labels[0].id, "x");
    }

    #[test]
    fn parses_a_card_with_checklists_comments_and_attachments() {
        let raw: RawCardDetail = serde_json::from_str(include_str!("fixtures/card.json")).unwrap();
        let detail = detail_from(raw);
        assert_eq!(detail.card.title, "Write copy");
        assert_eq!(detail.card.members[0].name, "Ada Lovelace");
        assert_eq!(detail.description, "Draft the **launch** post.");

        let names: Vec<&str> = detail.checklists.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["Before", "After"]);
        let items: Vec<(&str, bool)> = detail.checklists[0]
            .items
            .iter()
            .map(|item| (item.name.as_str(), item.checked))
            .collect();
        assert_eq!(items, [("Outline", true), ("Draft", false)]);

        assert_eq!(detail.comments.len(), 2);
        assert_eq!(detail.comments[0].text, "Looks good");
        assert_eq!(
            detail.comments[0].author.as_ref().map(|a| a.name.as_str()),
            Some("Ada Lovelace")
        );
        assert_eq!(detail.comments[1].author, None);
        assert_eq!(detail.attachments[0].url, "https://example.com/brief.pdf");
    }

    #[test]
    fn a_new_card_carries_its_description_when_it_has_one() {
        let body = card_body("l1", "Reply", Some("From [mail](orbit://block/x)"));
        assert_eq!(body["idList"], "l1");
        assert_eq!(body["desc"], "From [mail](orbit://block/x)");
        assert!(card_body("l1", "Reply", Some("  ")).get("desc").is_none());
        assert!(card_body("l1", "Reply", None).get("desc").is_none());
    }

    #[test]
    fn card_changes_send_only_what_changed() {
        let none = card_changes_body(&KanbanCardChanges::default());
        assert_eq!(none, json!({}));

        let changes = KanbanCardChanges {
            title: Some("New".into()),
            due: Some(String::new()),
            column_id: Some("l2".into()),
            label_ids: Some(vec!["a".into(), "b".into()]),
            member_ids: Some(vec![]),
            archived: Some(true),
            ..KanbanCardChanges::default()
        };
        assert_eq!(
            card_changes_body(&changes),
            json!({
                "name": "New",
                "due": null,
                "idList": "l2",
                "pos": "bottom",
                "idLabels": "a,b",
                "idMembers": "",
                "closed": true,
            })
        );
        let due = KanbanCardChanges {
            due: Some("2026-12-14T09:00:00.000Z".into()),
            due_complete: Some(false),
            description: Some("x".into()),
            ..KanbanCardChanges::default()
        };
        assert_eq!(
            card_changes_body(&due),
            json!({"due": "2026-12-14T09:00:00.000Z", "dueComplete": false, "desc": "x"})
        );
    }

    #[test]
    fn check_item_changes_map_to_trello_states() {
        assert_eq!(
            check_item_body(None, Some(true)),
            json!({"state": "complete"})
        );
        assert_eq!(
            check_item_body(Some("Renamed"), Some(false)),
            json!({"name": "Renamed", "state": "incomplete"})
        );
    }

    #[test]
    fn the_detail_asks_for_everything_in_one_request() {
        let asked: HashMap<&str, &str> = DETAIL_QUERY.iter().copied().collect();
        assert_eq!(asked["checklists"], "all");
        assert_eq!(asked["actions"], "commentCard");
        assert!(asked["fields"].contains("desc"));
        assert_eq!(asked["members"], "true");
        assert_eq!(asked["attachments"], "true");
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
