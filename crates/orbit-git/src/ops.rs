//! Everything beyond staging and committing: branches, tags, discarding, search,
//! comparing, and the operations that can stop on conflicts (merge, revert).
//! Every name or id reaches git only once validated: nothing can pass for an option.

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

/// An operation that stopped and waits for the user. Orbit starts merges and reverts; a rebase
/// or cherry-pick comes from a terminal, and can still be continued or aborted here.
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

    /// Each remote's name and fetch URL, once per remote even when its push URL differs.
    pub fn remote_urls(&self) -> Result<Vec<(String, String)>, GitError> {
        Ok(self
            .git(&["remote", "-v"])?
            .lines()
            .filter_map(|line| {
                let mut parts = line.split_whitespace();
                let (name, url) = (parts.next()?, parts.next()?);
                (parts.next()? == "(fetch)").then(|| (name.to_owned(), url.to_owned()))
            })
            .collect())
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
            "--no-textconv",
            from,
            to,
            "--",
        ])?))
    }

    /// Brings `branch` into the current one (a merge commit unless it fast-forwards).
    pub fn merge(&self, branch: &str) -> Result<Outcome, GitError> {
        check_name(branch)?;
        self.stoppable(&["merge", "--no-edit", branch])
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
}
