//! Traits the core needs from the outside world; adapters (SQLite, …) implement them.
//!
//! Rust note: `fn f(&self) -> impl Future<Output = T> + Send` is what `async fn f(&self) -> T`
//! desugars to. Writing it out lets us promise `Send`, so callers can `tokio::spawn` the
//! returned future onto any worker thread. Plain `async fn` in a public trait cannot make
//! that promise, and the compiler warns about it.

use std::future::Future;

use crate::{
    Block, BlockKind, DocContent, KanbanBoard, KanbanCard, KanbanCardChanges, KanbanCardDetail,
    KanbanCheckItem, KanbanChecklist, KanbanColumn, KanbanComment, KanbanContent, Link, Property,
    Tag, Uuid, Vault, VaultFile,
};

pub trait BlockRepository {
    /// `'static` lets the error cross task boundaries; `Send + Sync` lets it cross threads.
    type Error: std::error::Error + Send + Sync + 'static;

    fn insert(&self, block: &Block) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn get(&self, id: Uuid) -> impl Future<Output = Result<Option<Block>, Self::Error>> + Send;
    /// Blocks among `ids` that exist, in no particular order.
    fn get_many(
        &self,
        ids: &[Uuid],
    ) -> impl Future<Output = Result<Vec<Block>, Self::Error>> + Send;
    fn delete(&self, id: Uuid) -> impl Future<Output = Result<(), Self::Error>> + Send;
    /// Non-archived blocks, most recently updated first; `kind: None` means every kind.
    fn list(
        &self,
        kind: Option<BlockKind>,
        limit: u32,
    ) -> impl Future<Output = Result<Vec<Block>, Self::Error>> + Send;
    /// Case-insensitive substring match on titles, most recently updated first.
    fn search_title(
        &self,
        query: &str,
        limit: u32,
    ) -> impl Future<Output = Result<Vec<Block>, Self::Error>> + Send;
}

pub trait LinkRepository {
    type Error: std::error::Error + Send + Sync + 'static;

    /// Re-mentioning the same target replaces the stored context.
    fn upsert(&self, link: &Link) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn outgoing(&self, source: Uuid)
        -> impl Future<Output = Result<Vec<Link>, Self::Error>> + Send;
    fn backlinks(
        &self,
        target: Uuid,
    ) -> impl Future<Output = Result<Vec<Link>, Self::Error>> + Send;
}

pub trait TagRepository {
    type Error: std::error::Error + Send + Sync + 'static;

