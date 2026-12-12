import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import type { DiffView, LineView } from "../bindings";
import { t } from "../i18n";
import { smallButton } from "../ui/inputs";
import { splitRows } from "./diff-split";
import { pairedSegments } from "./word-diff";

const SPLIT_KEY = "orbit.git.diff-split";
/** Past this many lines a diff starts folded: rendering it all would stall the view. */
const FOLD_LINES = 400;

const [split, setSplitSignal] = createSignal(readSplit());

function readSplit(): boolean {
  try {
    return localStorage.getItem(SPLIT_KEY) === "on";
  } catch {
    return false;
  }
}

function setSplit(on: boolean): void {
  setSplitSignal(on);
  try {
    localStorage.setItem(SPLIT_KEY, on ? "on" : "off");
  } catch (failure) {
    console.warn("cannot save the diff layout", failure);
  }
}

/** One line of the diff, addressed by hunk and index within the hunk. */
export interface LineRef {
  hunk: number;
  line: number;
}

const rowTint: Record<string, string> = {
  added: "bg-diff-added/[0.06]",
  removed: "bg-danger/[0.06]",
};
// A thin bar in the gutter marks the change; the row itself stays barely tinted.
const gutterTint: Record<string, string> = {
  added: "shadow-[inset_-2px_0_0_var(--diff-added)]",
  removed: "shadow-[inset_-2px_0_0_var(--danger)]",
};
const wordTint: Record<string, string> = { added: "bg-diff-added/20", removed: "bg-danger/20" };
const textTone: Record<string, string> = { no_newline: "italic text-muted" };
const sign: Record<string, string> = { added: "+", removed: "−", context: "", no_newline: "" };
const gutter = "w-10 shrink-0 select-none pr-2 text-right text-muted/60";

const countChanges = (diff: DiffView, kind: string) =>
  diff.hunks.reduce((sum, hunk) => sum + hunk.lines.filter((line) => line.kind === kind).length, 0);

const key = (ref: LineRef) => `${ref.hunk}:${ref.line}`;

/**
 * A diff to read: a click or `j`/`k` moves the cursor, `J`/`K` jump between hunks, `Esc` goes back.
 * With `onApply`, a click or `v` selects lines and each hunk's button (or `s` / `u`) stages them,
 * or the whole hunk; without, shift-click or `v` opens a range of lines, reported through `onCursor`.
 */
