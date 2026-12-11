//! Everything beyond staging and committing: branches, tags, stashes, discarding, search,
//! comparing, blame, and the operations that can stop on conflicts (merge, rebase…).
//! Every name or id reaches git only once validated: nothing can pass for an option.

use std::collections::HashMap;
use std::path::Path;

use crate::{parse_diff, parse_log, Commit, FileDiff, GitError, Repo, LOG_FORMAT};

/// Splits `origin/feature/x` by the longest known remote name that prefixes it (remote names
/// may hold slashes) and refuses a branch git or a shell could take for anything but a name.
pub fn split_remote_branch<'a>(
    remotes: &'a [String],
    remote_branch: &'a str,
) -> Result<(&'a str, &'a str), GitError> {
    let invalid = |message: &str| GitError::Failed {
        message: message.into(),
    };
    let (remote, branch) = remotes
        .iter()
        .filter_map(|remote| {
            let branch = remote_branch
                .strip_prefix(remote.as_str())?
                .strip_prefix('/')?;
            Some((remote.as_str(), branch))
        })
        .max_by_key(|(remote, _)| remote.len())
        .ok_or_else(|| invalid("Unknown remote."))?;
    if branch.is_empty() || branch == "HEAD" {
        return Err(invalid("Not a branch."));
    }
    if branch.starts_with('-') || branch.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(invalid("Invalid branch name."));
    }
    Ok((remote, branch))
}

/// A merge, rebase, cherry-pick or revert that stopped and waits for the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Operation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

