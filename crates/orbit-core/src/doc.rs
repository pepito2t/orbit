use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

/// Body of a doc or task description.
///
/// Orbit docs and task descriptions keep a Loro `snapshot` (the CRDT, source of truth for sync)
/// plus a Markdown copy for search and export; docs also mirror it to a file of the notes folder
/// (ADR 0026). Vault notes have no snapshot: their `.md` file is the source of truth (ADR 0007).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocContent {
    pub block_id: Uuid,
    pub snapshot: Option<Vec<u8>>,
    pub markdown: String,
    pub updated_at: OffsetDateTime,
}

/// A folder of Markdown files mounted as docs (Obsidian, ZenNotes…), or Orbit's own notes folder.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Vault {
    pub id: Uuid,
    pub path: String,
    pub name: String,
    /// Orbit's notes folder, where every new doc is a file (ADR 0026).
    pub notes: bool,
}

impl Vault {
    /// A folder on an SSH host (ADR 0070): `ssh://<host><absolute path>` → host and path.
    pub fn remote(&self) -> Option<(&str, &str)> {
        let rest = self.path.strip_prefix("ssh://")?;
        let slash = rest.find('/')?;
        Some(rest.split_at(slash))
    }
}

/// The files a vault scan picks up (ADR 0065). Markdown files are docs; the other kinds are
/// plain files the folder tree lists, a view opens and vault file sync carries whole.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum FileKind {
    Markdown,
    /// An Obsidian Bases view: YAML filters, sorts and columns over the folder's notes.
    Base,
    /// A spreadsheet.
    Csv,
}

impl FileKind {
    pub const ALL: [FileKind; 3] = [FileKind::Markdown, FileKind::Base, FileKind::Csv];
    /// Every kind but Markdown: whole files, never docs.
    pub const PLAIN: [FileKind; 2] = [FileKind::Base, FileKind::Csv];

    /// The file name extension, without its dot.
    pub fn extension(self) -> &'static str {
        match self {
            FileKind::Markdown => "md",
            FileKind::Base => "base",
            FileKind::Csv => "csv",
        }
    }

    /// The kind of a file name or path, by its exact extension (`Plan.MD` is not Markdown, as
    /// in Obsidian).
    pub fn of(path: &str) -> Option<FileKind> {
        let (stem, extension) = path.rsplit('/').next()?.rsplit_once('.')?;
        if stem.is_empty() {
            return None;
        }
        FileKind::ALL
            .into_iter()
            .find(|kind| kind.extension() == extension)
    }
}

/// Which file of which vault a doc block mirrors.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultFile {
    pub block_id: Uuid,
    pub vault_id: Uuid,
    /// Path inside the vault, always with `/` separators.
    pub rel_path: String,
    /// File modification time in Unix milliseconds, to skip unchanged files and our own writes.
    pub modified_ms: i64,
}

/// A file Orbit moved to a vault's `.trash`; date and size tell it from a later one at that path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrashedFile {
    /// Path inside `.trash`, with `/` separators on every OS.
    pub rel_path: String,
    pub modified_ms: i64,
    pub size: u64,
}

impl VaultFile {
    /// "Projets/Plan.md" → "Plan": the name `[[wikilinks]]` use.
    pub fn stem(&self) -> &str {
        let name = self.rel_path.rsplit('/').next().unwrap_or(&self.rel_path);
        name.strip_suffix(".md").unwrap_or(name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_kind_follows_the_exact_extension() {
        assert_eq!(FileKind::of("Projets/Plan.md"), Some(FileKind::Markdown));
        assert_eq!(FileKind::of("Tasks.base"), Some(FileKind::Base));
        assert_eq!(FileKind::of("a.b/Budget.csv"), Some(FileKind::Csv));
        assert_eq!(FileKind::of("Plan.MD"), None);
        assert_eq!(FileKind::of(".base"), None);
        assert_eq!(FileKind::of("Projets.md/Plan"), None);
    }

    #[test]
    fn a_vault_over_ssh_splits_into_host_and_path() {
        let vault = |path: &str| Vault {
            id: Uuid::nil(),
            path: path.into(),
            name: "n".into(),
            notes: false,
        };
        assert_eq!(
            vault("ssh://dev@box:2222/srv/notes").remote(),
            Some(("dev@box:2222", "/srv/notes"))
        );
        assert_eq!(vault("/Users/ana/Notes").remote(), None);
        assert_eq!(vault("ssh://box").remote(), None);
    }

    #[test]
    fn stem_drops_folders_and_extension() {
        let file = VaultFile {
            block_id: Uuid::now_v7(),
            vault_id: Uuid::now_v7(),
            rel_path: "Projets/Plan de lancement.md".into(),
            modified_ms: 0,
        };
        assert_eq!(file.stem(), "Plan de lancement");
    }
}
