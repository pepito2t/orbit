//! Unified diffs, and patches made of some of their lines (staging by line).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineKind {
    Context,
    Added,
    Removed,
    /// `\ No newline at end of file`, about the line before.
    NoNewline,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub kind: LineKind,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hunk {
    pub old_start: u32,
    pub old_count: u32,
    pub new_start: u32,
    pub new_count: u32,
    /// What follows `@@` (often the enclosing function).
    pub section: String,
    pub lines: Vec<Line>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    pub binary: bool,
    /// The lines before the first hunk (`diff --git`, `---`, `+++`…), reused in patches.
    pub header: Vec<String>,
    pub hunks: Vec<Hunk>,
}

impl FileDiff {
    pub fn empty(path: &str) -> FileDiff {
        FileDiff {
            path: path.to_owned(),
            old_path: None,
            binary: false,
            header: Vec::new(),
            hunks: Vec::new(),
        }
    }
}

/// `@@ -12,3 +12,4 @@ fn main` → (12, 3, 12, 4, "fn main"). A missing count means 1.
fn parse_range(header: &str) -> Option<(u32, u32, u32, u32, String)> {
    let rest = header.strip_prefix("@@ -")?;
    let (ranges, section) = rest.split_once(" @@")?;
    let (old, new) = ranges.split_once(" +")?;
    let pair = |range: &str| -> Option<(u32, u32)> {
        match range.split_once(',') {
            Some((start, count)) => Some((start.parse().ok()?, count.parse().ok()?)),
            None => Some((range.parse().ok()?, 1)),
        }
    };
    let (old_start, old_count) = pair(old)?;
    let (new_start, new_count) = pair(new)?;
    Some((
        old_start,
        old_count,
        new_start,
        new_count,
        section.trim().to_owned(),
    ))
}

fn path_after(line: &str, prefix: &str) -> Option<String> {
    let path = line.strip_prefix(prefix)?;
    (path != "/dev/null").then(|| {
        path.strip_prefix("a/")
            .or_else(|| path.strip_prefix("b/"))
            .unwrap_or(path)
            .to_owned()
    })
}

/// Parses `git diff` / `git show` output, one entry per file.
pub fn parse_diff(output: &str) -> Vec<FileDiff> {
    let mut files: Vec<FileDiff> = Vec::new();
    // Split on '\n' only: a CRLF file's '\r' belongs to its lines, or patches stop applying.
    for line in output.strip_suffix('\n').unwrap_or(output).split('\n') {
        if line.starts_with("diff --git ") {
            files.push(FileDiff {
                header: vec![line.to_owned()],
                ..FileDiff::empty("")
            });
            continue;
        }
        let Some(file) = files.last_mut() else {
            continue;
        };
        if let Some(range) = parse_range(line) {
            let (old_start, old_count, new_start, new_count, section) = range;
            file.hunks.push(Hunk {
                old_start,
                old_count,
                new_start,
                new_count,
                section,
                lines: Vec::new(),
            });
            continue;
        }
        match file.hunks.last_mut() {
            None => {
                if let Some(path) = path_after(line, "+++ ") {
                    file.path = path;
                } else if let Some(path) = path_after(line, "--- ") {
                    file.old_path = Some(path);
                } else if line.starts_with("Binary files ") {
                    file.binary = true;
                } else if let Some(path) = line.strip_prefix("rename to ") {
                    file.path = path.to_owned();
                }
                file.header.push(line.to_owned());
            }
            Some(hunk) => {
                let (kind, text) = match line.chars().next() {
                    Some('+') => (LineKind::Added, &line[1..]),
                    Some('-') => (LineKind::Removed, &line[1..]),
                    Some('\\') => (LineKind::NoNewline, line),
                    Some(' ') => (LineKind::Context, &line[1..]),
                    _ => (LineKind::Context, line),
                };
                hunk.lines.push(Line {
                    kind,
                    text: text.to_owned(),
                });
            }
        }
    }
    for file in &mut files {
        if file.path.is_empty() {
            // A deleted file has no "+++ b/…": its old path is the one to show.
            file.path = file.old_path.clone().unwrap_or_default();
        }
        if file.old_path.as_deref() == Some(file.path.as_str()) {
            file.old_path = None;
        }
    }
    files
}

