import { createEffect, createSignal, For, type JSX, on, Show } from "solid-js";
import type { DiffView, LineView } from "../bindings";
import { t } from "../i18n";

/** One line of the diff, addressed by hunk and index within the hunk. */
export interface LineRef {
  hunk: number;
  line: number;
}

const tone: Record<string, string> = {
  added: "bg-[#3fb27f]/15 text-text",
  removed: "bg-danger/15 text-text",
  context: "text-muted",
  no_newline: "text-muted italic",
};

const sign: Record<string, string> = { added: "+", removed: "-", context: " ", no_newline: "" };

const key = (ref: LineRef) => `${ref.hunk}:${ref.line}`;

/**
 * A diff to read from the keyboard: `j`/`k` move, `J`/`K` jump between hunks, `Esc` goes back.
 * With `onApply`, `v` selects lines, `s` stages them (or the hunk) and `u` unstages; without,
 * `v` starts a range of lines, reported with the cursor through `onCursor`.
 */
export function GitDiff(props: {
  diff: DiffView | null;
  /** Shown from the index: `u` unstages; otherwise `s` stages. */
  staged: boolean;
  onApply?: (hunk: number, lines: number[], stage: boolean) => void;
  onLeave?: () => void;
  label: string;
  /** Line numbers in a gutter. */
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
  createEffect(() => {
    props.diff;
    setCursor({ hunk: 0, line: 0 });
    setSelected(new Set<string>());
    setAnchor(null);
  });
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
  const apply = (stage: boolean) => {
    const hunk = cursor().hunk;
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
      class="h-full overflow-auto font-mono text-xs outline-none focus-visible:ring-1 focus-visible:ring-border"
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
            <For each={diff().hunks}>
              {(hunk, h) => (
                <section class="border-b border-border">
                  <header class="sticky top-0 z-[1] bg-elev-1 px-3 py-1 text-muted">
                    @@ {hunk.range} @@ {hunk.section}
                  </header>
                  <For each={hunk.lines}>
                    {(line, l) => {
                      const ref = () => ({ hunk: h(), line: l() });
                      return (
                        <>
                          <div
                            data-line={key(ref())}
                            class={`flex whitespace-pre px-3 ${tone[line.kind] ?? ""}`}
                            classList={{
                              "outline outline-1 outline-accent": key(cursor()) === key(ref()),
                              "bg-accent/25": selected().has(key(ref())) || inRange(ref()),
                            }}
                          >
                            <Show when={props.numbers}>
                              <span class="w-9 shrink-0 select-none pr-2 text-right text-muted">
                                {line.kind === "added" || line.kind === "no_newline"
                                  ? ""
                                  : line.old_line}
                              </span>
                              <span class="w-9 shrink-0 select-none pr-2 text-right text-muted">
                                {line.kind === "removed" || line.kind === "no_newline"
                                  ? ""
                                  : line.new_line}
                              </span>
                            </Show>
                            <span class="w-4 shrink-0 select-none">{sign[line.kind]}</span>
                            <span>{line.text}</span>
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
