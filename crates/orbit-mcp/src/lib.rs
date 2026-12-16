//! MCP server exposing the Orbit workspace to Claude Code, Claude Desktop, opencode…
//!
//! It opens the same SQLite file as the app (WAL lets both write); the app notices the changes
//! through the store's change counter.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use orbit_core::ports::{
    BlockRepository, DocRepository, KanbanSource, LinkRepository, VaultRepository,
};
use orbit_core::{
    Block, BlockKind, BlockSummary, DocContent, KanbanBoard, KanbanCard, KanbanCardChanges,
    KanbanContent, Link, OffsetDateTime, Uuid,
};
use orbit_docs::{extract_links, write_atomic, write_new_note, LinkTarget};
use orbit_store::{workspace, Store, StoreError};
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{Implementation, ServerCapabilities, ServerConfig};
use rmcp::{tool, tool_handler, tool_router, ServerHandler, ServiceExt};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use thiserror::Error;

const DEFAULT_LIMIT: u32 = 20;
const MAX_LIMIT: u32 = 100;

const INSTRUCTIONS: &str = "Orbit is the user's personal workspace: docs and notes from Markdown \
vaults (Obsidian…), and Trello boards for tasks. Find blocks with search_blocks, read one with \
read_block (body, backlinks). To mention a block inside Markdown you write, use \
[Title](orbit://block/<id>): Orbit turns it into a live mention and a backlink. Tasks are Trello \
cards: list_boards, list_cards, then create_card (into the user's default list unless you pass \
one), move_card or archive_card. Dates are YYYY-MM-DD.";

#[derive(Debug, Error)]
pub enum ServeError {
    #[error("no Orbit workspace at {0}: open Orbit once, or check the --db path")]
    MissingDatabase(PathBuf),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("MCP transport failed: {0}")]
    Transport(String),
}

/// Serves MCP over stdin/stdout until the client disconnects; `kanban` backs the Trello tools.
pub async fn serve_stdio(
    db_path: &Path,
    kanban: Option<Arc<dyn Kanban>>,
) -> Result<(), ServeError> {
    // Never create an empty workspace by mistake: a wrong path must fail loudly.
    if !db_path.exists() {
        return Err(ServeError::MissingDatabase(db_path.to_path_buf()));
    }
    let store = Store::open(db_path).await?;
    let mut server = OrbitServer::new(store);
    if let Some(kanban) = kanban {
        server = server.with_kanban(kanban);
    }
    let running = server
        .serve(rmcp::transport::stdio())
        .await
        .map_err(|error| ServeError::Transport(error.to_string()))?;
    running
        .waiting()
        .await
        .map_err(|error| ServeError::Transport(error.to_string()))?;
    Ok(())
}

/// A boxed future: `KanbanSource`'s methods return `impl Future`, which a trait object can't.
pub type KanbanFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, String>> + Send + 'a>>;

/// The board service behind the Trello tools, and the list new cards go to by default.
pub trait Kanban: Send + Sync {
    fn boards(&self) -> KanbanFuture<'_, Vec<KanbanBoard>>;
    fn content<'a>(&'a self, board: &'a str) -> KanbanFuture<'a, KanbanContent>;
    fn create_card<'a>(
        &'a self,
        list: &'a str,
        title: &'a str,
        description: Option<&'a str>,
    ) -> KanbanFuture<'a, KanbanCard>;
    fn update_card<'a>(
        &'a self,
        card: &'a str,
        changes: &'a KanbanCardChanges,
    ) -> KanbanFuture<'a, ()>;
    /// The list chosen in Settings for new cards, read when a card is made.
    fn default_list(&self) -> Option<String>;
}

/// Any [`KanbanSource`] as a [`Kanban`], with a function that reads the default list.
pub struct KanbanPort<K> {
    pub source: K,
    pub default_list: Box<dyn Fn() -> Option<String> + Send + Sync>,
}

