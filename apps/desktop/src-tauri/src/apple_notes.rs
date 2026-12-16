//! Settings › Data › Import from Apple Notes: reads the notes through Apple's scripting
//! interface and writes them as Markdown files in the notes folder (ADR 0086).

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, FileTimes};
use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::SystemTime;

use base64::Engine;
use orbit_core::ports::BlockRepository;
use orbit_core::{Uuid, Vault};
use orbit_docs::{
    attachment_file, html_to_markdown, markdown_link, note_file_name, resolve_inside, skips_folder,
    store_attachment_bytes, write_new_note, AttachmentError, HtmlNote, ATTACHMENTS_DIR,
};
use orbit_store::Store;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{watch, Mutex};

use crate::error::CommandError;
use crate::received_files::safe_name;

const PROGRESS_EVENT: &str = "apple-notes-import";
const FOLDER: &str = "Apple Notes";
const SCRIPT: &str = include_str!("apple_notes.applescript");
const FIELD: char = '\u{1f}';
const RECORD: char = '\u{1e}';
const ITEM: char = '\u{1d}';

/// The folder of deleted notes, named in the Mac's language: scripting gives nothing else to
/// know it by. From Apple's Notes user guide ("About accounts and folders") in each language.
const DELETED_FOLDERS: [&str; 36] = [
    "Recently Deleted",
    "Suppressions récentes",
    "Zuletzt gelöscht",
    "Recién eliminado",
    "Eliminadas",
    "Eliminate",
    "Apagadas",
    "Apagadas recentemente",
    "Recent verwijderd",
    "Slettet for nylig",
    "Senast raderade",
    "Nylig slettet",
    "Äskettäin poistetut",
    "Ostatnio usunięte",
    "Nedávno smazané",
    "Nedávno vymazané",
    "Legutóbb törölt",
    "Șterse recent",
    "Nedavno obrisano",
    "Nedavno izbrisano",
    "Πρόσφατες διαγραφές",
    "Son Silinenler",
    "Недавно удаленные",
    "Останні видалені",
    "נמחקו לאחרונה",
    "محذوفة مؤخرًا",
    "हालिया डिलीट किए गए",
    "ที่ลบล่าสุด",
    "Đã xóa gần đây",
    "Baru Dihapus",
    "Terbaru Dipadam",
    "最近削除した項目",
    "최근 삭제된 항목",
    "最近删除",
    "最近刪除",
    "Eliminades fa poc",
];

static CANCEL: LazyLock<watch::Sender<bool>> = LazyLock::new(|| watch::channel(false).0);
static RUNNING: Mutex<()> = Mutex::const_new(());

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct AppleNotesProgress {
    pub done: u32,
    pub total: u32,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize, specta::Type)]
