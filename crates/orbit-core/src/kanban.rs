//! Boards from outside Orbit (Trello first): columns of cards, read and rearranged through
//! the [`crate::ports::KanbanSource`] port.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct KanbanBoard {
    pub id: String,
    pub name: String,
    /// The workspace (Trello organization) holding it; `None` for personal boards.
    pub workspace: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct KanbanColumn {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct KanbanLabel {
    pub name: String,
    /// The source's colour name ("green", "sky_dark"…); `None` for a colourless label.
    pub color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct KanbanMember {
    pub id: String,
    pub name: String,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct KanbanCard {
    pub id: String,
    pub column_id: String,
    pub title: String,
    /// Order inside the column, smallest first.
    pub pos: f64,
    pub url: String,
    pub labels: Vec<KanbanLabel>,
    pub members: Vec<KanbanMember>,
    /// RFC 3339.
    pub due: Option<String>,
    pub due_complete: bool,
    /// Checked and total checklist items, when the card has any.
    pub checklist: Option<(u32, u32)>,
}

/// A board's open columns in order, and their cards sorted by `pos`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct KanbanContent {
    pub columns: Vec<KanbanColumn>,
    pub cards: Vec<KanbanCard>,
}

/// Gap Trello leaves between neighbours; a card past the last one goes this far after it.
const POS_STEP: f64 = 65536.0;

/// The `pos` that puts a card at `index` among `column` (positions sorted, the moved card
/// already left out), halfway between its new neighbours.
pub fn pos_at(column: &[f64], index: usize) -> f64 {
    let index = index.min(column.len());
    let before = index.checked_sub(1).and_then(|at| column.get(at)).copied();
    let after = column.get(index).copied();
    match (before, after) {
        (Some(before), Some(after)) => (before + after) / 2.0,
        (None, Some(after)) => after / 2.0,
        (Some(before), None) => before + POS_STEP,
        (None, None) => POS_STEP,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pos_lands_between_neighbours() {
        let column = [100.0, 200.0, 400.0];
        assert_eq!(pos_at(&column, 0), 50.0);
        assert_eq!(pos_at(&column, 1), 150.0);
        assert_eq!(pos_at(&column, 2), 300.0);
        assert_eq!(pos_at(&column, 3), 400.0 + POS_STEP);
        assert_eq!(pos_at(&column, 99), 400.0 + POS_STEP);
    }

    #[test]
    fn pos_in_an_empty_column() {
        assert_eq!(pos_at(&[], 0), POS_STEP);
    }
}
