/** A piece of a line, marked when it differs from the line it pairs with. */
export interface Segment {
  text: string;
  changed: boolean;
}

// Past this many tokens per side the comparison isn't worth its cost (minified code, data).
const MAX_TOKENS = 300;
// Below this share of common text the two lines are rewrites, and marking every word is noise.
const MIN_SIMILARITY = 0.4;

const tokenize = (text: string): string[] => text.match(/\w+|\s+|[^\w\s]/g) ?? [];

const push = (segments: Segment[], text: string, changed: boolean) => {
  const last = segments.at(-1);
  if (last && last.changed === changed) last.text += text;
  else segments.push({ text, changed });
};

/** The words that changed between a removed line and the added line that replaces it. */
export function wordDiff(
  before: string,
  after: string,
): { before: Segment[]; after: Segment[] } | null {
  const a = tokenize(before);
  const b = tokenize(after);
  if (a.length > MAX_TOKENS || b.length > MAX_TOKENS) return null;
  // Longest common subsequence of tokens from (i, j) to the end, so it can be walked forward.
  const width = b.length + 1;
  const common = new Int32Array((a.length + 1) * width);
  const lcs = (i: number, j: number) => common[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      common[i * width + j] =
        a[i] === b[j] ? lcs(i + 1, j + 1) + 1 : Math.max(lcs(i + 1, j), lcs(i, j + 1));
    }
  }
  const left: Segment[] = [];
  const right: Segment[] = [];
  let shared = 0;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const removed = a[i] ?? "";
    const added = b[j] ?? "";
    if (i < a.length && j < b.length && removed === added) {
      shared += removed.length;
      push(left, removed, false);
      push(right, added, false);
      i += 1;
      j += 1;
    } else if (j < b.length && (i === a.length || lcs(i, j + 1) >= lcs(i + 1, j))) {
      push(right, added, added.trim() !== "");
      j += 1;
    } else {
      push(left, removed, removed.trim() !== "");
      i += 1;
    }
  }
  const total = before.length + after.length;
  if (total === 0 || (2 * shared) / total < MIN_SIMILARITY) return null;
  return { before: left, after: right };
}

/**
 * In a hunk, a run of removed lines followed by as many added lines is a modification: the n-th
 * removed line pairs with the n-th added one. Runs of different lengths are rewrites, where pairing
 * by position would compare unrelated lines. Returns the segments of each paired line, by index.
 */
export function pairedSegments(
  lines: readonly { kind: string; text: string }[],
): Map<number, Segment[]> {
  const segments = new Map<number, Segment[]>();
  let index = 0;
  while (index < lines.length) {
    if (lines[index]?.kind !== "removed") {
      index += 1;
      continue;
    }
    const removedStart = index;
    while (lines[index]?.kind === "removed") index += 1;
    const addedStart = index;
    while (lines[index]?.kind === "added") index += 1;
    const pairs = addedStart - removedStart;
    if (index - addedStart !== pairs) continue;
    for (let offset = 0; offset < pairs; offset += 1) {
      const diff = wordDiff(
        lines[removedStart + offset]?.text ?? "",
        lines[addedStart + offset]?.text ?? "",
      );
      if (!diff) continue;
      segments.set(removedStart + offset, diff.before);
      segments.set(addedStart + offset, diff.after);
    }
  }
  return segments;
}