    fn insert(&self, tag: &Tag) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn list(&self) -> impl Future<Output = Result<Vec<Tag>, Self::Error>> + Send;
    fn attach(
        &self,
        block: Uuid,
        tag: Uuid,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn tags_of(&self, block: Uuid) -> impl Future<Output = Result<Vec<Tag>, Self::Error>> + Send;
    /// `(block, tag)` pairs for every block in `blocks`.
    fn tags_for_blocks(
        &self,
        blocks: &[Uuid],
    ) -> impl Future<Output = Result<Vec<(Uuid, Tag)>, Self::Error>> + Send;
    /// Replaces the block's tags with exactly `tags`.
    fn set_block_tags(
        &self,
        block: Uuid,
        tags: &[Uuid],
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
}

pub trait PropertyRepository {
    type Error: std::error::Error + Send + Sync + 'static;

    fn set(&self, property: &Property) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn get(
        &self,
        block: Uuid,
        key: &str,
    ) -> impl Future<Output = Result<Option<Property>, Self::Error>> + Send;
    fn list(&self, block: Uuid) -> impl Future<Output = Result<Vec<Property>, Self::Error>> + Send;
    fn list_for_blocks(
        &self,
        blocks: &[Uuid],
    ) -> impl Future<Output = Result<Vec<Property>, Self::Error>> + Send;
    /// Ids of the blocks that have a property `key`.
    fn blocks_with(&self, key: &str)
        -> impl Future<Output = Result<Vec<Uuid>, Self::Error>> + Send;
    fn remove(
        &self,
        block: Uuid,
        key: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
}

pub trait DocRepository {
    type Error: std::error::Error + Send + Sync + 'static;

    fn get(
        &self,
        block: Uuid,
    ) -> impl Future<Output = Result<Option<DocContent>, Self::Error>> + Send;
    /// Saves the body and replaces the block's outgoing links in one transaction.
    /// Links to blocks that no longer exist are skipped.
    fn save(
        &self,
        content: &DocContent,
        links: &[Link],
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
}

pub trait VaultRepository {
    type Error: std::error::Error + Send + Sync + 'static;

    fn insert(&self, vault: &Vault) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn list(&self) -> impl Future<Output = Result<Vec<Vault>, Self::Error>> + Send;
    /// Removes the vault and the doc blocks mirroring its files (the files stay on disk).
    fn remove(&self, id: Uuid) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn files(
        &self,
        vault: Uuid,
    ) -> impl Future<Output = Result<Vec<VaultFile>, Self::Error>> + Send;
    fn file_of_block(
        &self,
        block: Uuid,
    ) -> impl Future<Output = Result<Option<VaultFile>, Self::Error>> + Send;
    fn files_for_blocks(
        &self,
        blocks: &[Uuid],
    ) -> impl Future<Output = Result<Vec<VaultFile>, Self::Error>> + Send;
    fn upsert_file(&self, file: &VaultFile)
        -> impl Future<Output = Result<(), Self::Error>> + Send;
}

/// A board service (Trello…): its boards, their columns and cards, and the edits Orbit makes.
pub trait KanbanSource {
    type Error: std::error::Error + Send + Sync + 'static;

    fn boards(&self) -> impl Future<Output = Result<Vec<KanbanBoard>, Self::Error>> + Send;
    fn content(
        &self,
        board: &str,
    ) -> impl Future<Output = Result<KanbanContent, Self::Error>> + Send;
    fn move_card(
        &self,
        card: &str,
        column: &str,
        pos: f64,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
    /// Adds a card at the bottom of `column`; `description` is Markdown.
    fn create_card(
        &self,
        column: &str,
        title: &str,
        description: Option<&str>,
    ) -> impl Future<Output = Result<KanbanCard, Self::Error>> + Send;
    fn set_due_complete(
        &self,
        card: &str,
        complete: bool,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
    /// `workspace` is the source's id of the workspace to hold it, if any.
    fn create_board(
        &self,
        name: &str,
        workspace: Option<&str>,
    ) -> impl Future<Output = Result<KanbanBoard, Self::Error>> + Send;
    /// Adds a column after the board's last one.
    fn create_column(
        &self,
        board: &str,
        name: &str,
    ) -> impl Future<Output = Result<KanbanColumn, Self::Error>> + Send;
    fn rename_column(
        &self,
        column: &str,
        name: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn archive_column(&self, column: &str) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn card(
        &self,
        card: &str,
    ) -> impl Future<Output = Result<KanbanCardDetail, Self::Error>> + Send;
    fn update_card(
        &self,
        card: &str,
        changes: &KanbanCardChanges,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn add_checklist(
        &self,
        card: &str,
        name: &str,
    ) -> impl Future<Output = Result<KanbanChecklist, Self::Error>> + Send;
    fn delete_checklist(
        &self,
        checklist: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn add_check_item(
        &self,
        checklist: &str,
        name: &str,
    ) -> impl Future<Output = Result<KanbanCheckItem, Self::Error>> + Send;
    /// `None` leaves the name or the state as it is.
    fn update_check_item(
        &self,
        card: &str,
        item: &str,
        name: Option<&str>,
        checked: Option<bool>,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn delete_check_item(
        &self,
        checklist: &str,
        item: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn add_comment(
        &self,
        card: &str,
        text: &str,
    ) -> impl Future<Output = Result<KanbanComment, Self::Error>> + Send;
}
