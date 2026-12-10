import type { LineView } from "../bindings";

export interface SplitSide {
  line: LineView;
  /** Index of the line within its hunk. */
  index: number;
}

export interface SplitRow {
  left: SplitSide | null;
  right: SplitSide | null;
}

/** Side by side: each run of removals faces the additions that follow it, line by line. */
export function splitRows(lines: readonly LineView[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let removed: SplitSide[] = [];
  let added: SplitSide[] = [];
  const flush = () => {
    for (let at = 0; at < Math.max(removed.length, added.length); at += 1)
      rows.push({ left: removed[at] ?? null, right: added[at] ?? null });
    removed = [];
    added = [];
  };
  lines.forEach((line, index) => {
    if (line.kind === "removed") {
      if (added.length > 0) flush();
      removed.push({ line, index });
    } else if (line.kind === "added") {
      added.push({ line, index });
    } else if (line.kind === "context") {
      flush();
      rows.push({ left: { line, index }, right: { line, index } });
    }
  });
  flush();
  return rows;
}
