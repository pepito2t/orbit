use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

/// Body of a doc or task description.
///
/// Orbit docs keep a Loro `snapshot` (the CRDT, source of truth) plus a Markdown copy for search
/// and export. Vault docs have no snapshot: their `.md` file is the source of truth (ADR 0007).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocContent {
    pub block_id: Uuid,
    pub snapshot: Option<Vec<u8>>,
    pub markdown: String,
    pub updated_at: OffsetDateTime,
}

/// A folder of Markdown files mounted as docs (Obsidian, ZenNotes…).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Vault {
    pub id: Uuid,
    pub path: String,
    pub name: String,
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
