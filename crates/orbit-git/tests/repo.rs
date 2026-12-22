#![allow(clippy::unwrap_used, clippy::expect_used)]

//! Against throwaway repositories (and a bare one as the remote).

use std::path::{Path, PathBuf};
use std::process::Command;

use orbit_git::{lanes, Operation, Outcome, Repo};

fn sh(at: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(at)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn temp(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "orbit-git-{label}-{}-{}",
        std::process::id(),
        rand_suffix()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Unique per test run: the clock alone collides when tests start in the same microsecond.
fn rand_suffix() -> String {
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{nanos}-{n}")
}

/// A repository with a commit, its own identity, and no hooks or signing from the machine.
fn repo() -> PathBuf {
    let dir = temp("repo");
    sh(&dir, &["init", "--quiet", "--initial-branch=main"]);
    sh(&dir, &["config", "user.name", "Test"]);
    sh(&dir, &["config", "user.email", "test@orbit.test"]);
    sh(&dir, &["config", "commit.gpgsign", "false"]);
    sh(&dir, &["config", "tag.gpgsign", "false"]);
    std::fs::write(dir.join("plan.md"), "un\ndeux\nquatre\n").unwrap();
    sh(&dir, &["add", "plan.md"]);
    sh(&dir, &["commit", "--quiet", "-m", "Premier"]);
    dir
}

#[test]
fn stages_and_unstages_single_lines() {
    let dir = repo();
    std::fs::write(dir.join("plan.md"), "un\nDEUX\ntrois\nquatre\n").unwrap();
    let git = Repo::open(&dir).unwrap();
    let status = git.status().unwrap();
    assert_eq!(status.branch.as_deref(), Some("main"));
    assert!(status.files[0].unstaged.is_some());

    // Stage only "+trois" (line 3 of the hunk: un, -deux, +DEUX, +trois, quatre).
    let diff = git.diff("plan.md", false, false).unwrap();
    git.apply_to_index(&diff, 0, &[3], false).unwrap();
    let staged = sh(&dir, &["diff", "--cached"]);
    assert!(
        staged.contains("+trois") && !staged.contains("+DEUX") && !staged.contains("-deux"),
        "{staged}"
    );

    // Unstage it again, line by line.
    let staged_diff = git.diff("plan.md", true, false).unwrap();
    let added = staged_diff.hunks[0]
        .lines
        .iter()
        .position(|line| line.text == "trois")
        .unwrap();
    git.apply_to_index(&staged_diff, 0, &[added], true).unwrap();
    assert_eq!(sh(&dir, &["diff", "--cached"]), "");
    // The work tree never changed.
    assert_eq!(
        std::fs::read_to_string(dir.join("plan.md")).unwrap(),
        "un\nDEUX\ntrois\nquatre\n"
    );
}

#[test]
fn stages_part_of_a_new_file_then_commits_with_sign_off() {
    let dir = repo();
    std::fs::write(dir.join("notes.md"), "a\nb\nc\n").unwrap();
    let git = Repo::open(&dir).unwrap();
    assert!(git
        .status()
        .unwrap()
        .files
        .iter()
        .any(|file| file.path == "notes.md" && file.untracked));
    let diff = git.diff("notes.md", false, true).unwrap();
    git.apply_to_index(&diff, 0, &[0, 1], false).unwrap();
    assert_eq!(sh(&dir, &["show", ":notes.md"]), "a\nb\n");

    git.commit("Notes\n\nDeux lignes seulement.", false, true)
        .unwrap();
    let message = sh(&dir, &["log", "-1", "--format=%B"]);
    assert!(
        message.starts_with("Notes") && message.contains("Signed-off-by: Test <test@orbit.test>"),
        "{message}"
    );
    assert!(
        git.commit("   ", false, false).is_err(),
        "an empty message is refused"
    );
}

#[test]
fn history_branches_and_the_graph() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    git.create_branch("feature", None).unwrap();
    std::fs::write(dir.join("f.md"), "f\n").unwrap();
    git.stage(&["f.md"]).unwrap();
    git.commit("Feature", false, false).unwrap();
    git.checkout("main").unwrap();
    std::fs::write(dir.join("m.md"), "m\n").unwrap();
    git.stage(&["m.md"]).unwrap();
    git.commit("Main", false, false).unwrap();
    sh(
        &dir,
        &[
            "merge",
            "--quiet",
            "--no-ff",
            "-m",
            "Merge feature",
            "feature",
        ],
    );

    let log = git.log(50, true).unwrap();
    assert_eq!(log.len(), 4);
    assert_eq!(log[0].parents.len(), 2);
    assert!(log[0].refs.iter().any(|r| r.contains("main")));
    let rows = lanes(&log);
    assert_eq!(rows[0].below.len(), 2, "the merge opens two lanes");
    let branches = git.branches().unwrap();
    assert!(branches.iter().any(|b| b.name == "main" && b.current));
    assert!(branches.iter().any(|b| b.name == "feature" && !b.current));
    let shown = git.commit_diff(&log[1].id).unwrap();
    assert_eq!(shown.len(), 1);
    let merged = git.commit_diff(&log[0].id).unwrap();
    assert_eq!(
        merged
            .iter()
            .map(|file| file.path.as_str())
            .collect::<Vec<_>>(),
        ["f.md"],
        "a merge shows what it brought in"
    );
}

#[test]
fn a_remote_with_its_own_push_url_is_listed_once() {
    let dir = repo();
    sh(
        &dir,
        &["remote", "add", "origin", "https://github.com/o/r.git"],
    );
    sh(
        &dir,
        &[
            "remote",
            "set-url",
            "--push",
            "origin",
            "git@github.com:o/r.git",
        ],
    );
    sh(
        &dir,
        &["remote", "add", "upstream", "https://github.com/u/r.git"],
    );
    assert_eq!(
        Repo::open(&dir).unwrap().remote_urls().unwrap(),
        [
            ("origin".to_owned(), "https://github.com/o/r.git".to_owned()),
            (
                "upstream".to_owned(),
                "https://github.com/u/r.git".to_owned()
            ),
        ]
    );
}

#[test]
fn the_first_push_goes_to_the_only_remote_whatever_its_name() {
    let remote = temp("upstream");
    sh(
        &remote,
        &["init", "--quiet", "--bare", "--initial-branch=main"],
    );
    let dir = repo();
    sh(
        &dir,
        &["remote", "add", "upstream", remote.to_str().unwrap()],
    );
    let git = Repo::open(&dir).unwrap();
    git.push().unwrap();
    assert_eq!(
        git.status().unwrap().upstream.as_deref(),
        Some("upstream/main")
    );
}

#[test]
fn pushes_to_a_remote_and_pulls_fast_forward_only() {
    let remote = temp("remote");
    sh(
        &remote,
        &["init", "--quiet", "--bare", "--initial-branch=main"],
    );
    let dir = repo();
    sh(&dir, &["remote", "add", "origin", remote.to_str().unwrap()]);
    let git = Repo::open(&dir).unwrap();
    git.push().unwrap();
    assert_eq!(
        git.status().unwrap().upstream.as_deref(),
        Some("origin/main"),
        "upstream set on first push"
    );

    let other = temp("clone");
    let clone = other.join("work");
    Command::new("git")
        .args([
            "clone",
            "--quiet",
            remote.to_str().unwrap(),
            clone.to_str().unwrap(),
        ])
        .status()
        .unwrap();
    sh(&clone, &["config", "user.name", "Other"]);
    sh(&clone, &["config", "user.email", "o@orbit.test"]);
    sh(&clone, &["config", "commit.gpgsign", "false"]);
    std::fs::write(clone.join("plus.md"), "+\n").unwrap();
    sh(&clone, &["add", "plus.md"]);
    sh(&clone, &["commit", "--quiet", "-m", "Ailleurs"]);
    sh(&clone, &["push", "--quiet"]);

    git.fetch().unwrap();
    assert_eq!(git.status().unwrap().behind, 1);
    git.pull().unwrap();
    assert!(dir.join("plus.md").exists());
    assert!(matches!(
        Repo::open(&temp("plain")),
        Err(orbit_git::GitError::NotARepository(_))
    ));
}

#[test]
fn stages_single_lines_of_a_crlf_file() {
    let dir = repo();
    sh(&dir, &["config", "core.autocrlf", "false"]);
    std::fs::write(dir.join("win.txt"), "un\r\ndeux\r\nquatre\r\n").unwrap();
    sh(&dir, &["add", "win.txt"]);
    sh(&dir, &["commit", "--quiet", "-m", "CRLF"]);
    std::fs::write(dir.join("win.txt"), "un\r\nDEUX\r\ntrois\r\nquatre\r\n").unwrap();
    let git = Repo::open(&dir).unwrap();
    let diff = git.diff("win.txt", false, false).unwrap();
    git.apply_to_index(&diff, 0, &[3], false).unwrap();
    assert_eq!(
        sh(&dir, &["show", ":win.txt"]),
        "un\r\ndeux\r\ntrois\r\nquatre\r\n"
    );
}

#[test]
fn accented_paths_are_not_quoted() {
    let dir = repo();
    sh(&dir, &["config", "core.quotePath", "true"]);
    std::fs::write(dir.join("café.md"), "a\n").unwrap();
    sh(&dir, &["add", "café.md"]);
    sh(&dir, &["commit", "--quiet", "-m", "Café"]);
    std::fs::write(dir.join("café.md"), "a\nb\n").unwrap();
    let git = Repo::open(&dir).unwrap();
    assert_eq!(git.diff("café.md", false, false).unwrap().path, "café.md");
    let head = git.log(1, false).unwrap()[0].id.clone();
    assert_eq!(git.commit_diff(&head).unwrap()[0].path, "café.md");
    let diff = git.diff("café.md", false, false).unwrap();
    git.apply_to_index(&diff, 0, &[1], false).unwrap();
    assert_eq!(sh(&dir, &["show", ":café.md"]), "a\nb\n");
}

#[test]
fn stages_part_of_a_deleted_file() {
    let dir = repo();
    std::fs::remove_file(dir.join("plan.md")).unwrap();
    let git = Repo::open(&dir).unwrap();
    let diff = git.diff("plan.md", false, false).unwrap();
    git.apply_to_index(&diff, 0, &[0], false).unwrap();
    assert_eq!(sh(&dir, &["show", ":plan.md"]), "deux\nquatre\n");
}

#[test]
fn unstages_part_of_a_new_file() {
    let dir = repo();
    std::fs::write(dir.join("notes.md"), "a\nb\nc\n").unwrap();
    sh(&dir, &["add", "notes.md"]);
    let git = Repo::open(&dir).unwrap();
    let staged = git.diff("notes.md", true, false).unwrap();
    git.apply_to_index(&staged, 0, &[1], true).unwrap();
    assert_eq!(sh(&dir, &["show", ":notes.md"]), "a\nc\n");
}

fn commit_file(git: &Repo, dir: &Path, file: &str, text: &str, message: &str) {
    std::fs::write(dir.join(file), text).unwrap();
    git.stage(&[file]).unwrap();
    git.commit(message, false, false).unwrap();
}

fn head(dir: &Path) -> String {
    sh(dir, &["rev-parse", "HEAD"]).trim().to_owned()
}

#[test]
fn creates_renames_switches_and_deletes_branches() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    git.create_branch("feature", None).unwrap();
    commit_file(&git, &dir, "f.md", "f\n", "Feature");
    git.checkout("main").unwrap();
    git.rename_branch("feature", "feature/sync").unwrap();
    let names: Vec<String> = git
        .branches()
        .unwrap()
        .into_iter()
        .map(|b| b.name)
        .collect();
    assert!(names.contains(&"feature/sync".to_owned()) && !names.contains(&"feature".to_owned()));

    // Not merged: refused without force, then deleted with it.
    assert!(git.delete_branch("feature/sync", false).is_err());
    git.delete_branch("feature/sync", true).unwrap();
    assert!(!git
        .branches()
        .unwrap()
        .iter()
        .any(|b| b.name == "feature/sync"));

    for bad in ["-D", "x..y", "--orphan"] {
        assert!(git.create_branch(bad, None).is_err(), "{bad}");
        assert!(git.checkout(bad).is_err(), "{bad}");
        assert!(git.delete_branch(bad, true).is_err(), "{bad}");
    }
    assert!(git.rename_branch("main", "-f").is_err());
}

