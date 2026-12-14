//! The files of a folder on an SSH host, for note folders read in place (ADR 0070). Same `ssh`
//! as the git calls: the user's config and agent, one shared connection, never a prompt.

use crate::{run_bytes, shell_quote, ssh, valid_host, GitError};

/// Paths a shell line takes in one go: well under any argument limit.
const READ_BATCH: usize = 100;

/// Printed before the file contents: lines a shell startup file prints come before it. Not hex,
/// so no file's line can look like it.
const READ_MARKER: &[u8] = b"orbit-files";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteFile {
    /// Inside the folder, `/`-separated.
    pub rel_path: String,
    pub modified_ms: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RemoteListing {
    pub files: Vec<RemoteFile>,
    /// Every visible subfolder, empty ones included.
    pub folders: Vec<String>,
}

fn checked(host: &str) -> Result<(), GitError> {
    if valid_host(host) {
        Ok(())
    } else {
        Err(GitError::Failed {
            message: format!("Not an SSH host: {host}"),
        })
    }
}

fn on_host(host: &str, script: &str, input: Option<&str>) -> Result<Vec<u8>, GitError> {
    checked(host)?;
    run_bytes(ssh(host, script), input)
}

/// Lists the files with one of `extensions` and the folders under `root`, skipping
/// hidden entries and `node_modules` as local scans do. Needs GNU find (Linux hosts).
// shortcut: symlinked files are not listed (`-type f`); follow them if users keep notes that way.
pub fn list_files(host: &str, root: &str, extensions: &[&str]) -> Result<RemoteListing, GitError> {
    parse_listing(&on_host(host, &list_script(root, extensions), None)?)
}

fn list_script(root: &str, extensions: &[&str]) -> String {
    let names: Vec<String> = extensions
        .iter()
        .map(|extension| format!("-name {}", shell_quote(&format!("*.{extension}"))))
        .collect();
    format!(
        "cd -- {} && find . -mindepth 1 \\( -name '.*' -o -name node_modules \\) -prune \
         -o -type d -printf 'd\\t%P\\0' -o -type f \\( {} \\) -printf 'f\\t%T@\\t%P\\0'",
        shell_quote(root),
        names.join(" -o ")
    )
}

fn parse_listing(output: &[u8]) -> Result<RemoteListing, GitError> {
    let mut listing = RemoteListing::default();
    for entry in output
        .split(|byte| *byte == 0)
        .filter(|entry| !entry.is_empty())
    {
        let entry = String::from_utf8_lossy(entry);
        let bad = || GitError::Parse(format!("unexpected find entry {entry:?}"));
        match entry.split_once('\t').ok_or_else(bad)? {
            ("d", folder) => listing.folders.push(folder.to_owned()),
            ("f", rest) => {
                let (time, path) = rest.split_once('\t').ok_or_else(bad)?;
                listing.files.push(RemoteFile {
                    rel_path: path.to_owned(),
                    modified_ms: millis(time).ok_or_else(bad)?,
                });
            }
            _ => return Err(bad()),
        }
    }
    listing.folders.sort();
    Ok(listing)
}

/// `1702473600.1234567890` (find's `%T@`) → milliseconds.
fn millis(seconds: &str) -> Option<i64> {
    let (whole, fraction) = seconds
        .trim()
        .split_once('.')
        .unwrap_or((seconds.trim(), ""));
    let fraction: String = fraction.chars().chain("000".chars()).take(3).collect();
    Some(whole.parse::<i64>().ok()? * 1000 + fraction.parse::<i64>().ok()?)
}

/// Reads files under `root`, in the order given: `None` for one missing, unreadable or not
/// UTF-8. Bytes travel as hex (`od`), so no shell or encoding can alter them.
pub fn read_files(
    host: &str,
    root: &str,
    rel_paths: &[String],
) -> Result<Vec<Option<String>>, GitError> {
    let mut texts = Vec::with_capacity(rel_paths.len());
    for batch in rel_paths.chunks(READ_BATCH) {
        let output = on_host(host, &read_script(root, batch), None)?;
        texts.extend(parse_read(&output, batch.len())?);
    }
    Ok(texts)
}

/// One line per file after the marker line, and nothing else.
fn parse_read(output: &[u8], asked: usize) -> Result<Vec<Option<String>>, GitError> {
    let mut lines = output.split(|byte| *byte == b'\n');
    if !lines.by_ref().any(|line| line == READ_MARKER) {
        return Err(GitError::Parse("no file contents in the output".into()));
    }
    let lines: Vec<&[u8]> = lines.collect();
    if lines.len() != asked + 1 || lines.last() != Some(&&b""[..]) {
        return Err(GitError::Parse(format!(
            "{} lines read, {asked} files asked",
            lines.len().saturating_sub(1)
        )));
    }
    Ok(lines[..asked].iter().map(|line| from_hex(line)).collect())
}

fn read_script(root: &str, rel_paths: &[String]) -> String {
    let paths: Vec<String> = rel_paths.iter().map(|path| inside(path)).collect();
    format!(
        "cd -- {} && echo {} && for f in {}; do if [ -f \"$f\" ] && [ -r \"$f\" ]; then \
         od -An -v -tx1 < \"$f\" | tr -d ' \\n'; echo; else echo -; fi; done",
        shell_quote(root),
        String::from_utf8_lossy(READ_MARKER),
        paths.join(" ")
    )
}

fn from_hex(line: &[u8]) -> Option<String> {
    if line == b"-" || !line.len().is_multiple_of(2) {
        return None;
    }
    let digit = |byte: u8| (byte as char).to_digit(16);
    let bytes: Option<Vec<u8>> = line
        .chunks(2)
        .map(|pair| Some((digit(pair[0])? * 16 + digit(pair[1])?) as u8))
        .collect();
    String::from_utf8(bytes?).ok()
}

/// A path under the folder as a shell word that can never read as an option.
fn inside(rel_path: &str) -> String {
    shell_quote(&format!("./{rel_path}"))
}

/// The file's modification time, or `None` when it is gone.
pub fn file_time(host: &str, root: &str, rel_path: &str) -> Result<Option<i64>, GitError> {
    let output = on_host(host, &time_script(root, rel_path), None)?;
    parse_time(&output)
}

fn time_script(root: &str, rel_path: &str) -> String {
    format!(
        "cd -- {} && if [ -f {path} ]; then find {path} -maxdepth 0 -printf '%T@'; else echo -; fi",
        shell_quote(root),
        path = inside(rel_path)
    )
}

fn parse_time(output: &[u8]) -> Result<Option<i64>, GitError> {
    let text = String::from_utf8_lossy(output);
    match text.trim() {
        "-" => Ok(None),
        time => millis(time)
            .map(Some)
            .ok_or_else(|| GitError::Parse(format!("unexpected time {time:?}"))),
    }
}

/// Replaces the file with `text` through a temporary file and a rename, as local saves do, and
/// returns its new modification time.
pub fn write_file(host: &str, root: &str, rel_path: &str, text: &str) -> Result<i64, GitError> {
    let output = on_host(host, &write_script(root, rel_path, text.len()), Some(text))?;
    parse_time(&output)?.ok_or_else(|| GitError::Parse("no time after the write".into()))
}

/// The temporary copy keeps the file's mode (`cat >` truncates it in place), and is renamed
/// only once it holds every byte sent: a dropped connection must not leave half a note. `mktemp`
/// picks an unguessable name another user of a shared folder cannot plant a symlink at; a new
/// file gets the umask's mode rather than mktemp's 0600.
fn write_script(root: &str, rel_path: &str, len: usize) -> String {
    format!(
        "cd -- {} && t=\"$(mktemp \"$(dirname -- {path})/.orbit-XXXXXX\")\" || exit 1; \
         trap 'rm -f -- \"$t\"' EXIT; trap 'exit 1' HUP INT TERM; \
         {{ cp -p -- {path} \"$t\" 2>/dev/null || chmod \"$(printf %o $((0666 & ~$(umask))))\" \"$t\"; \
         cat > \"$t\" && [ \"$(wc -c < \"$t\")\" -eq {len} ]; }} && mv -f -- \"$t\" {path} && \
         find {path} -maxdepth 0 -printf '%T@'",
        shell_quote(root),
        path = inside(rel_path)
    )
}

#[cfg(test)]
#[cfg(unix)]
mod tests {
    use std::process::{Command, Stdio};

    use super::*;

    fn sh(script: &str, input: Option<&str>) -> Vec<u8> {
        let mut command = Command::new("sh");
        command
            .args(["-c", script])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        run_bytes(command, input).unwrap()
    }

    fn folder() -> std::path::PathBuf {
        let base = std::env::temp_dir().join(format!(
            "orbit-remote-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        for dir in ["Projects/empty", ".obsidian", "node_modules/x"] {
            std::fs::create_dir_all(base.join(dir)).unwrap();
        }
        std::fs::write(base.join("Home.md"), "# Home\n").unwrap();
        std::fs::write(base.join("Projects/it's -x.md"), "é ✓\n\n").unwrap();
        std::fs::write(base.join("Projects/Plan.MD"), "case").unwrap();
        std::fs::write(base.join("Projects/Budget.csv"), "a,b\n").unwrap();
        std::fs::write(base.join("Projects/notes.txt"), "no").unwrap();
        std::fs::write(base.join(".obsidian/app.md"), "hidden").unwrap();
        std::fs::write(base.join("node_modules/x/r.md"), "dep").unwrap();
        base
    }

    #[test]
    fn a_listing_has_the_notes_and_folders_a_local_scan_would_have() {
        let base = folder();
        let root = base.to_string_lossy();
        let listing =
            parse_listing(&sh(&list_script(&root, &["md", "base", "csv"]), None)).unwrap();
        let mut paths: Vec<&str> = listing.files.iter().map(|f| f.rel_path.as_str()).collect();
        paths.sort();
        assert_eq!(
            paths,
            ["Home.md", "Projects/Budget.csv", "Projects/it's -x.md"]
        );
        assert_eq!(listing.folders, ["Projects", "Projects/empty"]);
        let local = std::fs::metadata(base.join("Home.md"))
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let home = listing
            .files
            .iter()
            .find(|f| f.rel_path == "Home.md")
            .unwrap();
        assert_eq!(home.modified_ms, local);
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn files_read_byte_for_byte_and_missing_ones_read_as_none() {
        let base = folder();
        let root = base.to_string_lossy();
        std::fs::write(base.join("empty.md"), "").unwrap();
        std::fs::write(base.join("latin1.md"), [0xe9u8]).unwrap();
        let asked: Vec<String> = ["Projects/it's -x.md", "gone.md", "empty.md", "latin1.md"]
            .map(String::from)
            .to_vec();
        let texts = parse_read(&sh(&read_script(&root, &asked), None), asked.len()).unwrap();
        assert_eq!(
            texts,
            [Some("é ✓\n\n".to_owned()), None, Some(String::new()), None]
        );
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_write_uses_an_unguessable_temporary_file_and_keeps_modes() {
        use std::os::unix::fs::PermissionsExt;
        let script = write_script("/vault", "Plan.md", 3);
        assert!(script.contains("mktemp") && !script.contains("$$"));
        let base = folder();
        let root = base.to_string_lossy();
        let mode = |path: &str| {
            std::fs::metadata(base.join(path))
                .unwrap()
                .permissions()
                .mode()
                & 0o777
        };
        std::fs::set_permissions(base.join("Home.md"), std::fs::Permissions::from_mode(0o640))
            .unwrap();
        let umask = |script: String| format!("umask 022; {script}");
        sh(&umask(write_script(&root, "Home.md", 3)), Some("abc"));
        assert_eq!(mode("Home.md"), 0o640);
        sh(
            &umask(write_script(&root, "Projects/New.md", 3)),
            Some("new"),
        );
        assert_eq!(
            std::fs::read_to_string(base.join("Projects/New.md")).unwrap(),
            "new"
        );
        assert_eq!(mode("Projects/New.md"), 0o644);
        // A short read leaves the note as it was, and no temporary file behind.
        let mut command = Command::new("sh");
        command.args(["-c", &write_script(&root, "Home.md", 9)]);
        assert!(run_bytes(command, Some("abc")).is_err());
        assert_eq!(
            std::fs::read_to_string(base.join("Home.md")).unwrap(),
            "abc"
        );
        let leftovers = std::fs::read_dir(&base)
            .unwrap()
            .filter(|entry| {
                entry
                    .as_ref()
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".orbit-")
            })
            .count();
        assert_eq!(leftovers, 0);
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_write_replaces_the_file_and_reports_its_new_time() {
        let base = folder();
        let root = base.to_string_lossy();
        let path = "Projects/it's -x.md";
        let text = "new $(id) `x`\n";
        let written = parse_time(&sh(&write_script(&root, path, text.len()), Some(text)))
            .unwrap()
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(base.join(path)).unwrap(),
            "new $(id) `x`\n"
        );
        assert_eq!(
            parse_time(&sh(&time_script(&root, path), None)).unwrap(),
            Some(written)
        );
        assert_eq!(
            parse_time(&sh(&time_script(&root, "gone.md"), None)).unwrap(),
            None
        );
        let leftovers = std::fs::read_dir(base.join("Projects"))
            .unwrap()
            .filter(|entry| {
                entry
                    .as_ref()
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".orbit-")
            })
            .count();
        assert_eq!(leftovers, 0);
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn lines_from_shell_startup_files_do_not_shift_the_contents() {
        let base = folder();
        let root = base.to_string_lossy();
        let asked: Vec<String> = (0..150).map(|i| format!("n{i}.md")).collect();
        for (i, path) in asked.iter().enumerate().filter(|(i, _)| i % 2 == 0) {
            std::fs::write(base.join(path), format!("note {i}")).unwrap();
        }
        let expected: Vec<Option<String>> = (0..150)
            .map(|i| (i % 2 == 0).then(|| format!("note {i}")))
            .collect();
        let mut texts = Vec::new();
        for batch in asked.chunks(READ_BATCH) {
            let script = format!("echo 'Welcome!'; echo 6869; {}", read_script(&root, batch));
            texts.extend(parse_read(&sh(&script, None), batch.len()).unwrap());
        }
        assert_eq!(texts, expected);
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_read_with_missing_or_extra_lines_is_refused() {
        assert!(parse_read(b"orbit-files\n41\n", 2).is_err());
        assert!(parse_read(b"orbit-files\n41\n42\n43\n", 2).is_err());
        assert!(parse_read(b"41\n42\n", 2).is_err());
        assert_eq!(
            parse_read(b"motd\norbit-files\n41\n-\n", 2).unwrap(),
            [Some("A".to_owned()), None]
        );
    }

    #[test]
    fn a_short_write_leaves_the_file_as_it_was() {
        let base = folder();
        let root = base.to_string_lossy();
        let script = write_script(&root, "Home.md", 10);
        let mut command = Command::new("sh");
        command
            .args(["-c", &script])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        assert!(run_bytes(command, Some("cut")).is_err());
        assert_eq!(
            std::fs::read_to_string(base.join("Home.md")).unwrap(),
            "# Home\n"
        );
        let names: Vec<String> = std::fs::read_dir(&base)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(
            !names.iter().any(|name| name.ends_with(".tmp")),
            "{names:?}"
        );
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_write_keeps_the_mode_and_creates_new_files() {
        use std::os::unix::fs::PermissionsExt;
        let base = folder();
        let root = base.to_string_lossy();
        let script_path = base.join("Home.md");
        std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o750)).unwrap();
        sh(&write_script(&root, "Home.md", 3), Some("new"));
        let mode = std::fs::metadata(&script_path)
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o750);
        sh(&write_script(&root, "Projects/New.md", 5), Some("fresh"));
        assert_eq!(
            std::fs::read_to_string(base.join("Projects/New.md")).unwrap(),
            "fresh"
        );
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn find_times_become_milliseconds() {
        assert_eq!(millis("1702473600.1234567890"), Some(1_702_473_600_123));
        assert_eq!(millis("1702473600"), Some(1_702_473_600_000));
        assert_eq!(millis("1702473600.5"), Some(1_702_473_600_500));
        assert_eq!(millis("x"), None);
    }
}
