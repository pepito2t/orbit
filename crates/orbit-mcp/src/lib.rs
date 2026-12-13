//! MCP server exposing the Orbit workspace to Claude Code, Claude Desktop, opencode…
//!
//! It opens the same SQLite file as the app (WAL lets both write); the app notices the changes
//! through the store's change counter.

use std::path::{Path, PathBuf};

use orbit_core::ports::{BlockRepository, DocRepository, LinkRepository, VaultRepository};
use orbit_core::{
    parse_due_date, Block, BlockKind, BlockSummary, DocContent, Link, OffsetDateTime, Priority,
    TaskStatus, Uuid,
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

const INSTRUCTIONS: &str = "Orbit is the user's personal workspace: docs, tasks and notes from \
Markdown vaults (Obsidian…). Find blocks with search_blocks, read one with read_block (body, task \
fields, backlinks). To mention a block inside Markdown you write, use [Title](orbit://block/<id>): \
Orbit turns it into a live mention and a backlink. Dates are YYYY-MM-DD. Statuses: todo, \
in_progress, done, cancelled. Priorities: low, medium, high, urgent.";

#[derive(Debug, Error)]
pub enum ServeError {
    #[error("no Orbit workspace at {0}: open Orbit once, or check the --db path")]
    MissingDatabase(PathBuf),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("MCP transport failed: {0}")]
    Transport(String),
}

/// Serves MCP over stdin/stdout until the client disconnects.
pub async fn serve_stdio(db_path: &Path) -> Result<(), ServeError> {
    // Never create an empty workspace by mistake: a wrong path must fail loudly.
    if !db_path.exists() {
        return Err(ServeError::MissingDatabase(db_path.to_path_buf()));
    }
    let store = Store::open(db_path).await?;
    let running = OrbitServer::new(store)
        .serve(rmcp::transport::stdio())
        .await
        .map_err(|error| ServeError::Transport(error.to_string()))?;
    running
        .waiting()
        .await
        .map_err(|error| ServeError::Transport(error.to_string()))?;
    Ok(())
}