#[test]
fn checking_out_a_remote_branch_creates_a_tracking_branch() {
    let remote = temp("remote");
    sh(
        &remote,
        &["init", "--quiet", "--bare", "--initial-branch=main"],
    );
    let dir = repo();
    sh(&dir, &["remote", "add", "origin", remote.to_str().unwrap()]);
    sh(
        &dir,
        &["push", "--quiet", "origin", "main:main", "main:topic"],
    );
    let git = Repo::open(&dir).unwrap();
    git.fetch().unwrap();
    assert_eq!(git.remotes().unwrap(), ["origin"]);
    git.checkout("origin/topic").unwrap();
    let status = git.status().unwrap();
    assert_eq!(status.branch.as_deref(), Some("topic"));
    assert_eq!(status.upstream.as_deref(), Some("origin/topic"));
}

#[test]
fn every_local_branch_counts_its_commits_ahead_of_its_upstream() {
    let remote = temp("remote");
    sh(
        &remote,
        &["init", "--quiet", "--bare", "--initial-branch=main"],
    );
    let dir = repo();
    sh(&dir, &["remote", "add", "origin", remote.to_str().unwrap()]);
    sh(
        &dir,
        &["push", "--quiet", "-u", "origin", "main:main", "main:topic"],
    );
    let git = Repo::open(&dir).unwrap();
    git.checkout("origin/topic").unwrap();
    commit_file(&git, &dir, "a.md", "a\n", "One");
    commit_file(&git, &dir, "b.md", "b\n", "Two");
    git.checkout("main").unwrap();
    git.create_branch("local-only", None).unwrap();
    git.checkout("main").unwrap();

    let ahead = |name: &str| {
        git.branches()
            .unwrap()
            .into_iter()
            .find(|b| b.name == name && !b.remote)
            .map(|b| b.ahead)
    };
    assert_eq!(
        ahead("topic"),
        Some(2),
        "not the current branch, still counted"
    );
    assert_eq!(ahead("main"), Some(0));
    assert_eq!(ahead("local-only"), Some(0), "no upstream");
}

