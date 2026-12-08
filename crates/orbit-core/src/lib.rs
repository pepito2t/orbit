//! Pure domain model of Orbit: no I/O, no runtime. Adapters implement [`ports`].

mod block;
mod doc;
mod error;
mod link;
pub mod ports;
mod property;
mod summary;
mod tag;
mod task;

pub use block::{Block, BlockKind};
pub use doc::{DocContent, Vault, VaultFile};
pub use error::CoreError;
pub use link::Link;
pub use property::{Property, PropertyValue};
pub use summary::BlockSummary;
pub use tag::Tag;
pub use task::{
    parse_due_date, Priority, TaskStatus, DUE_KEY, PRIORITY_KEY, REMIND_KEY, STATUS_KEY,
};

pub use time::OffsetDateTime;
pub use uuid::Uuid;
