//! Where each commit sits in the branch graph, and the lines to draw between rows.

use crate::Commit;

/// One row of the graph: the commit's column, and the segments of the two half-rows:
/// lanes coming from above (`from` column → `to` column at the commit's height), and lanes
/// leaving below. Columns stay stable from row to row, so the UI can draw each row alone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GraphRow {
    pub column: usize,
    pub above: Vec<(usize, usize)>,
    pub below: Vec<(usize, usize)>,
    /// Columns in use in this row (for its width).
    pub width: usize,
}

/// Lays out commits given newest first in topological order.
pub fn lanes(commits: &[Commit]) -> Vec<GraphRow> {
    // Each lane: the commit it waits for next.
    let mut lanes: Vec<Option<String>> = Vec::new();
    let mut rows = Vec::with_capacity(commits.len());
    for commit in commits {
        let column = lanes
            .iter()
            .position(|lane| lane.as_deref() == Some(commit.id.as_str()))
            .or_else(|| lanes.iter().position(Option::is_none))
            .unwrap_or(lanes.len());
        if column == lanes.len() {
            lanes.push(None);
        }
        let mut above = Vec::new();
        for (index, lane) in lanes.iter_mut().enumerate() {
            match lane {
                Some(id) if *id == commit.id => {
                    above.push((index, column));
                    *lane = None;
                }
                Some(_) => above.push((index, index)),
                None => {}
            }
        }
        let mut below = Vec::new();
        // A lane that already waited for a parent also runs on, besides the line joining it.
        let mut opened = Vec::new();
        for (index, parent) in commit.parents.iter().enumerate() {
            let target = if index == 0 {
                opened.push(column);
                column
            } else if let Some(existing) = lanes
                .iter()
                .position(|lane| lane.as_deref() == Some(parent.as_str()))
            {
                existing
            } else {
                let free = lanes
                    .iter()
                    .position(Option::is_none)
                    .unwrap_or(lanes.len());
                if free == lanes.len() {
                    lanes.push(None);
                }
                opened.push(free);
                free
            };
            lanes[target] = Some(parent.clone());
            below.push((column, target));
        }
        for (index, lane) in lanes.iter().enumerate() {
            if lane.is_some() && !opened.contains(&index) {
                below.push((index, index));
            }
        }
        while lanes.last().is_some_and(Option::is_none) {
            lanes.pop();
        }
        let width = above
            .iter()
            .chain(&below)
            .map(|(a, b)| a.max(b) + 1)
            .max()
            .unwrap_or(1)
            .max(column + 1);
        rows.push(GraphRow {
            column,
            above,
            below,
            width,
        });
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn commit(id: &str, parents: &[&str]) -> Commit {
        Commit {
            id: id.into(),
            parents: parents.iter().map(|p| (*p).to_owned()).collect(),
            author: String::new(),
            email: String::new(),
            at: 0,
            subject: String::new(),
            refs: Vec::new(),
        }
    }

    #[test]
    fn a_merge_opens_a_lane_that_closes_at_the_fork() {
        // m merges b into a; both come from root.
        let rows = lanes(&[
            commit("m", &["a", "b"]),
            commit("b", &["root"]),
            commit("a", &["root"]),
            commit("root", &[]),
        ]);
        assert_eq!(rows[0].column, 0);
        assert_eq!(
            rows[0].below,
            vec![(0, 0), (0, 1)],
            "the merge splits into two lanes"
        );
        assert_eq!(rows[1].column, 1, "b on the second lane");
        assert_eq!(rows[2].column, 0);
        assert_eq!(
            rows[3].above,
            vec![(0, 0), (1, 0)],
            "both lanes meet at the root"
        );
        assert!(rows[3].below.is_empty());
    }

    #[test]
    fn a_lane_another_branch_merges_runs_on_without_a_gap() {
        // b, on the second lane, merged a, which the first lane already waits for.
        let rows = lanes(&[
            commit("m", &["a", "b"]),
            commit("b", &["c", "a"]),
            commit("a", &["c"]),
            commit("c", &[]),
        ]);
        assert_eq!(rows[1].column, 1);
        assert_eq!(rows[1].below, vec![(1, 1), (1, 0), (0, 0)]);
    }
}
