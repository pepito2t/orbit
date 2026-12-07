#![allow(clippy::unwrap_used, clippy::expect_used)]

//! Against throwaway repositories (and a bare one as the remote).

use std::path::{Path, PathBuf};
use std::process::Command;

use orbit_git::{lanes, Repo};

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