impl<K: KanbanSource + Send + Sync> Kanban for KanbanPort<K> {
    fn boards(&self) -> KanbanFuture<'_, Vec<KanbanBoard>> {
        Box::pin(async move { self.source.boards().await.map_err(fail) })
    }

    fn content<'a>(&'a self, board: &'a str) -> KanbanFuture<'a, KanbanContent> {
        Box::pin(async move { self.source.content(board).await.map_err(fail) })
    }

    fn create_card<'a>(
        &'a self,
        list: &'a str,
        title: &'a str,
        description: Option<&'a str>,
    ) -> KanbanFuture<'a, KanbanCard> {
        Box::pin(async move {
            self.source
                .create_card(list, title, description)
                .await
                .map_err(fail)
        })
    }

    fn update_card<'a>(
        &'a self,
        card: &'a str,
        changes: &'a KanbanCardChanges,
    ) -> KanbanFuture<'a, ()> {
        Box::pin(async move { self.source.update_card(card, changes).await.map_err(fail) })
    }

    fn default_list(&self) -> Option<String> {
        (self.default_list)()
    }
}

#[derive(Clone)]
pub struct OrbitServer {
    store: Store,
    kanban: Option<Arc<dyn Kanban>>,
    tool_router: ToolRouter<Self>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SearchArgs {
    /// Words from the title; accents and case are ignored. Empty: most recent blocks.
    #[serde(default)]
    pub query: String,
    /// Only this kind: doc, file, person, issue, pull_request.
    pub kind: Option<String>,
    /// Maximum results (default 20, at most 100).
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct IdArgs {
    /// Block id, as returned by search_blocks.
    pub id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CreateDocArgs {
    pub title: String,
    /// Markdown body; may mention blocks with [Title](orbit://block/<id>).
    #[serde(default)]
    pub markdown: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct AppendArgs {
    pub id: String,
    /// Markdown added at the end of the doc.
    pub markdown: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct BoardArgs {
    /// Board id, as returned by list_boards.
    pub board: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CreateCardArgs {
    pub title: String,
    /// Markdown description; may link Orbit blocks with [Title](orbit://block/<id>).
    pub description: Option<String>,
    /// List id from list_cards. Default: the list the user chose for new cards.
    pub list: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct MoveCardArgs {
    /// Card id, as returned by list_cards or create_card.
    pub card: String,
    /// The list to move it to (its bottom), from list_cards.
    pub list: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CardArgs {
    /// Card id, as returned by list_cards or create_card.
    pub card: String,
}

#[derive(Debug, Serialize)]
struct CardOut {
    id: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    due: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    due_complete: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    labels: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    members: Vec<String>,
    url: String,
}

impl From<KanbanCard> for CardOut {
    fn from(card: KanbanCard) -> Self {
        Self {
            id: card.id,
            title: card.title,
            due: card.due,
            due_complete: card.due_complete,
            labels: card.labels.into_iter().map(|label| label.name).collect(),
            members: card.members.into_iter().map(|member| member.name).collect(),
            url: card.url,
        }
    }
}

#[derive(Debug, Serialize)]
struct ListOut {
    id: String,
    name: String,
    cards: Vec<CardOut>,
}

/// A board's lists in order, each with its cards.
fn lists_of(content: KanbanContent) -> Vec<ListOut> {
    content
        .columns
        .into_iter()
        .map(|column| ListOut {
            cards: content
                .cards
                .iter()
                .filter(|card| card.column_id == column.id)
                .cloned()
                .map(CardOut::from)
                .collect(),
            id: column.id,
            name: column.name,
        })
        .collect()
}

/// Trello ids are plain alphanumerics: anything else must not reach the service's URLs.
fn trello_id<'a>(field: &str, id: &'a str) -> Result<&'a str, String> {
    let id = id.trim();
    if !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric()) {
        Ok(id)
    } else {
        Err(format!("`{id}` is not a Trello {field} id"))
    }
}

const NO_KANBAN: &str = "Trello is not connected: connect it in Orbit's Settings › Apps › Trello";
const NO_DEFAULT_LIST: &str = "no default list for new cards: pass `list` (an id from \
list_cards), or choose one in Orbit's Settings › Apps › Trello";
const RETIRED_TASKS: &str = "Orbit tasks were replaced by Trello cards: use list_boards and \
list_cards";

#[derive(Debug, Serialize)]
struct BlockOut {
    id: Uuid,
    kind: BlockKind,
    title: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tags: Vec<String>,
    updated_at: String,
}

impl From<BlockSummary> for BlockOut {
    fn from(summary: BlockSummary) -> Self {
        Self {
            id: summary.block.id,
            kind: summary.block.kind,
            title: summary.block.title,
            tags: summary.tags.into_iter().map(|tag| tag.name).collect(),
            updated_at: rfc3339(summary.block.updated_at),
        }
    }
}

#[derive(Debug, Serialize)]
struct LinkOut {
    id: Uuid,
    kind: BlockKind,
    title: String,
    context: String,
}

#[derive(Debug, Serialize)]
struct BlockDetail {
    #[serde(flatten)]
    block: BlockOut,
    created_at: String,
    in_vault: bool,
    markdown: String,
    /// Blocks that mention this one.
    backlinks: Vec<LinkOut>,
    /// Blocks this one mentions.
    mentions: Vec<LinkOut>,
}

fn rfc3339(time: OffsetDateTime) -> String {
    time.format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| time.to_string())
}

/// Tool errors go back to the model as text it can act on; details are also logged.
fn fail(error: impl std::fmt::Display) -> String {
    tracing::warn!(%error, "MCP tool failed");
    error.to_string()
}

fn modified(path: &Path) -> Result<std::time::SystemTime, String> {
    std::fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .map_err(fail)
}

/// Writes `contents` unless the file changed since it was read at modification time `seen`:
/// overwriting would drop that edit.
fn write_if_unchanged(
    path: &Path,
    contents: &str,
    seen: std::time::SystemTime,
) -> Result<(), String> {
    if modified(path)? != seen {
        return Err("the note changed while appending to it; append again".into());
    }
    write_atomic(path, contents).map(|_| ()).map_err(fail)
}

fn parse_id(text: &str) -> Result<Uuid, String> {
    Uuid::parse_str(text.trim()).map_err(|_| format!("`{text}` is not a block id"))
}

fn parse_choice<T: std::str::FromStr>(field: &str, text: &str, allowed: &str) -> Result<T, String> {
    text.trim()
        .parse()
        .map_err(|_| format!("invalid {field} `{text}`; use one of: {allowed}"))
}

const KINDS: &str = "doc, file, person, issue, pull_request";

fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string_pretty(value).map_err(fail)
}

impl OrbitServer {
    pub fn new(store: Store) -> Self {
        Self {
            store,
            kanban: None,
            tool_router: Self::tool_router(),
        }
    }

    pub fn with_kanban(mut self, kanban: Arc<dyn Kanban>) -> Self {
        self.kanban = Some(kanban);
        self
    }

    fn kanban(&self) -> Result<&dyn Kanban, String> {
        self.kanban.as_deref().ok_or_else(|| NO_KANBAN.to_owned())
    }

    async fn summaries(&self, blocks: Vec<Block>) -> Result<Vec<BlockOut>, String> {
        Ok(workspace::summarize(&self.store, blocks)
            .await
            .map_err(fail)?
            .into_iter()
            .map(BlockOut::from)
            .collect())
    }

    async fn summary(&self, id: Uuid) -> Result<BlockSummary, String> {
        let block = workspace::existing(&self.store, id).await.map_err(fail)?;
        workspace::summarize(&self.store, vec![block])
            .await
            .map_err(fail)?
            .pop()
            .ok_or_else(|| format!("block {id} not found"))
    }

    /// Where a vault note lives on disk, if this block is one. A note of a folder over SSH has
    /// no local file: `Some(None)`, read from the cache and never written here.
    async fn vault_path(&self, id: Uuid) -> Result<Option<Option<PathBuf>>, String> {
        let Some(file) = self.store.vaults().file_of_block(id).await.map_err(fail)? else {
            return Ok(None);
        };
        let vaults = self.store.vaults().list().await.map_err(fail)?;
        let vault = vaults
            .iter()
            .find(|vault| vault.id == file.vault_id)
            .ok_or("vault of this note is missing")?;
        if vault.remote().is_some() {
            return Ok(Some(None));
        }
        // Resolved once: the read and the write then never follow a link out of the vault.
        let root = Path::new(&vault.path);
        let path = orbit_docs::resolve_inside(root, &root.join(&file.rel_path)).map_err(fail)?;
        Ok(Some(Some(path)))
    }

    async fn markdown_of(&self, id: Uuid) -> Result<String, String> {
        if let Some(Some(path)) = self.vault_path(id).await? {
            return tokio::fs::read_to_string(&path).await.map_err(fail);
        }
        Ok(self
            .store
            .docs()
            .get(id)
            .await
            .map_err(fail)?
            .map(|content| content.markdown)
            .unwrap_or_default())
    }

    /// Links an Orbit doc's Markdown makes, through `orbit://block/<id>` links.
    fn block_links(source: Uuid, markdown: &str, now: OffsetDateTime) -> Vec<Link> {
        extract_links(markdown)
            .into_iter()
            .filter_map(|link| match link.target {
                LinkTarget::Block(target) => Link::new(source, target, link.context, now).ok(),
                LinkTarget::Wiki(_) => None,
            })
            .collect()
    }

    /// A new doc is a Markdown file of Orbit's notes folder, when there is one (ADR 0026). If the
    /// file cannot be written, the doc stays in the database and the app writes it later.
    async fn write_note_file(&self, doc: &orbit_core::Block, markdown: &str) -> Result<(), String> {
        let Some(notes) = self.store.vaults().notes_folder().await.map_err(fail)? else {
            return Ok(());
        };
        let folder = PathBuf::from(&notes.path);
        let (title, id, body) = (doc.title.clone(), doc.id, markdown.to_owned());
        let written =
            tokio::task::spawn_blocking(move || write_new_note(&folder, &title, id, "", &body))
                .await
                .map_err(fail)?;
        match written {
            Ok(written) => {
                let file = orbit_core::VaultFile {
                    block_id: doc.id,
                    vault_id: notes.id,
                    rel_path: written.rel_path,
                    modified_ms: written.modified_ms,
                };
                self.store.vaults().upsert_file(&file).await.map_err(fail)
            }
            Err(error) => {
                tracing::warn!(%error, "new doc kept in the database");
                Ok(())
            }
        }
    }

    /// Stores Markdown as the body of an Orbit doc. Without a Loro snapshot, the app rebuilds
    /// the editor state from this Markdown the next time the doc is opened.
    async fn save_markdown(&self, id: Uuid, markdown: String) -> Result<(), String> {
        let now = OffsetDateTime::now_utc();
        let links = Self::block_links(id, &markdown, now);
        let content = DocContent {
            block_id: id,
            snapshot: None,
            markdown,
            updated_at: now,
        };
        self.store
            .docs()
            .save(&content, &links)
            .await
            .map_err(fail)?;
        workspace::touch(&self.store, id).await.map_err(fail)
    }
}

/// Mail stays on this machine: Claude never reads it through MCP.
fn is_private(kind: BlockKind) -> bool {
    // Agent chats quote mail and other private text; code sessions hold private code.
    matches!(
        kind,
        BlockKind::MailThread | BlockKind::Mail | BlockKind::AgentChat | BlockKind::CodeSession
    )
}

const PRIVATE_MAIL: &str = "mail is not shared with MCP clients";

/// Orbit's own tasks stay in the database but are no longer shown (ADR 0071).
fn is_retired(kind: BlockKind) -> bool {
    kind == BlockKind::Task
}

#[tool_router(router = tool_router)]
impl OrbitServer {
    #[tool(
        description = "Find docs and notes by title (accents and case ignored). Returns id, kind, \
        title and tags. An empty query lists the most recent blocks."
    )]
    pub async fn search_blocks(
        &self,
        Parameters(args): Parameters<SearchArgs>,
    ) -> Result<String, String> {
        let limit = args.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let kind = args
            .kind
            .as_deref()
            .map(|kind| parse_choice::<BlockKind>("kind", kind, KINDS))
            .transpose()?;
        if kind.is_some_and(is_private) {
            return Err(PRIVATE_MAIL.into());
        }
        if kind.is_some_and(is_retired) {
            return Err(RETIRED_TASKS.into());
        }
        let blocks = if args.query.trim().is_empty() {
            match kind {
                Some(kind) => self.store.blocks().list(Some(kind), limit).await,
                // Filtering after a LIMIT could leave nothing: exclude private kinds in SQL.
                None => self.store.blocks().recent_without_mail(limit).await,
            }
            .map_err(fail)?
        } else {
            // Private kinds and the kind filter in SQL, before the LIMIT, or mail crowds out docs.
            self.store
                .blocks()
                .search_title_without_mail(&args.query, kind, limit)
                .await
                .map_err(fail)?
        };
        let shared = blocks
            .into_iter()
            .filter(|block| !is_private(block.kind) && !is_retired(block.kind))
            .collect();
        json(&self.summaries(shared).await?)
    }

    #[tool(
        description = "Read one block: its Markdown body, tags, the blocks that mention it \
        (backlinks, with the sentence) and the blocks it mentions."
    )]
    pub async fn read_block(&self, Parameters(args): Parameters<IdArgs>) -> Result<String, String> {
        let id = parse_id(&args.id)?;
        let summary = self.summary(id).await?;
        if is_private(summary.block.kind) {
            return Err(PRIVATE_MAIL.into());
        }
        if is_retired(summary.block.kind) {
            return Err(RETIRED_TASKS.into());
        }
        let markdown = self.markdown_of(id).await?;
        let backlinks = self.store.links().backlinks(id).await.map_err(fail)?;
        let outgoing = self.store.links().outgoing(id).await.map_err(fail)?;
        let related_ids: Vec<Uuid> = backlinks
            .iter()
            .map(|link| link.source)
            .chain(outgoing.iter().map(|link| link.target))
            .collect();
        let related = self
            .store
            .blocks()
            .get_many(&related_ids)
            .await
            .map_err(fail)?;
        let describe = |id: Uuid, context: String| {
            related
                .iter()
                .find(|block| block.id == id && !is_private(block.kind) && !is_retired(block.kind))
                .map(|block| LinkOut {
                    id,
                    kind: block.kind,
                    title: block.title.clone(),
                    context,
                })
        };
        let detail = BlockDetail {
            created_at: rfc3339(summary.block.created_at),
            in_vault: summary.in_vault,
            markdown,
            backlinks: backlinks
                .into_iter()
                .filter_map(|link| describe(link.source, link.context))
                .collect(),
            mentions: outgoing
                .into_iter()
                .filter_map(|link| describe(link.target, link.context))
                .collect(),
            block: BlockOut::from(summary),
        };
        json(&detail)
    }

    #[tool(description = "Create a doc with a Markdown body. Returns it with its id.")]
    pub async fn create_doc(
        &self,
        Parameters(args): Parameters<CreateDocArgs>,
    ) -> Result<String, String> {
        if args.title.trim().is_empty() {
            return Err("title cannot be empty".into());
        }
        let doc = workspace::create_block(&self.store, BlockKind::Doc, &args.title)
            .await
            .map_err(fail)?;
        self.write_note_file(&doc, &args.markdown).await?;
        if !args.markdown.trim().is_empty() {
            self.save_markdown(doc.id, args.markdown).await?;
        }
        json(&BlockOut::from(self.summary(doc.id).await?))
    }

    #[tool(
        description = "Append Markdown at the end of a doc. For a note from a Markdown vault, \
        the text is appended to the file itself."
    )]
    pub async fn append_to_doc(
        &self,
        Parameters(args): Parameters<AppendArgs>,
    ) -> Result<String, String> {
        let id = parse_id(&args.id)?;
        let block = workspace::existing(&self.store, id).await.map_err(fail)?;
        if block.kind != BlockKind::Doc {
            return Err(format!("{id} is a {}; only docs have a body", block.kind));
        }
        let addition = args.markdown.trim();
        if addition.is_empty() {
            return Err("nothing to append".into());
        }
        let vault_file = self.vault_path(id).await?;
        if let Some(None) = vault_file {
            return Err("this note is on a server over SSH: append to it in the app".into());
        }
        if let Some(Some(path)) = vault_file {
            // A plain text append: the rest of the note stays byte for byte as it was. The
            // app's vault watcher then refreshes the cache and resolves any [[wikilinks]].
            let seen = modified(&path)?;
            let current = tokio::fs::read_to_string(&path).await.map_err(fail)?;
            let updated = format!("{}\n\n{addition}\n", current.trim_end());
            tokio::task::spawn_blocking(move || write_if_unchanged(&path, &updated, seen))
                .await
                .map_err(fail)??;
            workspace::touch(&self.store, id).await.map_err(fail)?;
        } else {
            // Merged from another device, not rendered yet: its Markdown predates the merge, and
            // saving it plus the addition would make the app drop the other device's edits.
            let stale = self
                .store
                .docs()
                .render_state(id)
                .await
                .map_err(fail)?
                .is_some_and(|state| state.stale);
            if stale {
                return Err(format!(
                    "{id} changed on another device and is not up to date here yet; open it in \
                     Orbit, then append again"
                ));
            }
            let current = self.markdown_of(id).await?;
            let updated = if current.trim().is_empty() {
                addition.to_owned()
            } else {
                format!("{}\n\n{addition}", current.trim_end())
            };
            self.save_markdown(id, updated).await?;
        }
        json(&BlockOut::from(self.summary(id).await?))
    }

    #[tool(
        description = "List the user's Trello boards over every connected account: id, \
        name, workspace, link and the account (Trello username) that holds it."
    )]
    pub async fn list_boards(&self) -> Result<String, String> {
        json(&self.kanban()?.boards().await?)
    }

    #[tool(
        description = "List a Trello board's lists in order, each with its cards (id, title, \
        due date, labels, members, link)."
    )]
    pub async fn list_cards(
        &self,
        Parameters(args): Parameters<BoardArgs>,
    ) -> Result<String, String> {
        let board = trello_id("board", &args.board)?;
        json(&lists_of(self.kanban()?.content(board).await?))
    }

    #[tool(
        description = "Create a Trello card at the bottom of a list: the user's default list for \
        new cards unless you pass `list`. The description is Markdown. Returns the card."
    )]
    pub async fn create_card(
        &self,
        Parameters(args): Parameters<CreateCardArgs>,
    ) -> Result<String, String> {
        let title = args.title.trim();
        if title.is_empty() {
            return Err("title cannot be empty".into());
        }
        let kanban = self.kanban()?;
        let list = match args.list {
            Some(list) => list,
            None => kanban.default_list().ok_or(NO_DEFAULT_LIST)?,
        };
        let list = trello_id("list", &list)?;
        let card = kanban
            .create_card(list, title, args.description.as_deref())
            .await?;
        json(&CardOut::from(card))
    }

    #[tool(description = "Move a Trello card to the bottom of another list of its board.")]
    pub async fn move_card(
        &self,
        Parameters(args): Parameters<MoveCardArgs>,
    ) -> Result<String, String> {
        let card = trello_id("card", &args.card)?;
        let changes = KanbanCardChanges {
            column_id: Some(trello_id("list", &args.list)?.to_owned()),
            ..KanbanCardChanges::default()
        };
        self.kanban()?.update_card(card, &changes).await?;
        json(&serde_json::json!({ "moved": card }))
    }

    #[tool(description = "Archive a Trello card (it can be restored from Trello).")]
    pub async fn archive_card(
        &self,
        Parameters(args): Parameters<CardArgs>,
    ) -> Result<String, String> {
        let card = trello_id("card", &args.card)?;
        let changes = KanbanCardChanges {
            archived: Some(true),
            ..KanbanCardChanges::default()
        };
        self.kanban()?.update_card(card, &changes).await?;
        json(&serde_json::json!({ "archived": card }))
    }
}