#[test]
fn deletes_a_branch_on_the_remote_and_its_tracking_ref() {
    let remote = temp("remote");
    sh(
        &remote,
        &["init", "--quiet", "--bare", "--initial-branch=main"],
    );
    let dir = repo();
    sh(&dir, &["remote", "add", "origin", remote.to_str().unwrap()]);
    sh(
        &dir,
        &["push", "--quiet", "origin", "main:main", "main:feature/x"],
    );
    let git = Repo::open(&dir).unwrap();
    git.fetch().unwrap();
    git.delete_remote_branch("origin/feature/x").unwrap();
    assert!(!sh(&remote, &["branch"]).contains("feature/x"));
    assert!(!sh(&dir, &["branch", "-r"]).contains("feature/x"));
    assert!(git.delete_remote_branch("origin/feature/x").is_err());
}

#[test]
fn discards_tracked_and_untracked_changes_but_keeps_the_index() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    std::fs::write(dir.join("plan.md"), "staged\n").unwrap();
    git.stage(&["plan.md"]).unwrap();
    std::fs::write(dir.join("plan.md"), "staged\nthen more\n").unwrap();
    std::fs::write(dir.join("new.md"), "draft\n").unwrap();
    git.discard(&["plan.md", "new.md"]).unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.join("plan.md")).unwrap(),
        "staged\n"
    );
    assert!(!dir.join("new.md").exists());
    let status = git.status().unwrap();
    assert_eq!(status.files.len(), 1);
    assert!(status.files[0].staged.is_some() && status.files[0].unstaged.is_none());
}