/// A patch with only `selected` changed lines of hunk `hunk` (indices into its lines).
///
/// Staging (`reverse` false, a work-tree diff applied to the index): an unselected added line
/// is left out, an unselected removed line stays as context. Unstaging (`reverse` true, a
/// staged diff applied backwards): the opposite, since the index already holds the new side.
/// `None` when no changed line is selected.
pub fn partial_patch(
    file: &FileDiff,
    hunk: usize,
    selected: &[usize],
    reverse: bool,
) -> Option<String> {
    let hunk = file.hunks.get(hunk)?;
    let mut body = Vec::new();
    let (mut old_count, mut new_count, mut changes) = (0u32, 0u32, 0u32);
    let mut kept_previous = false;
    for (index, line) in hunk.lines.iter().enumerate() {
        let chosen = selected.contains(&index);
        let as_context = |body: &mut Vec<String>, old: &mut u32, new: &mut u32| {
            body.push(format!(" {}", line.text));
            *old += 1;
            *new += 1;
        };
        kept_previous = match (line.kind, chosen, reverse) {
            (LineKind::Context, _, _) => {
                as_context(&mut body, &mut old_count, &mut new_count);
                true
            }
            (LineKind::Added, true, _) => {
                body.push(format!("+{}", line.text));
                new_count += 1;
                changes += 1;
                true
            }
            (LineKind::Removed, true, _) => {
                body.push(format!("-{}", line.text));
                old_count += 1;
                changes += 1;
                true
            }
            (LineKind::Added, false, false) | (LineKind::Removed, false, true) => false,
            (LineKind::Removed, false, false) | (LineKind::Added, false, true) => {
                as_context(&mut body, &mut old_count, &mut new_count);
                true
            }
            (LineKind::NoNewline, _, _) => {
                if kept_previous {
                    body.push(line.text.clone());
                }
                kept_previous
            }
        };
    }
    if changes == 0 {
        return None;
    }
    // With context kept, the file exists on both sides: part of a new or deleted file is a
    // plain modification, never a creation or a deletion.
    let keeps_context = body.iter().any(|line| line.starts_with(' '));
    let mut patch: Vec<String> = file
        .header
        .iter()
        .filter(|line| !line.starts_with("index "))
        .filter(|line| {
            !(keeps_context
                && (line.starts_with("new file mode ") || line.starts_with("deleted file mode ")))
        })
        .map(|line| match line.as_str() {
            "--- /dev/null" if keeps_context => format!("--- a/{}", file.path),
            "+++ /dev/null" if keeps_context => format!("+++ b/{}", file.path),
            _ => line.clone(),
        })
        .collect();
    // A new file starts at line 0 on the old side, but a side with lines starts at 1.
    let old_start = if hunk.old_start == 0 && old_count > 0 {
        1
    } else {
        hunk.old_start
    };
    let new_start = old_start.max(1);
    patch.push(format!(
        "@@ -{old_start},{old_count} +{new_start},{new_count} @@"
    ));
    patch.extend(body);
    Some(patch.join("\n") + "\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIFF: &str = "diff --git a/plan.md b/plan.md
index 1111111..2222222 100644
--- a/plan.md
+++ b/plan.md
@@ -1,3 +1,4 @@ # Plan
 un
-deux
+DEUX
+trois
 quatre
";

    #[test]
    fn strips_the_a_and_b_prefixes_only_once() {
        let diff = DIFF
            .replace("a/plan.md", "a/a/plan.md")
            .replace("b/plan.md", "b/b/plan.md");
        let file = &parse_diff(&diff)[0];
        assert_eq!(file.path, "b/plan.md");
        assert_eq!(file.old_path.as_deref(), Some("a/plan.md"));
    }

    #[test]
    fn reads_files_hunks_and_lines() {
        let files = parse_diff(DIFF);
        assert_eq!(files.len(), 1);
        let hunk = &files[0].hunks[0];
        assert_eq!((hunk.old_start, hunk.old_count, hunk.new_count), (1, 3, 4));
        assert_eq!(hunk.section, "# Plan");
        let kinds: Vec<LineKind> = hunk.lines.iter().map(|line| line.kind).collect();
        assert_eq!(
            kinds,
            [
                LineKind::Context,
                LineKind::Removed,
                LineKind::Added,
                LineKind::Added,
                LineKind::Context
            ]
        );
    }

    #[test]
    fn a_patch_of_one_added_line_keeps_the_removed_one_as_context() {
        let file = &parse_diff(DIFF)[0];
        let patch = partial_patch(file, 0, &[3], false).unwrap();
        assert!(patch.contains("@@ -1,3 +1,4 @@"), "{patch}");
        assert!(
            patch.contains(" deux\n") && patch.contains("+trois\n") && !patch.contains("+DEUX"),
            "{patch}"
        );
        assert!(!patch.contains("index "), "no blob ids to check against");
        assert_eq!(
            partial_patch(file, 0, &[0], false),
            None,
            "context alone is nothing to stage"
        );
    }
}
