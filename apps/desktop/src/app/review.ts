import { createSignal } from "solid-js";
import type { DraftInput_Serialize, LineInput, LineView, ReviewThreadView } from "../bindings";

/** A comment written during a review, kept on this device until the review is sent. */
export interface Draft extends DraftInput_Serialize {
  id: string;
}

/** Diffs longer than this stay folded until asked for: thousands of lines freeze the view. */
export const LARGE_DIFF_LINES = 1500;

const DRAFTS_KEY = "orbit.review.drafts";
const VIEWED_KEY = "orbit.review.viewed";

function load<T>(key: string): Record<string, T> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored)
      ? (stored as Record<string, T>)
      : {};
  } catch (failure) {
    console.warn(`cannot read ${key}`, failure);
    return {};
  }
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (failure) {
    console.warn(`cannot save ${key}`, failure);
  }
}

const [drafts, setDrafts] = createSignal<Record<string, Draft[]>>(load(DRAFTS_KEY));
const [viewed, setViewed] = createSignal<Record<string, string[]>>(load(VIEWED_KEY));

/** The drafts of a pull request (by block id). */
export const draftsOf = (pull: string): Draft[] => drafts()[pull] ?? [];

function updateDrafts(pull: string, change: (list: Draft[]) => Draft[]): void {
  const next = { ...drafts(), [pull]: change(draftsOf(pull)) };
  if (next[pull]?.length === 0) delete next[pull];
  setDrafts(next);
  save(DRAFTS_KEY, next);
}

export function addDraft(pull: string, draft: Omit<Draft, "id">): void {
  updateDrafts(pull, (list) => [...list, { ...draft, id: crypto.randomUUID() }]);
}

export function removeDraft(pull: string, id: string): void {
  updateDrafts(pull, (list) => list.filter((draft) => draft.id !== id));
}

/** Forgets the drafts the forge now has; ones written or deleted meanwhile are left as they are. */
export function dropSentDrafts(pull: string, sent: readonly string[]): void {
  updateDrafts(pull, (list) => list.filter((draft) => !sent.includes(draft.id)));
}

/** Viewed files, per pull request head: a new push shows every file again. */
export const viewedFiles = (pull: string, head: string): readonly string[] =>
  viewed()[`${pull}@${head}`] ?? [];

export function toggleViewed(pull: string, head: string, path: string): void {
  const id = `${pull}@${head}`;
  const list = viewed()[id] ?? [];
  const next = {
    ...viewed(),
    [id]: list.includes(path) ? list.filter((entry) => entry !== path) : [...list, path],
  };
  setViewed(next);
  save(VIEWED_KEY, next);
}

/** Where a thread or a draft sits: the side of the diff and the line number there. */
export const anchorKey = (side: string, line: number) => `${side}:${line}`;

/** The keys a diff line answers to: its number on each side it exists on. */
export function lineKeys(line: LineView): string[] {
  const keys: string[] = [];
  if (line.kind === "removed" || line.kind === "context")
    keys.push(anchorKey("old", line.old_line));
  if (line.kind === "added" || line.kind === "context") keys.push(anchorKey("new", line.new_line));
  return keys;
}

/** Where a draft shows: the side its last line is read on (new, unless it was removed). */
export function draftKey(draft: Pick<Draft, "end">): string {
  return draft.end.kind === "removed"
    ? anchorKey("old", draft.end.old_line)
    : anchorKey("new", draft.end.new_line);
}

/** A line the forges accept a comment on. */
export function lineInput(line: LineView | null): LineInput | null {
  if (!line || !(line.kind === "added" || line.kind === "removed" || line.kind === "context"))
    return null;
  return { kind: line.kind, old_line: line.old_line, new_line: line.new_line };
}

/** One file's threads by where they sit; outdated ones (no line any more) apart. */
export function threadsByLine(
  threads: readonly ReviewThreadView[],
  path: string,
): { byLine: Map<string, ReviewThreadView[]>; outdated: ReviewThreadView[] } {
  const byLine = new Map<string, ReviewThreadView[]>();
  const outdated: ReviewThreadView[] = [];
  for (const thread of threads) {
    if (thread.path !== path) continue;
    if (thread.line == null) {
      outdated.push(thread);
      continue;
    }
    const at = anchorKey(thread.side, thread.line);
    byLine.set(at, [...(byLine.get(at) ?? []), thread]);
  }
  return { byLine, outdated };
}

/** "12" for one line, "10–12" for a range. */
export function lineLabel(draft: Pick<Draft, "start" | "end">): string {
  const number = (line: LineInput) => (line.kind === "removed" ? line.old_line : line.new_line);
  const end = number(draft.end);
  return draft.start && number(draft.start) !== end ? `${number(draft.start)}–${end}` : `${end}`;
}