/// How an operation that may hit conflicts ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Done,
    /// Stopped: conflicted files to resolve, then continue or abort.
    Conflicts,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tag {
    pub name: String,
    /// The commit it points to (through the tag object for an annotated tag).
    pub commit: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stash {
    /// `n` in `stash@{n}`.
    pub index: u32,
    /// The stash's own commit: `n` moves when another stash is pushed or dropped.
    pub commit: String,
    pub message: String,
    /// Unix seconds.
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlameLine {
    pub commit: String,
    pub author: String,
    /// Unix seconds.
    pub at: i64,
    pub summary: String,
    pub text: String,
}

/// A branch or tag name as `git check-ref-format --branch` would accept it; anything that
/// git could read as an option (`-D`) or a revision expression (`a..b`, `x^`) is refused.
pub fn valid_ref_name(name: &str) -> bool {
    !name.is_empty()
        && name != "@"
        && !name.starts_with(['-', '/'])
        && !name.ends_with(['/', '.'])
        && !name.contains("..")
        && !name.contains("@{")
        && !name.contains("//")
        && !name.chars().any(|c| {
            c.is_control()
                || c.is_whitespace()
                || matches!(c, '~' | '^' | ':' | '?' | '*' | '[' | '\\')
        })
        && name
            .split('/')
            .all(|part| !part.starts_with('.') && !part.ends_with(".lock"))
}

/// A full or abbreviated commit id.
pub fn is_commit_id(id: &str) -> bool {
    (4..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_hexdigit())
}

fn check_name(name: &str) -> Result<(), GitError> {
    if valid_ref_name(name) {
        Ok(())
    } else {
        Err(GitError::Failed {
            message: "Invalid name.".into(),
        })
    }
}

pub(crate) fn check_id(id: &str) -> Result<(), GitError> {
    if is_commit_id(id) {
        Ok(())
    } else {
        Err(GitError::Failed {
            message: "Invalid commit id.".into(),
        })
    }
}

/// The `owner/name` (`group/sub/project` on GitLab) a remote URL points to, as forges name
/// repositories; nothing for a local path. Credentials in the URL never come out.
pub fn forge_path(url: &str) -> Option<String> {
    let path = match url.split_once("://") {
        Some((_, rest)) => rest.split_once('/')?.1,
        // scp-like `git@host:owner/name`; a local path has a slash before any colon.
        None => match url.split_once(':') {
            Some((host, rest)) if !host.contains('/') => rest,
            _ => return None,
        },
    };
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut parts = path.split('/');
    let valid = parts.clone().count() >= 2 && parts.all(|part| !part.is_empty());
    valid.then(|| path.to_owned())
}

/// The host a remote URL points to, lowercased, without credentials nor port; nothing for a
/// local path.
pub fn forge_host(url: &str) -> Option<String> {
    forge_path(url)?;
    let authority = match url.split_once("://") {
        Some((_, rest)) => rest.split('/').next()?,
        None => url.split(':').next()?,
    };
    let host = authority.rsplit('@').next()?;
    let host = host.split(':').next()?;
    (!host.is_empty()).then(|| host.to_ascii_lowercase())
}

/// `git blame --porcelain`: each commit's details come once, on its first line group.
pub fn parse_blame(output: &str) -> Vec<BlameLine> {
    let mut details: HashMap<String, (String, i64, String)> = HashMap::new();
    let mut current = String::new();
    let mut lines = Vec::new();
    for line in output.lines() {
        if let Some(text) = line.strip_prefix('\t') {
            let (author, at, summary) = details.get(&current).cloned().unwrap_or_default();
            lines.push(BlameLine {
                commit: current.clone(),
                author,
                at,
                summary,
                text: text.to_owned(),
            });
            continue;
        }
        let (key, value) = line.split_once(' ').unwrap_or((line, ""));
        if key.len() >= 40 && key.chars().all(|c| c.is_ascii_hexdigit()) {
            current = key.to_owned();
            details.entry(current.clone()).or_default();
            continue;
        }
        let Some(entry) = details.get_mut(&current) else {
            continue;
        };
        match key {
            "author" => entry.0 = value.to_owned(),
            "author-time" => entry.1 = value.parse().unwrap_or_default(),
            "summary" => entry.2 = value.to_owned(),
            _ => {}
        }
    }
    lines
}

impl Repo {
    /// The operation waiting for the user, read from the files git keeps while it waits.
    pub fn operation(&self) -> Result<Option<Operation>, GitError> {
        let candidates = [
            ("rebase-merge", Operation::Rebase),
            ("rebase-apply", Operation::Rebase),
            ("MERGE_HEAD", Operation::Merge),
            ("CHERRY_PICK_HEAD", Operation::CherryPick),
            ("REVERT_HEAD", Operation::Revert),
        ];
        let mut args = vec!["rev-parse"];
        for (file, _) in &candidates {
            args.extend(["--git-path", file]);
        }
        let output = self.git(&args)?;
        // Relative to the work tree root (where git ran); absolute in a linked worktree.
        let paths: Vec<&str> = output.lines().collect();
        Ok(self
            .existing(&paths)?
            .into_iter()
            .zip(candidates)
            .find(|(exists, _)| *exists)
            .map(|(_, (_, operation))| operation))
    }

    /// Switches to a local branch, or creates the local branch tracking a remote one.
    pub fn checkout(&self, branch: &str) -> Result<(), GitError> {
        check_name(branch)?;
        let local = format!("refs/heads/{branch}");
        let remote = format!("refs/remotes/{branch}");
        let exists = |name: &str| {
            self.git(&["rev-parse", "--verify", "--quiet", name])
                .is_ok()
        };
        if !exists(&local) && exists(&remote) {
            self.git(&["switch", "--track", branch]).map(drop)
        } else {
            self.git(&["switch", branch]).map(drop)
        }
    }

    pub fn create_branch(&self, name: &str, start: Option<&str>) -> Result<(), GitError> {
        check_name(name)?;
        let mut args = vec!["switch", "--create", name];
        if let Some(start) = start {
            check_name(start)?;
            args.push(start);
        }
        self.git(&args).map(drop)
    }

    pub fn rename_branch(&self, from: &str, to: &str) -> Result<(), GitError> {
        check_name(from)?;
        check_name(to)?;
        self.git(&["branch", "--move", from, to]).map(drop)
    }

    /// Without `force`, git refuses a branch whose commits are not merged anywhere.
    pub fn delete_branch(&self, name: &str, force: bool) -> Result<(), GitError> {
        check_name(name)?;
        let flag = if force { "--force" } else { "--quiet" };
        self.git(&["branch", "--delete", flag, name]).map(drop)
    }

    /// A linked worktree at `path` on a new branch `branch`, from the current commit.
    pub fn add_worktree(&self, path: &Path, branch: &str) -> Result<(), GitError> {
        check_name(branch)?;
        let path = path.to_str().ok_or_else(|| GitError::Failed {
            message: "Invalid folder name.".into(),
        })?;
        self.git(&["worktree", "add", "-b", branch, "--", path])
            .map(drop)
    }

    /// Removes a linked worktree; git refuses one with uncommitted changes. Its branch stays.
    pub fn remove_worktree(&self, path: &Path) -> Result<(), GitError> {
        let path = path.to_str().ok_or_else(|| GitError::Failed {
            message: "Invalid folder name.".into(),
        })?;
        self.git(&["worktree", "remove", "--", path]).map(drop)
    }

    /// Deletes `origin/feature/x`-style `remote_branch` on its server, then its local tracking ref.
    pub fn delete_remote_branch(&self, remote_branch: &str) -> Result<(), GitError> {
        let remotes = self.remotes()?;
        let (remote, branch) = split_remote_branch(&remotes, remote_branch)?;
        self.network(&["push", remote, "--delete", branch])?;
        // `update-ref -d` is a no-op when the push already removed it.
        self.git(&[
            "update-ref",
            "-d",
            &format!("refs/remotes/{remote}/{branch}"),
        ])
        .map(drop)
    }

    pub fn remotes(&self) -> Result<Vec<String>, GitError> {
        Ok(self
            .git(&["remote"])?
            .lines()
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect())
    }

    /// Each remote's name and URL, once per remote.
    pub fn remote_urls(&self) -> Result<Vec<(String, String)>, GitError> {
        let mut urls: Vec<(String, String)> = self
            .git(&["remote", "-v"])?
            .lines()
            .filter_map(|line| {
                let mut parts = line.split_whitespace();
                Some((parts.next()?.to_owned(), parts.next()?.to_owned()))
            })
            .collect();
        urls.dedup();
        Ok(urls)
    }

    /// What each remote points to on a forge (`owner/name`), once per repository.
    pub fn forge_paths(&self) -> Result<Vec<String>, GitError> {
        let mut paths: Vec<String> = self
            .remote_urls()?
            .iter()
            .filter_map(|(_, url)| forge_path(url))
            .collect();
        paths.dedup();
        Ok(paths)
    }

    /// Throws away the work tree changes of these files: tracked ones go back to the index,
    /// untracked ones are deleted. Staged changes stay.
    pub fn discard(&self, paths: &[&str]) -> Result<(), GitError> {
        let status = self.status()?;
        let (new, tracked): (Vec<&str>, Vec<&str>) = paths.iter().partition(|path| {
            status
                .files
                .iter()
                .any(|file| file.untracked && file.path == **path)
        });
        if !new.is_empty() {
            let mut args = vec!["clean", "--force", "--quiet", "--"];
            args.extend(new);
            self.git(&args)?;
        }
        if !tracked.is_empty() {
            let mut args = vec!["restore", "--worktree", "--"];
            args.extend(tracked);
            self.git(&args)?;
        }
        Ok(())
    }

    pub fn stashes(&self) -> Result<Vec<Stash>, GitError> {
        let output = self.git(&["stash", "list", "--format=%gd%x00%H%x00%ct%x00%gs"])?;
        Ok(output
            .lines()
            .filter_map(|line| {
                let mut parts = line.split('\0');
                let index = parts
                    .next()?
                    .strip_prefix("stash@{")?
                    .strip_suffix('}')?
                    .parse()
                    .ok()?;
                let commit = parts.next()?.to_owned();
                let at = parts.next()?.parse().unwrap_or_default();
                Some(Stash {
                    index,
                    commit,
                    at,
                    message: parts.next().unwrap_or_default().to_owned(),
                })
            })
            .collect())
    }

    /// Puts every change aside, untracked files included, leaving a clean work tree.
    pub fn stash_push(&self, message: &str) -> Result<(), GitError> {
        let message = format!("--message={}", message.trim());
        let mut args = vec!["stash", "push", "--include-untracked", "--quiet"];
        if message != "--message=" {
            args.push(&message);
        }
        // Stash cleans untracked files through the `:/` magic pathspec, which literal mode breaks.
        let env: Vec<(&str, &str)> = crate::GIT_ENV
            .into_iter()
            .filter(|(name, _)| *name != "GIT_LITERAL_PATHSPECS")
            .collect();
        crate::run(self.command(&args, &env), None, &[]).map(drop)
    }

    /// `pop`: also drops the stash, unless applying it hit conflicts.
    pub fn stash_apply(&self, index: u32, commit: &str, pop: bool) -> Result<(), GitError> {
        let name = self.stash_still_at(index, commit)?;
        let action = if pop { "pop" } else { "apply" };
        self.git(&["stash", action, "--quiet", &name]).map(drop)
    }

    pub fn stash_drop(&self, index: u32, commit: &str) -> Result<(), GitError> {
        let name = self.stash_still_at(index, commit)?;
        self.git(&["stash", "drop", "--quiet", &name]).map(drop)
    }

    /// `stash@{index}`, once checked to still be the stash the user picked.
    fn stash_still_at(&self, index: u32, commit: &str) -> Result<String, GitError> {
        let name = format!("stash@{{{index}}}");
        let current = match self.git(&["rev-parse", "--verify", "--quiet", &name]) {
            Ok(current) => current,
            // No stash at that index any more.
            Err(GitError::Failed { .. }) => String::new(),
            Err(error) => return Err(error),
        };
        if current.trim() != commit {
            return Err(GitError::Failed {
                message: "The stashes changed in the meantime: pick it again.".into(),
            });
        }
        Ok(name)
    }

    pub fn stash_diff(&self, index: u32) -> Result<Vec<FileDiff>, GitError> {
        let name = format!("stash@{{{index}}}");
        Ok(parse_diff(&self.git(&[
            "stash",
            "show",
            "--patch",
            "--include-untracked",
            "--no-color",
            "--no-ext-diff",
            &name,
        ])?))
    }

    /// Newest first.
    pub fn tags(&self) -> Result<Vec<Tag>, GitError> {
        let output = self.git(&[
            "for-each-ref",
            "--sort=-creatordate",
            "--format=%(refname:lstrip=2)%00%(objectname)%00%(*objectname)%00%(contents:subject)",
            "refs/tags",
        ])?;
        Ok(output
            .lines()
            .filter_map(|line| {
                let parts: Vec<&str> = line.split('\0').collect();
                let [name, object, peeled, message] = parts.as_slice() else {
                    return None;
                };
                Some(Tag {
                    name: (*name).to_owned(),
                    commit: (if peeled.is_empty() { object } else { peeled }).to_string(),
                    message: (*message).to_owned(),
                })
            })
            .collect())
    }

    /// With a message, an annotated tag (signed if the user's config says so).
    pub fn create_tag(&self, name: &str, commit: &str, message: &str) -> Result<(), GitError> {
        check_name(name)?;
        check_id(commit)?;
        if message.trim().is_empty() {
            self.git(&["tag", name, commit]).map(drop)
        } else {
            self.git_input(
                &["tag", "--annotate", "--file=-", name, commit],
                Some(message),
            )
            .map(drop)
        }
    }

    pub fn delete_tag(&self, name: &str) -> Result<(), GitError> {
        check_name(name)?;
        self.git(&["tag", "--delete", name]).map(drop)
    }

    /// Commits of every branch whose message or author contains `query` (any case), or whose
    /// id starts with it. Newest first.
    pub fn search(&self, query: &str, limit: u32) -> Result<Vec<Commit>, GitError> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let format = format!("--format={LOG_FORMAT}");
        let max = format!("--max-count={limit}");
        let mut found = Vec::new();
        // --grep and --author together would need both to match: one search each.
        for filter in [format!("--grep={query}"), format!("--author={query}")] {
            let args = [
                "log",
                "--all",
                "--regexp-ignore-case",
                "--fixed-strings",
                "--decorate=short",
                &format,
                &max,
                &filter,
            ];
            found.extend(self.read_log(&args)?);
        }
        if is_commit_id(query) {
            // An unknown id is no match, not an error.
            if let Ok(commit) = self.read_log(&["log", "--max-count=1", &format, query, "--"]) {
                found.extend(commit);
            }
        }
        let mut seen = std::collections::HashSet::new();
        found.retain(|commit| seen.insert(commit.id.clone()));
        found.sort_by_key(|commit| std::cmp::Reverse(commit.at));
        found.truncate(limit as usize);
        Ok(found)
    }

    /// An empty repository has no history yet: that is no error.
    pub(crate) fn read_log(&self, args: &[&str]) -> Result<Vec<Commit>, GitError> {
        match self.git(args) {
            Ok(output) => parse_log(&output),
            Err(GitError::Failed { message }) if message.contains("does not have any commits") => {
                Ok(Vec::new())
            }
            Err(error) => Err(error),
        }
    }

    /// What changed from one commit to another.
    pub fn compare(&self, from: &str, to: &str) -> Result<Vec<FileDiff>, GitError> {
        check_id(from)?;
        check_id(to)?;
        Ok(parse_diff(&self.git(&[
            "diff",
            "--no-color",
            "--no-ext-diff",
            from,
            to,
            "--",
        ])?))
    }

    /// Who last changed each line: in the work tree, or as of `commit`.
    pub fn blame(&self, path: &str, commit: Option<&str>) -> Result<Vec<BlameLine>, GitError> {
        let mut args = vec!["blame", "--porcelain"];
        if let Some(commit) = commit {
            check_id(commit)?;
            args.push(commit);
        }
        args.extend(["--", path]);
        Ok(parse_blame(&self.git(&args)?))
    }

    /// Brings `branch` into the current one (a merge commit unless it fast-forwards).
    pub fn merge(&self, branch: &str) -> Result<Outcome, GitError> {
        check_name(branch)?;
        self.stoppable(&["merge", "--no-edit", branch])
    }

    /// Replays the current branch on top of `onto`.
    pub fn rebase(&self, onto: &str) -> Result<Outcome, GitError> {
        check_name(onto)?;
        self.stoppable(&["rebase", onto])
    }

    pub fn cherry_pick(&self, commit: &str) -> Result<Outcome, GitError> {
        check_id(commit)?;
        self.stoppable(&["cherry-pick", commit])
    }

    pub fn revert(&self, commit: &str) -> Result<Outcome, GitError> {
        check_id(commit)?;
        self.stoppable(&["revert", "--no-edit", commit])
    }

    /// Once the conflicts are resolved and staged.
    pub fn continue_operation(&self) -> Result<Outcome, GitError> {
        let operation = self.operation()?.ok_or_else(nothing_in_progress)?;
        let args: &[&str] = match operation {
            Operation::Merge => &["commit", "--no-edit"],
            Operation::Rebase => &["rebase", "--continue"],
            Operation::CherryPick => &["cherry-pick", "--continue"],
            Operation::Revert => &["revert", "--continue"],
        };
        self.stopped_or(self.git(args).map(drop))
    }

    /// Back to where things were before the operation started.
    pub fn abort_operation(&self) -> Result<(), GitError> {
        let operation = self.operation()?.ok_or_else(nothing_in_progress)?;
        let command = match operation {
            Operation::Merge => "merge",
            Operation::Rebase => "rebase",
            Operation::CherryPick => "cherry-pick",
            Operation::Revert => "revert",
        };
        self.git(&[command, "--abort"]).map(drop)
    }

    /// Starts an operation, refusing to stack it on one already waiting.
    fn stoppable(&self, args: &[&str]) -> Result<Outcome, GitError> {
        if self.operation()?.is_some() {
            return Err(GitError::Failed {
                message: "Finish or abort the operation in progress first.".into(),
            });
        }
        self.stopped_or(self.git(args).map(drop))
    }

    /// git exits with an error when it stops on conflicts; that stop is an outcome, not a failure.
    fn stopped_or(&self, result: Result<(), GitError>) -> Result<Outcome, GitError> {
        match result {
            Ok(()) => Ok(Outcome::Done),
            Err(GitError::Failed { message }) => {
                let conflicted = self.status()?.files.iter().any(|file| file.conflicted);
                if conflicted && self.operation()?.is_some() {
                    Ok(Outcome::Conflicts)
                } else {
                    Err(GitError::Failed { message })
                }
            }
            Err(error) => Err(error),
        }
    }
}

fn nothing_in_progress() -> GitError {
    GitError::Failed {
        message: "No merge, rebase, cherry-pick or revert in progress.".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::split_remote_branch;

    #[test]
    fn splits_on_the_longest_known_remote_not_the_first_slash() {
        let remotes = ["origin".to_owned(), "origin/fork".to_owned()];
        assert_eq!(
            split_remote_branch(&remotes, "origin/feature/x").unwrap(),
            ("origin", "feature/x")
        );
        assert_eq!(
            split_remote_branch(&remotes, "origin/fork/x").unwrap(),
            ("origin/fork", "x")
        );
    }

    #[test]
    fn refuses_unknown_remotes_and_unsafe_branches() {
        let remotes = ["origin".to_owned()];
        for bad in [
            "upstream/x",
            "origin",
            "origin/",
            "origin/HEAD",
            "origin/-f",
            "origin/a b",
            "origin/a\nb",
            "originx/y",
        ] {
            assert!(split_remote_branch(&remotes, bad).is_err(), "{bad}");
        }
    }
    use super::*;

    #[test]
    fn ref_names_cannot_smuggle_options_or_revisions() {
        for good in [
            "main",
            "feature/sync",
            "v1.2.0",
            "origin/main",
            "fix-42",
            "abc123",
        ] {
            assert!(valid_ref_name(good), "{good}");
        }
        for bad in [
            "",
            "-D",
            "--force",
            "a b",
            "x..y",
            "x^",
            "x~1",
            "a:b",
            "a?",
            "a*",
            "a[",
            "a\\b",
            "@",
            "a@{1}",
            "/a",
            "a/",
            "a.",
            "a//b",
            ".hidden",
            "a/.b",
            "x.lock",
            "tab\there",
        ] {
            assert!(!valid_ref_name(bad), "{bad}");
        }
    }

    #[test]
    fn remote_urls_give_the_forge_path() {
        for (url, path) in [
            ("git@github.com:orbit/app.git", Some("orbit/app")),
            ("https://github.com/orbit/app", Some("orbit/app")),
            (
                "https://x:token@github.com/orbit/app.git/",
                Some("orbit/app"),
            ),
            (
                "ssh://git@gitlab.com:22/ops/infra/deploy.git",
                Some("ops/infra/deploy"),
            ),
            ("/Users/alex/Code/lumen", None),
            ("../lumen", None),
            ("https://github.com/orbit", None),
        ] {
            assert_eq!(forge_path(url).as_deref(), path, "{url}");
        }
    }

    #[test]
    fn remote_urls_give_the_forge_host() {
        for (url, host) in [
            ("git@github.com:orbit/app.git", Some("github.com")),
            (
                "https://x:token@GitHub.com/orbit/app.git",
                Some("github.com"),
            ),
            ("ssh://git@gitlab.com:22/ops/infra.git", Some("gitlab.com")),
            (
                "https://corp.example/gitlab/ops/infra",
                Some("corp.example"),
            ),
            ("/Users/alex/Code/lumen", None),
        ] {
            assert_eq!(forge_host(url).as_deref(), host, "{url}");
        }
    }

    #[test]
    fn commit_ids_are_hex() {
        assert!(is_commit_id("abc1234"));
        for bad in ["", "abc", "xyz1234", "-abc1234", "HEAD"] {
            assert!(!is_commit_id(bad), "{bad}");
        }
    }

    #[test]
    fn reads_porcelain_blame() {
        let a = "a".repeat(40);
        let b = "b".repeat(40);
        let output = format!(
            "{a} 1 1 2\nauthor Camille\nauthor-time 1796600000\nsummary Premier\nfilename f\n\tun\n\
{a} 2 2\n\tdeux\n{b} 3 3 1\nauthor Thomas\nauthor-time 1796700000\nsummary Second\nfilename f\n\ttrois\n"
        );
        let lines = parse_blame(&output);
        assert_eq!(lines.len(), 3);
        assert_eq!(
            (lines[1].author.as_str(), lines[1].text.as_str()),
            ("Camille", "deux")
        );
        assert_eq!(lines[2].summary, "Second");
        assert_eq!(lines[2].at, 1_796_700_000);
    }
}
