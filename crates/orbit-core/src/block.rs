use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::CoreError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum BlockKind {
    Doc,
    Task,
    MailThread,
    Mail,
    /// Kept so rows of removed modules still read (ADRs 0092 and 0093); never sent to the UI.
    #[cfg_attr(feature = "specta", specta(skip))]
    AgentChat,
    File,
    Person,
    /// As `AgentChat`: an issue of the removed Forges.
    #[cfg_attr(feature = "specta", specta(skip))]
    Issue,
    /// As `AgentChat`: a pull or merge request of the removed Forges.
    #[cfg_attr(feature = "specta", specta(skip))]
    PullRequest,
    /// As `AgentChat`: a coding session of the removed agent.
    #[cfg_attr(feature = "specta", specta(skip))]
    CodeSession,
}

impl BlockKind {
    pub const ALL: [BlockKind; 10] = [
        BlockKind::Doc,
        BlockKind::Task,
        BlockKind::MailThread,
        BlockKind::Mail,
        BlockKind::AgentChat,
        BlockKind::File,
        BlockKind::Person,
        BlockKind::Issue,
        BlockKind::PullRequest,
        BlockKind::CodeSession,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            BlockKind::Doc => "doc",
            BlockKind::Task => "task",
            BlockKind::MailThread => "mail_thread",
            BlockKind::Mail => "mail",
            BlockKind::AgentChat => "agent_chat",
            BlockKind::File => "file",
            BlockKind::Person => "person",
            BlockKind::Issue => "issue",
            BlockKind::PullRequest => "pull_request",
            BlockKind::CodeSession => "code_session",
        }
    }

    /// Kinds whose module is gone: their blocks stay stored and show nowhere (ADRs 0092 and 0093).
    pub fn is_removed(self) -> bool {
        matches!(
            self,
            BlockKind::AgentChat
                | BlockKind::CodeSession
                | BlockKind::Issue
                | BlockKind::PullRequest
        )
    }
}

impl fmt::Display for BlockKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for BlockKind {
    type Err = CoreError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        BlockKind::ALL
            .into_iter()
            .find(|kind| kind.as_str() == s)
            .ok_or_else(|| CoreError::UnknownBlockKind(s.to_owned()))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Block {
    pub id: Uuid,
    pub kind: BlockKind,
    pub title: String,
    #[serde(with = "time::serde::rfc3339")]
    #[cfg_attr(feature = "specta", specta(type = String))]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    #[cfg_attr(feature = "specta", specta(type = String))]
    pub updated_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    #[cfg_attr(feature = "specta", specta(type = Option<String>))]
    pub archived_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    #[cfg_attr(feature = "specta", specta(type = Option<String>))]
    pub done_at: Option<OffsetDateTime>,
}

impl Block {
    /// UUID v7 ids sort by creation time, so lists ordered by id are chronological.
    pub fn new(kind: BlockKind, title: impl Into<String>, now: OffsetDateTime) -> Self {
        Self {
            id: Uuid::now_v7(),
            kind,
            title: title.into(),
            created_at: now,
            updated_at: now,
            archived_at: None,
            done_at: None,
        }
    }

    pub fn rename(&mut self, title: impl Into<String>, now: OffsetDateTime) {
        self.title = title.into();
        self.updated_at = now;
    }

    pub fn archive(&mut self, now: OffsetDateTime) {
        self.archived_at.get_or_insert(now);
        self.updated_at = now;
    }

    pub fn unarchive(&mut self, now: OffsetDateTime) {
        self.archived_at = None;
        self.updated_at = now;
    }

    pub fn mark_done(&mut self, now: OffsetDateTime) {
        self.done_at.get_or_insert(now);
        self.updated_at = now;
    }

    pub fn reopen(&mut self, now: OffsetDateTime) {
        self.done_at = None;
        self.updated_at = now;
    }

    pub fn is_archived(&self) -> bool {
        self.archived_at.is_some()
    }

    pub fn is_done(&self) -> bool {
        self.done_at.is_some()
    }
}

#[cfg(test)]
mod tests {
    use time::Duration;

    use super::*;

    #[test]
    fn kind_round_trips_through_its_string_form() {
        for kind in BlockKind::ALL {
            assert_eq!(kind.as_str().parse::<BlockKind>(), Ok(kind));
        }
        assert_eq!(
            "nope".parse::<BlockKind>(),
            Err(CoreError::UnknownBlockKind("nope".into()))
        );
    }

    #[test]
    fn archive_keeps_the_first_timestamp() {
        let t0 = OffsetDateTime::now_utc();
        let t1 = t0 + Duration::minutes(1);
        let mut block = Block::new(BlockKind::Mail, "hello", t0);

        block.archive(t0);
        block.archive(t1);
        assert_eq!(block.archived_at, Some(t0));
        assert_eq!(block.updated_at, t1);

        block.unarchive(t1);
        assert!(!block.is_archived());
    }

    #[test]
    fn done_and_reopen_toggle_done_at() {
        let now = OffsetDateTime::now_utc();
        let mut task = Block::new(BlockKind::Task, "ship", now);
        assert!(!task.is_done());

        task.mark_done(now);
        assert!(task.is_done());

        task.reopen(now);
        assert!(!task.is_done());
    }

    #[test]
    fn rename_bumps_updated_at() {
        let t0 = OffsetDateTime::now_utc();
        let t1 = t0 + Duration::seconds(5);
        let mut doc = Block::new(BlockKind::Doc, "draft", t0);
        doc.rename("final", t1);
        assert_eq!(doc.title, "final");
        assert_eq!(doc.created_at, t0);
        assert_eq!(doc.updated_at, t1);
    }
}