pub struct AppleNotesImport {
    pub imported: u32,
    /// Imported by an earlier run.
    pub already: u32,
    pub locked: u32,
    /// Left in Notes' folder of deleted notes.
    pub deleted: u32,
    /// Names of the notes, or whole folders, that could not be read or written.
    pub failed: Vec<String>,
    /// Names of the notes imported without some of their attachments.
    pub incomplete: Vec<String>,
    pub cancelled: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum ScriptError {
    /// The user, or a company's policy, does not let Orbit control Notes.
    Refused,
    Failed(String),
}

/// The only part that needs a Mac: runs the script with `args` and gives what it returned.
trait NotesScript {
    fn run(&self, args: &[&str]) -> impl Future<Output = Result<String, ScriptError>> + Send;
}

struct Osascript;

impl NotesScript for Osascript {
    async fn run(&self, args: &[&str]) -> Result<String, ScriptError> {
        // Dropped when the user cancels: the script is stopped with it.
        let output = tokio::process::Command::new("/usr/bin/osascript")
            .args(["-l", "AppleScript", "-e", SCRIPT])
            .args(args)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output()
            .await
            .map_err(|error| ScriptError::Failed(error.to_string()))?;
        if output.status.success() {
            return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
        }
        Err(script_error(&String::from_utf8_lossy(&output.stderr)))
    }
}

/// osascript ends its message with the error's number, whatever the language.
fn script_error(stderr: &str) -> ScriptError {
    if stderr.contains("-1743") {
        ScriptError::Refused
    } else {
        ScriptError::Failed(stderr.trim().to_owned())
    }
}

#[derive(Debug, PartialEq, Eq)]
struct NotesFolder {
    id: String,
    parent: String,
    name: String,
    /// `(id, name)`; `None` when Notes would not list them.
    notes: Option<Vec<(String, String)>>,
}

fn parse_folders(output: &str) -> Vec<NotesFolder> {
    output
        .trim_end_matches('\n')
        .split(RECORD)
        .filter_map(|record| {
            let mut fields = record.split(FIELD);
            let kind = fields.next()?;
            let (id, parent, name) = (fields.next()?, fields.next()?, fields.next()?);
            let notes = (kind == "folder").then(|| {
                let items = |field: Option<&str>| -> Vec<String> {
                    field
                        .filter(|field| !field.is_empty())
                        .map(|field| field.split(ITEM).map(str::to_owned).collect())
                        .unwrap_or_default()
                };
                let ids = items(fields.next());
                let mut names = items(fields.next());
                // A note added between the two lists: names would go to the wrong notes.
                if names.len() != ids.len() {
                    names = vec![String::new(); ids.len()];
                }
                ids.into_iter().zip(names).collect()
            });
            Some(NotesFolder {
                id: id.to_owned(),
                parent: parent.to_owned(),
                name: name.to_owned(),
                notes,
            })
        })
        .collect()
}

#[derive(Debug, PartialEq, Eq)]
struct AppleNote {
    name: String,
    /// Local times, `2019-03-02T10:00:00`.
    created: String,
    modified: String,
    /// `(name, web address)`; only link previews have an address.
    attachments: Vec<(String, String)>,
    body: String,
}

#[derive(Debug, PartialEq, Eq)]
enum ReadNote {
    Note(AppleNote),
    Locked,
    /// Not an answer of the script, or a note without any content.
    Unreadable,
}

fn parse_note(output: &str) -> ReadNote {
    let output = output.strip_suffix('\n').unwrap_or(output);
    if output == "locked" {
        return ReadNote::Locked;
    }
    let mut fields = output.splitn(6, FIELD);
    let (Some("note"), Some(name), Some(created), Some(modified), Some(attachments), Some(body)) = (
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
    ) else {
        return ReadNote::Unreadable;
    };
    let attachments: Vec<(String, String)> = attachments
        .split(RECORD)
        .filter_map(|attachment| attachment.split_once(ITEM))
        .map(|(name, url)| (name.to_owned(), url.to_owned()))
        .collect();
    // Some macOS versions say a locked note is not, and give no text.
    if body.trim().is_empty() && attachments.is_empty() {
        return ReadNote::Unreadable;
    }
    ReadNote::Note(AppleNote {
        name: name.to_owned(),
        created: created.to_owned(),
        modified: modified.to_owned(),
        attachments,
        body: body.to_owned(),
    })
}

fn safe_folder_name(name: &str) -> String {
    let name = safe_name(&note_file_name(name));
    if skips_folder(&name) {
        format!("_{name}")
    } else {
        name
    }
}

/// The folder's names from the top one down.
fn path_of<'a>(folder: &'a NotesFolder, by_id: &HashMap<&str, &'a NotesFolder>) -> Vec<&'a str> {
    let mut path = vec![folder.name.as_str()];
    let mut seen = HashSet::from([folder.id.as_str()]);
    let mut parent = folder.parent.as_str();
    while let Some(folder) = by_id.get(parent).filter(|_| seen.insert(parent)) {
        path.push(&folder.name);
        parent = &folder.parent;
    }
    path.reverse();
    path
}

fn holds_deleted(path: &[&str]) -> bool {
    path.first().is_some_and(|top| {
        let top = top.trim().to_lowercase();
        DELETED_FOLDERS
            .iter()
            .any(|name| name.to_lowercase() == top)
    })
}

fn local_time(text: &str) -> Option<SystemTime> {
    chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S")
        .ok()?
        .and_local_timezone(chrono::Local)
        .earliest()
        .map(SystemTime::from)
}

/// The bytes and extension of a picture inside the HTML (`data:image/png;base64,…`).
fn inline_picture(src: &str) -> Option<(Vec<u8>, &'static str)> {
    let (kind, data) = src.strip_prefix("data:image/")?.split_once(";base64,")?;
    let extension = match kind.to_ascii_lowercase().as_str() {
        "png" => "png",
        "jpeg" | "jpg" => "jpg",
        "gif" => "gif",
        "webp" => "webp",
        "heic" => "heic",
        "heif" => "heif",
        "tiff" => "tiff",
        "bmp" => "bmp",
        _ => return None,
    };
    let data: String = data.split_ascii_whitespace().collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .ok()?;
    Some((bytes, extension))
}

#[cfg(target_os = "macos")]
fn with_created(times: FileTimes, created: SystemTime) -> FileTimes {
    std::os::macos::fs::FileTimesExt::set_created(times, created)
}

#[cfg(not(target_os = "macos"))]
fn with_created(times: FileTimes, _created: SystemTime) -> FileTimes {
    times
}

/// Writes one note as a new file in `root/folder`, its pictures first. Returns whether some of
/// its attachments stayed behind.
fn write_note(root: &Path, folder: &Path, doc: Uuid, note: &AppleNote) -> io::Result<bool> {
    let folder = resolve_inside(root, &root.join(folder))?;
    fs::create_dir_all(&folder)?;
    let attachments = resolve_inside(root, &folder.join(ATTACHMENTS_DIR))?;
    let title = safe_name(&note_file_name(&note.name));
    let mut stored = Vec::new();
    let mut failure = None;
    let converted = html_to_markdown(
        &note.body,
        Some(note.name.trim()).filter(|name| *name == title),
        &mut |src| {
            let (bytes, extension) = inline_picture(src)?;
            match store_attachment_bytes(&bytes, &format!("image.{extension}"), &attachments) {
                Ok(link) => {
                    stored.push(link.clone());
                    Some(link)
                }
                Err(AttachmentError::Io(error)) => {
                    failure = Some(error);
                    None
                }
                Err(AttachmentError::TooLarge | AttachmentError::NotAFile) => None,
            }
        },
    );
    let written = match failure {
        Some(error) => Err(error),
        None => write_file(&folder, &title, doc, note, converted),
    };
    if written.is_err() {
        for link in &stored {
            if let Some(Err(error)) = attachment_file(&attachments, link).map(fs::remove_file) {
                tracing::warn!(%error, "picture of a note not imported left behind");
            }
        }
    }
    written
}

fn write_file(
    folder: &Path,
    title: &str,
    doc: Uuid,
    note: &AppleNote,
    converted: HtmlNote,
) -> io::Result<bool> {
    let mut body = converted.markdown;
    let mut files = 0;
    for (name, url) in &note.attachments {
        if url.is_empty() {
            files += 1;
        } else if !note.body.contains(url.as_str()) {
            let text = if name.trim().is_empty() { url } else { name };
            if let Some(link) = markdown_link(text, url).filter(|link| !body.contains(link)) {
                let gap = if body.is_empty() { "" } else { "\n\n" };
                body.push_str(&format!("{gap}{link}"));
            }
        }
    }
    body.push('\n');
    let created = local_time(&note.created);
    let front_matter = match created {
        Some(_) => format!("---\ncreated: {}\n---\n", note.created),
        None => String::new(),
    };
    let file = write_new_note(folder, title, doc, &front_matter, &body)?;
    if let Some(modified) = local_time(&note.modified) {
        let mut times = FileTimes::new().set_modified(modified);
        if let Some(created) = created {
            times = with_created(times, created);
        }
        let dated = File::options()
            .write(true)
            .open(folder.join(&file.rel_path))
            .and_then(|file| file.set_times(times));
        if let Err(error) = dated {
            tracing::warn!(%error, "an imported note keeps today's date");
        }
    }
    Ok(converted.lost_pictures > 0 || files > converted.pictures)
}

/// `work`, or `None` as soon as the user cancels.
async fn unless_cancelled<T>(
    cancel: &mut watch::Receiver<bool>,
    work: impl Future<Output = T>,
) -> Option<T> {
    let cancelled = async {
        // Only fails once the sender is gone, and it is a static.
        let _ = cancel.wait_for(|cancelled| *cancelled).await;
    };
    tokio::select! {
        biased;
        () = cancelled => None,
        done = work => Some(done),
    }
}

fn refused() -> CommandError {
    CommandError::invalid(
        "Orbit isn't allowed to read Apple Notes. In System Settings › Privacy & Security › Automation, turn on Notes under Orbit, then try again.",
    )
}

struct Waiting {
    id: String,
    name: String,
    folder: PathBuf,
}

async fn import(
    script: &impl NotesScript,
    store: &Store,
    root: &Path,
    mut cancel: watch::Receiver<bool>,
    progress: impl Fn(u32, u32),
) -> Result<AppleNotesImport, CommandError> {
    let mut result = AppleNotesImport::default();
    let listed = match unless_cancelled(&mut cancel, script.run(&["list"])).await {
        Some(Ok(output)) => output,
        Some(Err(ScriptError::Refused)) => return Err(refused()),
        Some(Err(ScriptError::Failed(error))) => {
            tracing::warn!(%error, "Apple Notes not listed");
            return Err(CommandError::invalid(
                "Apple Notes didn't answer. Open it, then try again.",
            ));
        }
        None => {
            result.cancelled = true;
            return Ok(result);
        }
    };
    let folders = parse_folders(&listed);
    let by_id: HashMap<&str, &NotesFolder> = folders
        .iter()
        .map(|folder| (folder.id.as_str(), folder))
        .collect();
    let imported = store.apple_notes().imported().await?;
    let mut seen = HashSet::new();
    let mut waiting = Vec::new();
    for folder in &folders {
        let path = path_of(folder, &by_id);
        let deleted = holds_deleted(&path);
        let Some(notes) = &folder.notes else {
            if !deleted {
                result.failed.push(path.join("/"));
            }
            continue;
        };
        let place: PathBuf = std::iter::once(FOLDER.to_owned())
            .chain(path.iter().map(|name| safe_folder_name(name)))
            .collect();
        for (id, name) in notes {
            if deleted {
                result.deleted += 1;
            } else if !seen.insert(id.as_str()) {
            } else if imported.contains(id) {
                result.already += 1;
            } else {
                waiting.push(Waiting {
                    id: id.clone(),
                    name: name.clone(),
                    folder: place.clone(),
                });
            }
        }
    }

    let total = u32::try_from(waiting.len()).unwrap_or(u32::MAX);
    for (done, note) in (0..).zip(waiting) {
        progress(done, total);
        // shortcut: one osascript per note, about a tenth of a second each: one that hangs or
        // crashes costs only its note. Read several per run if thousands of notes feel slow.
        let read = unless_cancelled(&mut cancel, script.run(&["read", &note.id])).await;
        let read = match read {
            None => {
                result.cancelled = true;
                return Ok(result);
            }
            Some(Err(ScriptError::Refused)) => return Err(refused()),
            Some(Err(ScriptError::Failed(error))) => {
                tracing::warn!(%error, "Apple note not read");
                ReadNote::Unreadable
            }
            Some(Ok(output)) => parse_note(&output),
        };
        match read {
            ReadNote::Locked => result.locked += 1,
            ReadNote::Unreadable => result.failed.push(note.name),
            ReadNote::Note(read) => {
                let name = read.name.clone();
                match keep(store, root, note, read).await {
                    Ok(complete) => {
                        result.imported += 1;
                        if !complete {
                            result.incomplete.push(name);
                        }
                    }
                    Err(error) => {
                        tracing::warn!(?error, "Apple note not written");
                        result.failed.push(name);
                    }
                }
            }
        }
    }
    progress(total, total);
    Ok(result)
}

/// Writes the note's file, then remembers it was imported. Returns whether it is complete.
async fn keep(
    store: &Store,
    root: &Path,
    note: Waiting,
    read: AppleNote,
) -> Result<bool, CommandError> {
    let doc = store.apple_notes().doc_for(&note.id).await?;
    // Already a doc: an import was cut short between the file and the line below.
    let complete = if store.blocks().get(doc).await?.is_some() {
        true
    } else {
        let root = root.to_path_buf();
        !tokio::task::spawn_blocking(move || write_note(&root, &note.folder, doc, &read))
            .await
            .map_err(CommandError::internal)??
    };
    store.apple_notes().mark_imported(&note.id).await?;
    Ok(complete)
}

async fn notes_folder(store: &Store) -> Result<Vault, CommandError> {
    let notes = store
        .vaults()
        .notes_folder()
        .await?
        .ok_or_else(|| CommandError::invalid("Choose a notes folder first."))?;
    if crate::notes::is_available(notes.id) {
        Ok(notes)
    } else {
        Err(CommandError::invalid(
            "The notes folder isn't available right now.",
        ))
    }
}

/// Brings the Mac's Apple Notes in as Markdown files; progress comes as `apple-notes-import`
/// events. Notes already imported are skipped, whatever became of their file.
#[tauri::command]
#[specta::specta]
pub async fn import_apple_notes(
    app: AppHandle,
    store: State<'_, Store>,
) -> Result<AppleNotesImport, CommandError> {
    if !cfg!(target_os = "macos") {
        return Err(CommandError::invalid(
            "Apple Notes can only be imported on a Mac.",
        ));
    }
    let _running = RUNNING
        .try_lock()
        .map_err(|_| CommandError::invalid("Apple Notes are already being imported."))?;
    let notes = notes_folder(&store).await?;
    CANCEL.send_replace(false);
    let result = import(
        &Osascript,
        &store,
        Path::new(&notes.path),
        CANCEL.subscribe(),
        |done, total| {
            if let Err(error) = app.emit(PROGRESS_EVENT, AppleNotesProgress { done, total }) {
                tracing::warn!(%error, "Apple Notes progress not delivered");
            }
        },
    )
    .await;
    crate::vaults::resync(&app, &store, &notes).await;
    result
}

/// Stops the import; what is already written stays, and the next import goes on from there.
#[tauri::command]
#[specta::specta]
pub fn cancel_apple_notes_import() {
    CANCEL.send_replace(true);
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use super::*;

    /// Answers as the script does: `list` with `folders`, `read <id>` with the note's answer.
    struct FakeScript {
        folders: String,
        notes: HashMap<&'static str, Result<String, &'static str>>,
        reads: AtomicU32,
    }

    impl NotesScript for FakeScript {
        async fn run(&self, args: &[&str]) -> Result<String, ScriptError> {
            match args {
                ["list"] => Ok(format!("{}\n", self.folders)),
                ["read", id] => {
                    self.reads.fetch_add(1, Ordering::SeqCst);
                    match self.notes.get(id) {
                        Some(Ok(note)) => Ok(format!("{note}\n")),
                        Some(Err(stderr)) => Err(script_error(stderr)),
                        None => Err(script_error("execution error: Can’t get note id. (-1728)")),
                    }
                }
                _ => panic!("unknown arguments {args:?}"),
            }
        }
    }

    fn folder(id: &str, parent: &str, name: &str, notes: &[(&str, &str)]) -> String {
        let column = |pick: fn(&(&str, &str)) -> String| {
            notes
                .iter()
                .map(pick)
                .collect::<Vec<_>>()
                .join(&ITEM.to_string())
        };
        [
            "folder",
            id,
            parent,
            name,
            &column(|note| note.0.to_owned()),
            &column(|note| note.1.to_owned()),
        ]
        .join(&FIELD.to_string())
    }

    fn note(name: &str, attachments: &str, body: &str) -> Result<String, &'static str> {
        Ok([
            "note",
            name,
            "2019-03-02T10:00:00",
            "2020-07-14T18:30:05",
            attachments,
            body,
        ]
        .join(&FIELD.to_string()))
    }

