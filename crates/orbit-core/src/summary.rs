use serde::Serialize;

use crate::{Block, Priority, Tag, TaskStatus};

/// A block with what lists, pills and the kanban show next to its title.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BlockSummary {
    pub block: Block,
    pub status: Option<TaskStatus>,
    pub priority: Option<Priority>,
    /// `YYYY-MM-DD`.
    pub due: Option<String>,
    /// When to remind the user of the task (RFC 3339, UTC).
    pub remind_at: Option<String>,
    pub tags: Vec<Tag>,
    /// Names of the people a task is assigned to.
    pub assignees: Vec<String>,
    pub favorite: bool,
    /// True for docs mirroring a file of a user's vault (not the notes folder); mentions of them
    /// are written as `[[title]]`.
    pub in_vault: bool,
}