/// A tool as described to MCP clients: name, description, JSON Schema of its input.
pub struct ToolDescription {
    pub name: String,
    pub description: String,
    pub schema: serde_json::Value,
    /// Changes the workspace (an in-app agent asks the user first).
    pub writes: bool,
}

/// Everything else counts as a write: a new tool asks the user until it is listed here.
const READING_TOOLS: [&str; 4] = ["search_blocks", "read_block", "list_boards", "list_cards"];

fn writes(tool: &str) -> bool {
    !READING_TOOLS.contains(&tool)
}

impl OrbitServer {
    /// The tools this server offers, for an in-app agent that calls them directly.
    pub fn tools() -> Vec<ToolDescription> {
        Self::tool_router()
            .list_all()
            .into_iter()
            .map(|tool| ToolDescription {
                writes: writes(&tool.name),
                name: tool.name.into_owned(),
                description: tool
                    .description
                    .map(|text| text.into_owned())
                    .unwrap_or_default(),
                schema: serde_json::Value::Object((*tool.input_schema).clone()),
            })
            .collect()
    }

    /// Runs a tool by name, its input checked against the tool's argument type.
    pub async fn call(&self, name: &str, input: serde_json::Value) -> Result<String, String> {
        fn args<T: serde::de::DeserializeOwned>(
            input: serde_json::Value,
        ) -> Result<Parameters<T>, String> {
            serde_json::from_value(input)
                .map(Parameters)
                .map_err(|error| format!("invalid input: {error}"))
        }
        match name {
            "search_blocks" => self.search_blocks(args(input)?).await,
            "read_block" => self.read_block(args(input)?).await,
            "list_boards" => self.list_boards().await,
            "list_cards" => self.list_cards(args(input)?).await,
            "create_card" => self.create_card(args(input)?).await,
            "move_card" => self.move_card(args(input)?).await,
            "archive_card" => self.archive_card(args(input)?).await,
            "create_doc" => self.create_doc(args(input)?).await,
            "append_to_doc" => self.append_to_doc(args(input)?).await,
            other => Err(format!("unknown tool {other}")),
        }
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for OrbitServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("orbit", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_note_changed_since_it_was_read_is_not_overwritten() {
        let path = std::env::temp_dir().join(format!("orbit-mcp-{}.md", super::Uuid::now_v7()));
        std::fs::write(&path, "Plan").unwrap();
        let seen = super::modified(&path).unwrap();
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(seen + std::time::Duration::from_secs(5))
            .unwrap();
        drop(file);
        assert!(super::write_if_unchanged(&path, "Plan\n\nMardi\n", seen).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Plan");
        let seen = super::modified(&path).unwrap();
        super::write_if_unchanged(&path, "Plan\n\nMardi\n", seen).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Plan\n\nMardi\n");
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn only_listed_tools_count_as_reads() {
        assert!(!super::writes("search_blocks"));
        assert!(!super::writes("list_cards"));
        assert!(super::writes("create_card"));
        assert!(super::writes("delete_block"), "an unknown tool asks first");
    }
}