    fn fake(
        folders: &[String],
        notes: Vec<(&'static str, Result<String, &'static str>)>,
    ) -> FakeScript {
        FakeScript {
            folders: folders.join(&RECORD.to_string()),
            notes: notes.into_iter().collect(),
            reads: AtomicU32::new(0),
        }
    }

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-apple-notes-{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn run(
        script: &FakeScript,
        store: &Store,
        root: &Path,
    ) -> Result<AppleNotesImport, CommandError> {
        let (_sender, cancel) = watch::channel(false);
        import(script, store, root, cancel, |_, _| {}).await
    }

    #[tokio::test]
    async fn notes_become_files_once_and_a_bad_one_stops_nothing() {
        let root = temp_dir();
        let store = Store::in_memory().await.unwrap();
        let mut script = fake(
            &[
                folder(
                    "f1",
                    "",
                    "Notes",
                    &[
                        ("n1", "Plan"),
                        ("n2", "Plan"),
                        ("n3", "Broken"),
                        ("n4", "Bank"),
                    ],
                ),
                folder("f2", "f1", "../a:b", &[("n5", ""), ("n1", "Plan")]),
                folder("f3", "", "Suppressions récentes", &[("n6", "Old")]),
                ["unread", "f4", "", "Shared"].join(&FIELD.to_string()),
            ],
            vec![
                (
                    "n1",
                    note("Plan", "", "<div><h1>Plan</h1></div><div>One</div>"),
                ),
                ("n2", note("Plan", "", "<div>Two</div>")),
                (
                    "n3",
                    Err("execution error: Notes got an error: AppleEvent timed out. (-1712)"),
                ),
                ("n4", Ok("locked".into())),
                (
                    "n5",
                    note(
                        "",
                        &format!(
                            "photo{ITEM}{RECORD}scan.pdf{ITEM}{RECORD}Map{ITEM}https://e.com/m"
                        ),
                        "<div><img src=\"data:image/png;base64,UE5H\"></div>",
                    ),
                ),
            ],
        );

        let result = run(&script, &store, &root).await.unwrap();
        assert_eq!(
            result,
            AppleNotesImport {
                imported: 3,
                locked: 1,
                deleted: 1,
                failed: vec!["Shared".into(), "Broken".into()],
                incomplete: vec![String::new()],
                ..Default::default()
            }
        );
        let notes = root.join("Apple Notes/Notes");
        let plan = fs::read_to_string(notes.join("Plan.md")).unwrap();
        assert!(plan.starts_with("---\norbit-id: "), "{plan}");
        assert!(
            plan.ends_with("created: 2019-03-02T10:00:00\n---\n\nOne\n"),
            "{plan}"
        );
        assert_eq!(
            fs::metadata(notes.join("Plan.md"))
                .unwrap()
                .modified()
                .unwrap(),
            local_time("2020-07-14T18:30:05").unwrap()
        );
        assert!(fs::read_to_string(notes.join("Plan 2.md"))
            .unwrap()
            .ends_with("\nTwo\n"));
        let inner = notes.join("-a-b");
        let untitled = fs::read_to_string(inner.join("Untitled.md")).unwrap();
        assert!(
            untitled.ends_with("-image.png)\n\n[Map](https://e.com/m)\n"),
            "{untitled}"
        );
        let picture = fs::read_dir(inner.join("attachments"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap();
        assert_eq!(fs::read(picture.path()).unwrap(), b"PNG");

        // Again, with one note moved, one deleted, and the broken one readable.
        fs::rename(notes.join("Plan.md"), root.join("Moved.md")).unwrap();
        fs::remove_file(notes.join("Plan 2.md")).unwrap();
        script
            .notes
            .insert("n3", note("Broken", "", "<div>Fixed</div>"));
        script.reads = AtomicU32::new(0);
        let again = run(&script, &store, &root).await.unwrap();
        assert_eq!((again.imported, again.already, again.locked), (1, 3, 1));
        assert_eq!(script.reads.load(Ordering::SeqCst), 2);
        assert!(notes.join("Broken.md").exists());
        assert!(!notes.join("Plan.md").exists() && !notes.join("Plan 2.md").exists());
        fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn an_import_cut_short_finds_its_file_again() {
        let root = temp_dir();
        let store = Store::in_memory().await.unwrap();
        let script = fake(
            &[folder("f1", "", "Notes", &[("n1", "Plan")])],
            vec![("n1", note("Plan", "", "<div>One</div>"))],
        );
        // The file was written, and Orbit stopped before remembering it.
        let doc = store.apple_notes().doc_for("n1").await.unwrap();
        let ReadNote::Note(read) = parse_note(script.notes["n1"].as_ref().unwrap()) else {
            panic!("not a note");
        };
        write_note(&root, Path::new("Apple Notes/Notes"), doc, &read).unwrap();

        assert_eq!(run(&script, &store, &root).await.unwrap().imported, 1);
        let files = fs::read_dir(root.join("Apple Notes/Notes"))
            .unwrap()
            .count();
        assert_eq!(files, 1);
        fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn a_file_of_the_user_is_never_overwritten() {
        let root = temp_dir();
        let store = Store::in_memory().await.unwrap();
        let folder_path = root.join("Apple Notes/Notes");
        fs::create_dir_all(&folder_path).unwrap();
        fs::write(folder_path.join("Plan.md"), "mine").unwrap();
        let script = fake(
            &[folder("f1", "", "Notes", &[("n1", "Plan")])],
            vec![("n1", note("Plan", "", "<div>One</div>"))],
        );
        run(&script, &store, &root).await.unwrap();
        assert_eq!(
            fs::read_to_string(folder_path.join("Plan.md")).unwrap(),
            "mine"
        );
        assert!(folder_path.join("Plan 2.md").exists());
        fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn a_refusal_says_where_to_allow_it() {
        let root = temp_dir();
        let store = Store::in_memory().await.unwrap();
        let script = fake(
            &[folder("f1", "", "Notes", &[("n1", "Plan")])],
            vec![(
                "n1",
                Err("0:1: execution error: Not authorized to send Apple events to Notes. (-1743)"),
            )],
        );
        let Err(CommandError::Invalid { message }) = run(&script, &store, &root).await else {
            panic!("the refusal was not reported");
        };
        assert!(message.contains("Automation"), "{message}");
        fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn cancelling_stops_a_script_that_never_answers() {
        struct Stuck;
        impl NotesScript for Stuck {
            async fn run(&self, _: &[&str]) -> Result<String, ScriptError> {
                std::future::pending().await
            }
        }
        let store = Store::in_memory().await.unwrap();
        let (sender, cancel) = watch::channel(false);
        let (result, ()) = tokio::join!(
            import(&Stuck, &store, Path::new("/nowhere"), cancel, |_, _| {}),
            async {
                sender.send_replace(true);
            }
        );
        assert!(result.unwrap().cancelled);
    }

    #[test]
    fn folders_keep_their_place_and_deleted_notes_are_known_in_any_language() {
        let output = [
            folder("a", "b", "Inner", &[]),
            folder("b", "a", "Loop", &[("n1", "One"), ("n2", "Two")]),
            // Two ids, one name: the folder changed between the two lists.
            [
                "folder",
                "c",
                "gone",
                "Top",
                &format!("n3{ITEM}n4"),
                "Three",
            ]
            .join(&FIELD.to_string()),
        ]
        .join(&RECORD.to_string());
        let folders = parse_folders(&output);
        let by_id = folders.iter().map(|f| (f.id.as_str(), f)).collect();
        assert_eq!(folders[0].notes, Some(vec![]));
        assert_eq!(path_of(&folders[0], &by_id), ["Loop", "Inner"]);
        assert_eq!(path_of(&folders[2], &by_id), ["Top"]);
        assert_eq!(
            folders[2].notes,
            Some(vec![
                ("n3".into(), String::new()),
                ("n4".into(), String::new())
            ])
        );
        assert!(parse_folders("\n").is_empty());

        assert!(holds_deleted(&["Zuletzt gelöscht", "Inner"]));
        assert!(!holds_deleted(&["Work", "Recently Deleted"]));
    }

    #[test]
    fn odd_answers_and_pictures_are_refused() {
        assert_eq!(parse_note("something else"), ReadNote::Unreadable);
        assert_eq!(
            parse_note(&note("Locked?", "", "").unwrap()),
            ReadNote::Unreadable
        );
        assert!(inline_picture("data:image/svg+xml;base64,AAAA").is_none());
        assert!(inline_picture("https://e.com/a.png").is_none());
        assert_eq!(
            inline_picture("data:image/jpeg;base64,UE5\nH"),
            Some((b"PNG".to_vec(), "jpg"))
        );
        assert_eq!(safe_folder_name("node_modules"), "_node_modules");
        assert_eq!(safe_folder_name("CON"), "_CON");
        assert_eq!(safe_folder_name(" .. "), "Untitled");
    }
}
