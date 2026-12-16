//! Pure domain model of Orbit: no I/O, no runtime. Adapters implement [`ports`].

mod block;
mod doc;
mod error;
mod kanban;
mod link;
mod mail_query;
pub mod ports;
mod property;
mod summary;
mod tag;
mod task;

pub use block::{Block, BlockKind};
pub use doc::{DocContent, FileKind, TrashedFile, Vault, VaultFile};
pub use error::CoreError;
pub use kanban::{
    pos_at, KanbanAttachment, KanbanBoard, KanbanCard, KanbanCardChanges, KanbanCardDetail,
    KanbanCheckItem, KanbanChecklist, KanbanColumn, KanbanComment, KanbanContent, KanbanLabel,
    KanbanMember,
};
pub use link::Link;
pub use mail_query::{MailQuery, QueryText};
pub use property::{Property, PropertyValue};
pub use summary::BlockSummary;
pub use tag::Tag;
pub use task::{
    join_assignees, normalize_assignees, parse_due_date, split_assignees, Priority, TaskStatus,
    ASSIGNEES_KEY, DUE_KEY, FAVORITE_KEY, PRIORITY_KEY, REMIND_KEY, STATUS_KEY,
};

pub use time::OffsetDateTime;
pub use uuid::Uuid;
