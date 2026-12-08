//! Pull / merge request review: the changed files, the inline threads, and the review sent
//! back. Both forges anchor comments differently; the mapping lives here, away from I/O.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use time::OffsetDateTime;

/// GitHub serves at most 3000 files per pull request: 30 pages of 100.
pub(crate) const MAX_PAGES: u32 = 30;
pub(crate) const PER_PAGE: u32 = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    Added,
    Removed,
    Context,
}

/// One line of a file's diff. `old` and `new` are the running line counters at that line, as
/// GitLab counts them: an added line still has an `old` (the next old line), which its line
/// codes need. Only the sides the line exists on are real line numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffLine {
    pub change: Change,
    pub old: u32,
    pub new: u32,
}

impl DiffLine {
    pub fn old_line(self) -> Option<u32> {
        (self.change != Change::Added).then_some(self.old)
    }

    pub fn new_line(self) -> Option<u32> {
        (self.change != Change::Removed).then_some(self.new)
    }
}

/// Which side of the diff a thread sits on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Side {
    Old,
    New,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChangedFile {
    pub path: String,
    pub old_path: Option<String>,
    /// "added", "removed", "modified" or "renamed".
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
    /// The hunks (`@@ … @@` and their lines); `None` for a binary or too large file.
    pub patch: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadComment {
    pub author: String,
    pub body: String,
    pub created_at: OffsetDateTime,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReviewThread {
    /// GitHub: the thread's node id; GitLab: the discussion id.
    pub id: String,
    /// What a reply answers: GitHub, the first comment's id; GitLab, the discussion id.
    pub reply_to: String,
    pub path: String,
    pub side: Side,
    /// `None` once the code it was about changed (outdated).
    pub line: Option<u32>,
    pub start_line: Option<u32>,
    pub resolved: bool,
    pub can_resolve: bool,
    pub comments: Vec<ThreadComment>,
}

/// The commits the shown diff goes between. Sent back with the review, so comments land on
/// the lines the user read even if commits were pushed meanwhile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffRefs {
    pub base: String,
    pub start: String,
    pub head: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PullReview {
    pub refs: DiffRefs,
    pub files: Vec<ChangedFile>,
    pub threads: Vec<ReviewThread>,
}

/// A comment written during the review, on one line (`start` empty) or a range of lines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DraftComment {
    pub path: String,
    pub old_path: Option<String>,
    pub start: Option<DiffLine>,
    pub end: DiffLine,
    pub body: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Approve,
    RequestChanges,
    Comment,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Review {
    pub verdict: Verdict,
    pub body: String,
    pub comments: Vec<DraftComment>,
    pub refs: DiffRefs,
}

/// How far a submission went: GitLab posts comments one by one, and a failure midway must
/// not make the user post the first ones twice.
#[derive(Debug)]
pub struct Submitted {
    /// The first `sent` draft comments are on the forge.
    pub sent: usize,
    /// The summary is on the forge: sending again must not repeat it.
    pub summary_sent: bool,
    pub error: Option<crate::ForgeError>,
}

/// GitHub anchors a comment on a line number and the side it is read on.
fn github_side(line: DiffLine) -> (u32, &'static str) {
    match line.change {
        Change::Removed => (line.old, "LEFT"),
        Change::Added | Change::Context => (line.new, "RIGHT"),
    }
}

/// One entry of `comments` in GitHub's "create a review".
pub(crate) fn github_comment(draft: &DraftComment) -> Value {
    let (line, side) = github_side(draft.end);
    let mut comment = json!({ "path": draft.path, "body": draft.body, "line": line, "side": side });
    if let Some(start) = draft.start.filter(|start| *start != draft.end) {
        let (start_line, start_side) = github_side(start);
        comment["start_line"] = json!(start_line);
        comment["start_side"] = json!(start_side);
    }
    comment
}

pub(crate) fn github_event(verdict: Verdict) -> &'static str {
    match verdict {
        Verdict::Approve => "APPROVE",
        Verdict::RequestChanges => "REQUEST_CHANGES",
        Verdict::Comment => "COMMENT",
    }
}

/// GitLab's line code: the SHA-1 of the file path, then the old and new line counters.
fn gitlab_line_code(path: &str, line: DiffLine) -> String {
    format!(
        "{}_{}_{}",
        sha1_smol::Sha1::from(path).digest(),
        line.old,
        line.new
    )
}

/// GitLab wants `type` only on changed lines: `new` for added, `old` for removed.
fn gitlab_range_end(path: &str, line: DiffLine) -> Value {
    let mut end = json!({
        "line_code": gitlab_line_code(path, line),
        "old_line": line.old_line(),
        "new_line": line.new_line(),
    });
    match line.change {
        Change::Added => end["type"] = json!("new"),
        Change::Removed => end["type"] = json!("old"),
        Change::Context => {}
    }
    end
}

/// The `position` of a new GitLab diff thread: an added line has only its new number, a
/// removed one only its old number, an unchanged one both.
pub(crate) fn gitlab_position(draft: &DraftComment, refs: &DiffRefs) -> Value {
    let mut position = json!({
        "position_type": "text",
        "base_sha": refs.base,
        "start_sha": refs.start,
        "head_sha": refs.head,
        "old_path": draft.old_path.as_deref().unwrap_or(&draft.path),
        "new_path": draft.path,
    });
    if let Some(old) = draft.end.old_line() {
        position["old_line"] = json!(old);
    }
    if let Some(new) = draft.end.new_line() {
        position["new_line"] = json!(new);
    }
    if let Some(start) = draft.start.filter(|start| *start != draft.end) {
        position["line_range"] = json!({
            "start": gitlab_range_end(&draft.path, start),
            "end": gitlab_range_end(&draft.path, draft.end),
        });
    }
    position
}

/// Changed lines counted from a patch (GitLab does not count them).
pub(crate) fn count_changes(patch: &str) -> (u32, u32) {
    patch.lines().fold((0, 0), |(added, removed), line| {
        if line.starts_with('+') {
            (added + 1, removed)
        } else if line.starts_with('-') {
            (added, removed + 1)
        } else {
            (added, removed)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ADDED: DiffLine = DiffLine {
        change: Change::Added,
        old: 12,
        new: 14,
    };
    const REMOVED: DiffLine = DiffLine {
        change: Change::Removed,
        old: 11,
        new: 13,
    };
    const CONTEXT: DiffLine = DiffLine {
        change: Change::Context,
        old: 10,
        new: 12,
    };

    fn draft(start: Option<DiffLine>, end: DiffLine) -> DraftComment {
        DraftComment {
            path: "src/sync.rs".into(),
            old_path: None,
            start,
            end,
            body: "Why?".into(),
        }
    }

    fn refs() -> DiffRefs {
        DiffRefs {
            base: "b".into(),
            start: "s".into(),
            head: "h".into(),
        }
    }

    #[test]
    fn github_anchors_on_a_line_and_its_side() {
        assert_eq!(
            github_comment(&draft(None, ADDED)),
            json!({ "path": "src/sync.rs", "body": "Why?", "line": 14, "side": "RIGHT" })
        );
        assert_eq!(github_comment(&draft(None, REMOVED))["side"], "LEFT");
        assert_eq!(github_comment(&draft(None, REMOVED))["line"], 11);
        assert_eq!(github_comment(&draft(None, CONTEXT))["line"], 12);
        let range = github_comment(&draft(Some(REMOVED), ADDED));
        assert_eq!(
            (
                &range["start_line"],
                &range["start_side"],
                &range["line"],
                &range["side"]
            ),
            (&json!(11), &json!("LEFT"), &json!(14), &json!("RIGHT"))
        );
        assert!(github_comment(&draft(Some(ADDED), ADDED))
            .get("start_line")
            .is_none());
    }

    #[test]
    fn gitlab_positions_carry_the_sides_the_line_exists_on() {
        let added = gitlab_position(&draft(None, ADDED), &refs());
        assert_eq!(added["new_line"], 14);
        assert!(added.get("old_line").is_none());
        assert_eq!(
            (&added["base_sha"], &added["start_sha"], &added["head_sha"]),
            (&json!("b"), &json!("s"), &json!("h"))
        );
        let removed = gitlab_position(&draft(None, REMOVED), &refs());
        assert_eq!(removed["old_line"], 11);
        assert!(removed.get("new_line").is_none());
        let context = gitlab_position(&draft(None, CONTEXT), &refs());
        assert_eq!(
            (&context["old_line"], &context["new_line"]),
            (&json!(10), &json!(12))
        );
        assert!(context.get("line_range").is_none());
    }

    #[test]
    fn gitlab_ranges_name_their_ends_by_line_code() {
        let renamed = DraftComment {
            old_path: Some("src/old.rs".into()),
            ..draft(Some(CONTEXT), ADDED)
        };
        let position = gitlab_position(&renamed, &refs());
        assert_eq!(position["old_path"], "src/old.rs");
        assert_eq!(position["new_path"], "src/sync.rs");
        let path_sha = sha1_smol::Sha1::from("src/sync.rs").digest().to_string();
        assert_eq!(path_sha.len(), 40);
        assert_eq!(
            position["line_range"],
            json!({
                "start": { "line_code": format!("{path_sha}_10_12"), "old_line": 10, "new_line": 12 },
                "end": { "line_code": format!("{path_sha}_12_14"), "type": "new", "old_line": null, "new_line": 14 },
            })
        );
    }

    #[test]
    fn changes_are_counted_from_the_patch() {
        assert_eq!(count_changes("@@ -1,2 +1,2 @@\n-a\n+b\n+c\n d"), (2, 1));
    }
}