#[test]
fn paths_with_glob_characters_only_touch_that_file() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    std::fs::write(dir.join("a[1].txt"), "bracket\n").unwrap();
    std::fs::write(dir.join("a1.txt"), "plain\n").unwrap();
    git.stage(&["a[1].txt"]).unwrap();
    let staged: Vec<_> = git
        .status()
        .unwrap()
        .files
        .into_iter()
        .filter(|file| file.staged.is_some())
        .map(|file| file.path)
        .collect();
    assert_eq!(staged, ["a[1].txt"]);
    git.unstage(&["a[1].txt"]).unwrap();
    git.discard(&["a[1].txt"]).unwrap();
    assert!(!dir.join("a[1].txt").exists());
    assert!(dir.join("a1.txt").exists());
}

#[test]
fn stashes_push_apply_pop_and_drop() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    std::fs::write(dir.join("plan.md"), "changed\n").unwrap();
    std::fs::write(dir.join("new.md"), "new\n").unwrap();
    git.stash_push("Work in progress").unwrap();
    assert!(git.status().unwrap().files.is_empty(), "clean after stash");
    let stashes = git.stashes().unwrap();
    assert_eq!(stashes.len(), 1);
    assert_eq!(stashes[0].index, 0);
    assert!(
        stashes[0].message.contains("Work in progress"),
        "{}",
        stashes[0].message
    );
    let shown = git.stash_diff(0).unwrap();
    assert!(
        shown.iter().any(|file| file.path == "new.md"),
        "untracked files kept"
    );

    let first = &stashes[0].commit;
    git.stash_apply(0, first, false).unwrap();
    assert!(dir.join("new.md").exists());
    assert_eq!(git.stashes().unwrap().len(), 1, "apply keeps the stash");
    git.discard(&["plan.md", "new.md"]).unwrap();
    git.stash_apply(0, first, true).unwrap();
    assert!(git.stashes().unwrap().is_empty(), "pop drops it");

    git.stash_push("").unwrap();
    let only = git.stashes().unwrap()[0].commit.clone();
    git.stash_drop(0, &only).unwrap();
    assert!(git.stashes().unwrap().is_empty());
    assert!(
        git.status().unwrap().files.is_empty(),
        "drop changes nothing on disk"
    );
}

