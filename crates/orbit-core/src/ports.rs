//! Traits the core needs from the outside world; adapters (SQLite, …) implement them.
//!
//! Rust note: `fn f(&self) -> impl Future<Output = T> + Send` is what `async fn f(&self) -> T`
//! desugars to. Writing it out lets us promise `Send`, so callers can `tokio::spawn` the
//! returned future onto any worker thread. Plain `async fn` in a public trait cannot make
//! that promise, and the compiler warns about it.

use std::future::Future;

use crate::{Block, BlockKind, Link, Property, Tag, Uuid};

pub trait BlockRepository {
    /// `'static` lets the error cross task boundaries; `Send + Sync` lets it cross threads.
    type Error: std::error::Error + Send + Sync + 'static;

    fn insert(&self, block: &Block) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn get(&self, id: Uuid) -> impl Future<Output = Result<Option<Block>, Self::Error>> + Send;
    fn update(&self, block: &Block) -> impl Future<Output = Result<(), Self::Error>> + Send;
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
    fn count_by_kind(
        &self,
    ) -> impl Future<Output = Result<Vec<(BlockKind, u32)>, Self::Error>> + Send;
}

pub trait LinkRepository {
    type Error: std::error::Error + Send + Sync + 'static;

    /// Re-mentioning the same target replaces the stored context.
    fn upsert(&self, link: &Link) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn remove(
        &self,
        source: Uuid,
        target: Uuid,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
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
    fn detach(
        &self,
        block: Uuid,
        tag: Uuid,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
    fn tags_of(&self, block: Uuid) -> impl Future<Output = Result<Vec<Tag>, Self::Error>> + Send;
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
    fn remove(
        &self,
        block: Uuid,
        key: &str,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send;
}