export function GitDiff(props: {
  diff: DiffView | null;
  /** Shown from the index: `u` unstages; otherwise `s` stages. */
  staged: boolean;
  onApply?: (hunk: number, lines: number[], stage: boolean) => void;
  onLeave?: () => void;
  label: string;
  /** Old and new line numbers in a gutter; on unless `false`. */
  numbers?: boolean;
  /** What to show under a line (comments on it). */
  below?: (line: LineView) => JSX.Element;
  /** The line under the cursor, and where the range started (`v`), if one is open. */
  onCursor?: (line: LineView | null, rangeStart: LineView | null) => void;
}): JSX.Element {
  let root: HTMLElement | undefined;
  const [cursor, setCursor] = createSignal<LineRef>({ hunk: 0, line: 0 });
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = createSignal<LineRef | null>(null);
  const [unfolded, setUnfolded] = createSignal(false);
  createEffect(() => {
    props.diff;
    setCursor({ hunk: 0, line: 0 });
    setSelected(new Set<string>());
    setAnchor(null);
    setUnfolded(false);
  });
  const lineCount = () =>
    (props.diff?.hunks ?? []).reduce((sum, hunk) => sum + hunk.lines.length, 0);
  const folded = () => lineCount() > FOLD_LINES && !unfolded();
  const segments = createMemo(() =>
    (props.diff?.hunks ?? []).map((hunk) => pairedSegments(hunk.lines)),
  );
  const lineAt = (ref: LineRef | null) =>
    ref ? (props.diff?.hunks[ref.hunk]?.lines[ref.line] ?? null) : null;
  createEffect(
    on([cursor, anchor, () => props.diff], ([current, start]) =>
      props.onCursor?.(lineAt(current), lineAt(start)),
    ),
  );
  const inRange = (ref: LineRef) => {
    const start = anchor();
    const end = cursor();
    if (!start || start.hunk !== ref.hunk || end.hunk !== ref.hunk) return false;
    return ref.line >= Math.min(start.line, end.line) && ref.line <= Math.max(start.line, end.line);
  };

  const flat = (): LineRef[] =>
    (props.diff?.hunks ?? []).flatMap((hunk, h) =>
      hunk.lines.map((_, l) => ({ hunk: h, line: l })),
    );
  const goTo = (next: LineRef | undefined) => {
    if (!next) return;
    if (anchor()?.hunk !== next.hunk) setAnchor(null);
    setCursor(next);
    root?.querySelector(`[data-line="${key(next)}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const move = (step: number) => {
    const lines = flat();
    const at = lines.findIndex((ref) => key(ref) === key(cursor()));
    goTo(lines[Math.min(lines.length - 1, Math.max(0, at + step))]);
  };
  const jump = (step: number) => {
    const count = props.diff?.hunks.length ?? 0;
    const hunk = Math.min(count - 1, Math.max(0, cursor().hunk + step));
    if (hunk >= 0) goTo({ hunk, line: 0 });
  };
  const isChange = (ref: LineRef) => {
    const kind = lineAt(ref)?.kind;
    return kind === "added" || kind === "removed";
  };
  const apply = (stage: boolean, hunk = cursor().hunk) => {
    const chosen = [...selected()]
      .map((entry) => entry.split(":").map(Number))
      .filter(([h]) => h === hunk)
      .map(([, line]) => line ?? 0);
    const lines =
      chosen.length > 0
        ? chosen
        : (props.diff?.hunks[hunk]?.lines ?? [])
            .map((_, index) => index)
            .filter((index) => isChange({ hunk, line: index }));
    props.onApply?.(hunk, lines, stage);
  };
  const toggleLine = () => {
    if (!isChange(cursor())) return;
    const next = new Set(selected());
    const id = key(cursor());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const onLineClick = (ref: LineRef, extend: boolean) => {
    if (props.onApply) {
      setCursor(ref);
      toggleLine();
    } else {
      setAnchor(extend && cursor().hunk === ref.hunk ? cursor() : null);
      setCursor(ref);
    }
    root?.focus({ preventScroll: true });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("textarea, input")) return;
    const handlers: Record<string, () => void> = {
      j: () => move(1),
      ArrowDown: () => move(1),
      k: () => move(-1),
      ArrowUp: () => move(-1),
      J: () => jump(1),
      K: () => jump(-1),
      v: () => (props.onApply ? toggleLine() : setAnchor(anchor() ? null : cursor())),
      Escape: () => (anchor() ? setAnchor(null) : props.onLeave?.()),
    };
    if (props.onApply) {
      handlers.s = () => !props.staged && apply(true);
      handlers.u = () => props.staged && apply(false);
    }
    const handler = handlers[event.key];
    if (handler) {
      event.preventDefault();
      event.stopPropagation();
      handler();
    }
  };

  return (
    <section
      ref={root}
      aria-label={props.label}
      tabIndex={-1}
      data-git-diff
      onKeyDown={onKeyDown}
      class="group h-full overflow-auto font-mono text-xs leading-5 text-text outline-none"
    >
      <Show
        when={props.diff}
        fallback={<p class="p-6 font-sans text-sm text-muted">{t("Pick a file.")}</p>}
      >
        {(diff) => (
          <Show
            when={!diff().binary}
            fallback={<p class="p-6 font-sans text-sm text-muted">{t("Binary file.")}</p>}
          >
            <header class="flex items-center gap-3 bg-elev-1 px-3 py-1.5">
              <span class="min-w-0 truncate font-sans font-medium text-text">
                <Show when={diff().old_path}>{(old) => `${old()} → `}</Show>
                {diff().path}
              </span>
              <span class="shrink-0 text-diff-added">+{countChanges(diff(), "added")}</span>
              <span class="-ml-1.5 shrink-0 text-danger">−{countChanges(diff(), "removed")}</span>
              <fieldset
                aria-label={t("Diff layout")}
                class="ml-auto flex shrink-0 gap-px rounded-md border border-border p-px font-sans"
              >
                <For each={[false, true]}>
                  {(side) => (
                    <button
                      type="button"
                      aria-pressed={split() === side}
                      title={
                        side
                          ? t("Old version left, new version right")
                          : t("Old and new lines in one column")
                      }
                      onClick={() => setSplit(side)}
                      class="h-5 rounded px-1.5 text-muted hover:text-text aria-pressed:bg-selected aria-pressed:text-text"
                    >
                      {side ? t("Split") : t("Unified")}
                    </button>
                  )}
                </For>
              </fieldset>
            </header>
            <Show when={diff().hunks.length === 0}>
              <p class="p-6 font-sans text-sm text-muted">{t("No content changes.")}</p>
            </Show>
            <Show when={folded()}>
              <div class="flex flex-col items-start gap-2 p-6 font-sans text-sm text-muted">
                <p>{t("Large diff · {count} lines", { count: lineCount() })}</p>
                <button type="button" onClick={() => setUnfolded(true)} class={smallButton}>
                  {t("Show diff")}
                </button>
              </div>
            </Show>
            <For each={folded() ? [] : diff().hunks}>
              {(hunk, h) => (
                <section>
                  <header class="sticky top-0 z-[1] flex items-center gap-2 border-b border-border/60 bg-elev-1 px-3 text-muted/80">
                    <span class="py-1">@@ {hunk.range} @@</span>
                    <span class="min-w-0 flex-1 truncate py-1 text-muted">{hunk.section}</span>
                    <Show when={props.onApply}>
                      <button
                        type="button"
                        title={
                          props.staged
                            ? t("Unstage the selected lines, or the whole hunk")
                            : t("Stage the selected lines, or the whole hunk")
                        }
                        onClick={() => apply(!props.staged, h())}
                        class={`${smallButton} h-5 shrink-0 font-sans`}
                      >
                        {props.staged ? t("Unstage") : t("Stage")}
                      </button>
                    </Show>
                  </header>
                  <Show when={split()}>
                    <For each={splitRows(hunk.lines)}>
                      {(row) => (
                        <>
                          <div class="grid grid-cols-2">
                            <For each={[row.left, row.right]}>
                              {(side, column) => (
                                <div
                                  class={`flex min-w-0 ${side && side.line.kind !== "context" ? (rowTint[side.line.kind] ?? "") : ""}`}
                                  classList={{ "border-l border-border": column() === 1 }}
                                >
                                  <span
                                    class={`${gutter} ${side ? (gutterTint[side.line.kind] ?? "") : ""}`}
                                  >
                                    {side
                                      ? column() === 0
                                        ? side.line.old_line
                                        : side.line.new_line
                                      : ""}
                                  </span>
                                  <span class="min-w-0 flex-1 whitespace-pre-wrap pr-3 wrap-anywhere">
                                    {side?.line.text ?? ""}
                                  </span>
                                </div>
                              )}
                            </For>
                          </div>
                          <For each={[...new Set([row.left?.line, row.right?.line])]}>
                            {(line) => (line ? props.below?.(line) : null)}
                          </For>
                        </>
                      )}
                    </For>
                  </Show>
                  <For each={split() ? [] : hunk.lines}>
                    {(line, l) => {
                      const ref = () => ({ hunk: h(), line: l() });
                      // The pick's tint replaces the line's own: both are backgrounds.
                      const picked = () => selected().has(key(ref())) || inRange(ref());
                      return (
                        <>
                          {/* biome-ignore lint/a11y: the diff region owns the keys; a click moves its cursor */}
                          <div
                            data-line={key(ref())}
                            onClick={(event) => onLineClick(ref(), event.shiftKey)}
                            class={`flex ${picked() ? "bg-accent/25" : (rowTint[line.kind] ?? "")}`}
                            classList={{
                              "group-focus-within:shadow-[inset_2px_0_0_var(--accent)]":
                                key(cursor()) === key(ref()),
                            }}
                          >
                            <Show when={props.numbers !== false}>
                              <span class={gutter}>
                                {line.kind === "added" || line.kind === "no_newline"
                                  ? ""
                                  : line.old_line}
                              </span>
                              <span class={`${gutter} ${gutterTint[line.kind] ?? ""}`}>
                                {line.kind === "removed" || line.kind === "no_newline"
                                  ? ""
                                  : line.new_line}
                              </span>
                            </Show>
                            <span
                              class={`w-5 shrink-0 select-none text-center ${line.kind === "added" ? "text-diff-added" : "text-danger"}`}
                            >
                              {sign[line.kind]}
                            </span>
                            <span
                              class={`min-w-0 flex-1 whitespace-pre-wrap pr-3 wrap-anywhere ${textTone[line.kind] ?? ""}`}
                            >
                              <Show when={segments()[h()]?.get(l())} fallback={line.text}>
                                {(parts) => (
                                  <For each={parts()}>
                                    {(part) =>
                                      part.changed ? (
                                        <mark
                                          class={`rounded-sm text-inherit ${wordTint[line.kind] ?? ""}`}
                                        >
                                          {part.text}
                                        </mark>
                                      ) : (
                                        part.text
                                      )
                                    }
                                  </For>
                                )}
                              </Show>
                            </span>
                          </div>
                          {props.below?.(line)}
                        </>
                      );
                    }}
                  </For>
                </section>
              )}
            </For>
          </Show>
        )}
      </Show>
    </section>
  );
}