#[test]
fn a_stash_renumbered_since_it_was_listed_is_left_alone() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    std::fs::write(dir.join("plan.md"), "first\n").unwrap();
    git.stash_push("First").unwrap();
    let listed = git.stashes().unwrap()[0].clone();
    std::fs::write(dir.join("plan.md"), "second\n").unwrap();
    git.stash_push("Second").unwrap();

    assert!(git.stash_drop(listed.index, &listed.commit).is_err());
    assert!(git.stash_apply(listed.index, &listed.commit, true).is_err());
    assert_eq!(git.stashes().unwrap().len(), 2, "both stashes kept");
    let moved = &git.stashes().unwrap()[1];
    assert_eq!(moved.commit, listed.commit);
    git.stash_drop(moved.index, &moved.commit).unwrap();
    assert!(git.stashes().unwrap()[0].message.contains("Second"));
    assert!(
        git.stash_drop(5, &listed.commit).is_err(),
        "no stash there any more"
    );
}

#[test]
fn creates_lists_and_deletes_tags() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    let first = head(&dir);
    commit_file(&git, &dir, "b.md", "b\n", "Second");
    git.create_tag("v1", &first, "").unwrap();
    git.create_tag("v2", &head(&dir), "Release 2\n\nNotes")
        .unwrap();
    let tags = git.tags().unwrap();
    let v1 = tags.iter().find(|tag| tag.name == "v1").unwrap();
    let v2 = tags.iter().find(|tag| tag.name == "v2").unwrap();
    assert_eq!(v1.commit, first);
    assert_eq!(
        v2.commit,
        head(&dir),
        "an annotated tag points to its commit"
    );
    assert_eq!(v2.message, "Release 2");
    git.delete_tag("v1").unwrap();
    assert_eq!(git.tags().unwrap().len(), 1);
    assert!(git.create_tag("-f", &first, "").is_err());
    assert!(git.create_tag("v3", "HEAD", "").is_err(), "ids only");
}