#[derive(Clone)]
pub struct OrbitServer {
    store: Store,
    tool_router: ToolRouter<Self>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SearchArgs {
    /// Words from the title; accents and case are ignored. Empty: most recent blocks.
    #[serde(default)]
    pub query: String,
    /// Only this kind: doc, task, file, person, issue, pull_request.
    pub kind: Option<String>,
    /// Maximum results (default 20, at most 100).
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct IdArgs {
    /// Block id, as returned by search_blocks or list_tasks.
    pub id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ListTasksArgs {
    /// Only this status: todo, in_progress, done, cancelled. Default: every open task.
    pub status: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CreateTaskArgs {
    pub title: String,
    /// Markdown description; may mention blocks with [Title](orbit://block/<id>).
    pub description: Option<String>,
    /// todo (default), in_progress, done, cancelled.
    pub status: Option<String>,
    /// low, medium, high, urgent.
    pub priority: Option<String>,
    /// Due date, YYYY-MM-DD.
    pub due: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct UpdateTaskArgs {
    pub id: String,
    pub title: Option<String>,
    /// todo, in_progress, done, cancelled.
    pub status: Option<String>,
    /// low, medium, high, urgent, or "none" to clear it.
    pub priority: Option<String>,
    /// YYYY-MM-DD, or "none" to clear it.
    pub due: Option<String>,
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
    /// Markdown added at the end of the doc or task description.
    pub markdown: String,
}

#[derive(Debug, Serialize)]
struct BlockOut {
    id: Uuid,
    kind: BlockKind,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<TaskStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    priority: Option<Priority>,
    #[serde(skip_serializing_if = "Option::is_none")]
    due: Option<String>,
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
            status: summary.status,
            priority: summary.priority,
            due: summary.due,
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

const KINDS: &str = "doc, task, file, person, issue, pull_request";
const STATUSES: &str = "todo, in_progress, done, cancelled";
const PRIORITIES: &str = "low, medium, high, urgent";

fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string_pretty(value).map_err(fail)
}

impl OrbitServer {
    pub fn new(store: Store) -> Self {
        Self {
            store,
            tool_router: Self::tool_router(),
        }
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
        Ok(Some(Some(Path::new(&vault.path).join(&file.rel_path))))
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
            tokio::task::spawn_blocking(move || write_new_note(&folder, &title, id, &body))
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

    async fn apply_task_fields(&self, id: Uuid, fields: TaskFields) -> Result<(), String> {
        if let Some(status) = fields.status {
            workspace::set_task_status(&self.store, id, status)
                .await
                .map_err(fail)?;
        }
        if let Some(priority) = fields.priority {
            workspace::set_task_priority(&self.store, id, priority)
                .await
                .map_err(fail)?;
        }
        if let Some(due) = fields.due {
            workspace::set_task_due(&self.store, id, due)
                .await
                .map_err(fail)?;
        }
        Ok(())
    }
}

/// Task fields checked before anything is written: a bad one leaves no half-made task.
/// `Some(None)` clears the field.
struct TaskFields {
    status: Option<TaskStatus>,
    priority: Option<Option<Priority>>,
    due: Option<Option<time::Date>>,
}

impl TaskFields {
    fn parse(
        status: Option<&str>,
        priority: Option<&str>,
        due: Option<&str>,
    ) -> Result<Self, String> {
        Ok(Self {
            status: status
                .map(|status| parse_choice("status", status, STATUSES))
                .transpose()?,
            priority: priority
                .map(|priority| match priority.trim() {
                    "none" | "" => Ok(None),
                    other => parse_choice("priority", other, PRIORITIES).map(Some),
                })
                .transpose()?,
            due: due
                .map(|due| match due.trim() {
                    "none" | "" => Ok(None),
                    other => parse_due_date(other).map(Some).map_err(fail),
                })
                .transpose()?,
        })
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

#[tool_router(router = tool_router)]
impl OrbitServer {
    #[tool(
        description = "Find docs, tasks and notes by title (accents and case ignored). Returns \
        id, kind, title and task fields. An empty query lists the most recent blocks."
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
        let blocks = if args.query.trim().is_empty() {
            match kind {
                Some(kind) => self.store.blocks().list(Some(kind), limit).await,
                // Filtering mail after a LIMIT could leave nothing: exclude it in SQL.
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
            .filter(|block| !is_private(block.kind))
            .collect();
        json(&self.summaries(shared).await?)
    }

    #[tool(
        description = "Read one block: its Markdown body, task fields, tags, the blocks that \
        mention it (backlinks, with the sentence) and the blocks it mentions."
    )]
    pub async fn read_block(&self, Parameters(args): Parameters<IdArgs>) -> Result<String, String> {
        let id = parse_id(&args.id)?;
        let summary = self.summary(id).await?;
        if is_private(summary.block.kind) {
            return Err(PRIVATE_MAIL.into());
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
                .find(|block| block.id == id && !is_private(block.kind))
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

    #[tool(
        description = "List tasks with status, priority, due date and tags. Without a status \
        filter, returns every open task (todo and in_progress)."
    )]
    pub async fn list_tasks(
        &self,
        Parameters(args): Parameters<ListTasksArgs>,
    ) -> Result<String, String> {
        let wanted = args
            .status
            .as_deref()
            .map(|status| parse_choice::<TaskStatus>("status", status, STATUSES))
            .transpose()?;
        let tasks = self
            .store
            .blocks()
            .list(Some(BlockKind::Task), 10_000)
            .await
            .map_err(fail)?;
        let summaries = workspace::summarize(&self.store, tasks)
            .await
            .map_err(fail)?;
        let matching: Vec<BlockOut> = summaries
            .into_iter()
            .filter(|task| {
                let status = task.status.unwrap_or(TaskStatus::Todo);
                wanted.map_or(!status.is_closed(), |wanted| status == wanted)
            })
            .map(BlockOut::from)
            .collect();
        json(&matching)
    }

    #[tool(
        description = "Create a task. Returns it with its id. The description is Markdown and \
        may mention other blocks with [Title](orbit://block/<id>)."
    )]
    pub async fn create_task(
        &self,
        Parameters(args): Parameters<CreateTaskArgs>,
    ) -> Result<String, String> {
        if args.title.trim().is_empty() {
            return Err("title cannot be empty".into());
        }
        let fields = TaskFields::parse(
            args.status.as_deref(),
            args.priority.as_deref(),
            args.due.as_deref(),
        )?;
        let task = workspace::create_block(&self.store, BlockKind::Task, &args.title)
            .await
            .map_err(fail)?;
        self.apply_task_fields(task.id, fields).await?;
        if let Some(description) = args.description.filter(|text| !text.trim().is_empty()) {
            self.save_markdown(task.id, description).await?;
        }
        json(&BlockOut::from(self.summary(task.id).await?))
    }

    #[tool(
        description = "Change a task's title, status, priority or due date. Only the fields you \
        pass change; use \"none\" to clear priority or due."
    )]
    pub async fn update_task(
        &self,
        Parameters(args): Parameters<UpdateTaskArgs>,
    ) -> Result<String, String> {
        let id = parse_id(&args.id)?;
        let task = workspace::existing(&self.store, id).await.map_err(fail)?;
        if task.kind != BlockKind::Task {
            return Err(format!("{id} is a {}, not a task", task.kind));
        }
        let fields = TaskFields::parse(
            args.status.as_deref(),
            args.priority.as_deref(),
            args.due.as_deref(),
        )?;
        if let Some(title) = args.title.as_deref() {
            workspace::rename(&self.store, id, title)
                .await
                .map_err(fail)?;
        }
        self.apply_task_fields(id, fields).await?;
        json(&BlockOut::from(self.summary(id).await?))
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
        description = "Append Markdown at the end of a doc or task description. For a note from \
        a Markdown vault, the text is appended to the file itself."
    )]
    pub async fn append_to_doc(
        &self,
        Parameters(args): Parameters<AppendArgs>,
    ) -> Result<String, String> {
        let id = parse_id(&args.id)?;
        let block = workspace::existing(&self.store, id).await.map_err(fail)?;
        if !matches!(block.kind, BlockKind::Doc | BlockKind::Task) {
            return Err(format!(
                "{id} is a {}; only docs and tasks have a body",
                block.kind
            ));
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
const READING_TOOLS: [&str; 3] = ["search_blocks", "read_block", "list_tasks"];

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
            "list_tasks" => self.list_tasks(args(input)?).await,
            "create_task" => self.create_task(args(input)?).await,
            "update_task" => self.update_task(args(input)?).await,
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
        assert!(super::writes("create_task"));
        assert!(super::writes("delete_block"), "an unknown tool asks first");
    }
}