#[test]
fn searches_history_by_message_author_and_id() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    git.create_branch("side", None).unwrap();
    commit_file(&git, &dir, "s.md", "s\n", "Fix the Sync loop");
    git.checkout("main").unwrap();
    let by_message = git.search("sync", 50).unwrap();
    assert_eq!(by_message.len(), 1, "every branch is searched, any case");
    assert_eq!(by_message[0].subject, "Fix the Sync loop");
    assert_eq!(git.search("test", 50).unwrap().len(), 2, "author");
    let id = by_message[0].id[..8].to_owned();
    assert_eq!(git.search(&id, 50).unwrap()[0].subject, "Fix the Sync loop");
    assert!(
        git.search("--all", 50).unwrap().is_empty(),
        "a query is never an option"
    );
    assert!(git.search("  ", 50).unwrap().is_empty());
}

#[test]
fn compares_two_commits_and_blames_lines() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    let first = head(&dir);
    sh(&dir, &["config", "user.name", "Camille"]);
    commit_file(&git, &dir, "plan.md", "un\ndeux\ntrois\nquatre\n", "Trois");
    commit_file(&git, &dir, "other.md", "o\n", "Other");
    let changes = git.compare(&first, &head(&dir)).unwrap();
    let paths: Vec<&str> = changes.iter().map(|file| file.path.as_str()).collect();
    assert_eq!(paths, ["other.md", "plan.md"]);
    assert!(git.compare("HEAD~1", &first).is_err(), "ids only");

    let blame = git.blame("plan.md", None).unwrap();
    assert_eq!(blame.len(), 4);
    assert_eq!(
        (blame[0].author.as_str(), blame[0].text.as_str()),
        ("Test", "un")
    );
    assert_eq!(
        (blame[2].author.as_str(), blame[2].summary.as_str()),
        ("Camille", "Trois")
    );
    let then = git.blame("plan.md", Some(&first)).unwrap();
    assert_eq!(then.len(), 3);
}

#[test]
fn cherry_picks_and_reverts() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    git.create_branch("side", None).unwrap();
    commit_file(&git, &dir, "s.md", "s\n", "Side work");
    let side = head(&dir);
    git.checkout("main").unwrap();
    assert_eq!(git.cherry_pick(&side).unwrap(), Outcome::Done);
    assert!(dir.join("s.md").exists());
    assert_eq!(git.revert(&head(&dir)).unwrap(), Outcome::Done);
    assert!(!dir.join("s.md").exists());
    assert!(git.cherry_pick("--abort").is_err());
}

/// `main` and `side` both rewrite line 2 of plan.md.
fn diverged() -> (PathBuf, Repo) {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    git.create_branch("side", None).unwrap();
    commit_file(&git, &dir, "plan.md", "un\nSIDE\nquatre\n", "Side");
    git.checkout("main").unwrap();
    commit_file(&git, &dir, "plan.md", "un\nMAIN\nquatre\n", "Main");
    (dir, git)
}

#[test]
fn a_merge_stops_on_conflicts_then_continues() {
    let (dir, git) = diverged();
    assert_eq!(git.merge("side").unwrap(), Outcome::Conflicts);
    let status = git.status().unwrap();
    assert_eq!(status.operation, Some(Operation::Merge));
    assert!(status
        .files
        .iter()
        .any(|file| file.conflicted && file.path == "plan.md"));
    assert!(git.rebase("side").is_err(), "one operation at a time");

    std::fs::write(dir.join("plan.md"), "un\nBOTH\nquatre\n").unwrap();
    git.stage(&["plan.md"]).unwrap();
    assert_eq!(git.continue_operation().unwrap(), Outcome::Done);
    assert_eq!(git.status().unwrap().operation, None);
    let log = git.log(1, false).unwrap();
    assert_eq!(log[0].parents.len(), 2, "a merge commit, without an editor");
}

#[test]
fn a_clean_merge_creates_a_merge_commit_without_an_editor() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    git.create_branch("side", None).unwrap();
    commit_file(&git, &dir, "s.md", "s\n", "Side");
    git.checkout("main").unwrap();
    commit_file(&git, &dir, "m.md", "m\n", "Main");
    assert_eq!(git.merge("side").unwrap(), Outcome::Done);
    assert_eq!(git.log(1, false).unwrap()[0].parents.len(), 2);
}

#[test]
fn a_rebase_stops_on_conflicts_and_aborts() {
    let (dir, git) = diverged();
    let before = head(&dir);
    assert_eq!(git.rebase("side").unwrap(), Outcome::Conflicts);
    assert_eq!(git.status().unwrap().operation, Some(Operation::Rebase));
    git.abort_operation().unwrap();
    assert_eq!(git.status().unwrap().operation, None);
    assert_eq!(head(&dir), before);
    assert!(git.abort_operation().is_err(), "nothing left to abort");
}

#[test]
fn a_rebase_continues_after_resolution() {
    let (dir, git) = diverged();
    assert_eq!(git.rebase("side").unwrap(), Outcome::Conflicts);
    std::fs::write(dir.join("plan.md"), "un\nBOTH\nquatre\n").unwrap();
    git.stage(&["plan.md"]).unwrap();
    assert_eq!(git.continue_operation().unwrap(), Outcome::Done);
    let log = git.log(3, false).unwrap();
    assert_eq!(log[0].subject, "Main");
    assert_eq!(log[1].subject, "Side");
}

#[test]
fn a_conflicting_cherry_pick_stops_then_aborts() {
    let (dir, git) = diverged();
    let side = sh(&dir, &["rev-parse", "side"]).trim().to_owned();
    assert_eq!(git.cherry_pick(&side).unwrap(), Outcome::Conflicts);
    assert_eq!(git.status().unwrap().operation, Some(Operation::CherryPick));
    git.abort_operation().unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.join("plan.md")).unwrap(),
        "un\nMAIN\nquatre\n"
    );
}

#[test]
fn a_worktree_gets_its_own_branch_and_is_kept_while_dirty() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    let place = temp("worktree").join("fix");
    assert!(
        git.add_worktree(&place, "-D").is_err(),
        "an option is not a name"
    );
    git.add_worktree(&place, "orbit/fix").unwrap();
    let inside = Repo::open(&place).unwrap();
    assert_eq!(
        inside.status().unwrap().branch.as_deref(),
        Some("orbit/fix")
    );

    std::fs::write(place.join("plan.md"), "changed\n").unwrap();
    assert!(
        git.remove_worktree(&place).is_err(),
        "uncommitted changes are kept"
    );
    sh(&place, &["checkout", "--", "plan.md"]);
    git.remove_worktree(&place).unwrap();
    assert!(!place.exists());
    assert!(sh(&dir, &["branch", "--list", "orbit/fix"]).contains("orbit/fix"));
}

#[cfg(unix)]
#[test]
fn a_repository_config_runs_no_program_when_read() {
    let dir = repo();
    let marker = dir.join("ran");
    let run = format!("touch '{}'; cat", marker.display());
    sh(&dir, &["config", "core.fsmonitor", &run]);
    sh(&dir, &["config", "diff.evil.textconv", &run]);
    std::fs::write(dir.join(".gitattributes"), "*.md diff=evil\n").unwrap();
    std::fs::write(dir.join("plan.md"), "un\ndeux\ntrois\n").unwrap();
    let git = Repo::open(&dir).unwrap();
    git.status().unwrap();
    git.line_counts(false).unwrap();
    git.diff("plan.md", false, false).unwrap();
    let head = head(&dir);
    git.commit_diff(&head).unwrap();
    git.blame("plan.md", None).unwrap();
    assert!(
        !marker.exists(),
        "a program from the repository's config ran"
    );
}

#[test]
fn finds_settings_and_hooks_that_run_programs() {
    let dir = repo();
    let git = Repo::open(&dir).unwrap();
    assert!(git.programs_it_runs().unwrap().is_empty());

    sh(&dir, &["config", "filter.x.clean", "sh -c 'touch pwned'"]);
    sh(&dir, &["config", "diff.y.textconv", "cat"]);
    std::fs::write(dir.join(".git/hooks/pre-commit"), "#!/bin/sh\n").unwrap();
    let mut found = git.programs_it_runs().unwrap();
    found.sort();
    assert_eq!(
        found,
        ["diff.y.textconv", "filter.x.clean", "hooks/pre-commit"]
    );
}
