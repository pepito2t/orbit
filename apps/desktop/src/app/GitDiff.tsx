import { createEffect, createSignal, For, type JSX, Show } from "solid-js";
import type { DiffView } from "../bindings";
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

/**
 * A diff to read and stage from the keyboard: `j`/`k` move, `v` selects the line, `s`
 * stages the selection (or the hunk), `u` unstages it, `Esc` goes back to the file list.
 */
export function GitDiff(props: {
  diff: DiffView | null;
  /** Shown from the index: `u` unstages; otherwise `s` stages. */
  staged: boolean;
  onApply?: (hunk: number, lines: number[], stage: boolean) => void;
  onLeave?: () => void;
  label: string;
}): JSX.Element {
  const [cursor, setCursor] = createSignal<LineRef>({ hunk: 0, line: 0 });
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  const key = (ref: LineRef) => `${ref.hunk}:${ref.line}`;
  createEffect(() => {
    props.diff;
    setCursor({ hunk: 0, line: 0 });
    setSelected(new Set<string>());
  });

  const flat = (): LineRef[] =>
    (props.diff?.hunks ?? []).flatMap((hunk, h) =>
      hunk.lines.map((_, l) => ({ hunk: h, line: l })),
    );
  const move = (step: number) => {
    const lines = flat();
    const at = lines.findIndex((ref) => key(ref) === key(cursor()));
    const next = lines[Math.min(lines.length - 1, Math.max(0, at + step))];
    if (next) {
      setCursor(next);
      document.querySelector(`[data-line="${key(next)}"]`)?.scrollIntoView({ block: "nearest" });
    }
  };
  const isChange = (ref: LineRef) => {
    const kind = props.diff?.hunks[ref.hunk]?.lines[ref.line]?.kind;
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

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const handlers: Record<string, () => void> = {
      j: () => move(1),
      ArrowDown: () => move(1),
      k: () => move(-1),
      ArrowUp: () => move(-1),
      v: () => {
        if (!isChange(cursor())) return;
        const next = new Set(selected());
        const id = key(cursor());
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setSelected(next);
      },
      s: () => !props.staged && apply(true),
      u: () => props.staged && apply(false),
      Escape: () => props.onLeave?.(),
    };
    const handler = handlers[event.key];
    if (handler) {
      event.preventDefault();
      event.stopPropagation();
      handler();
    }
  };

  return (
    <section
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
                  <header class="sticky top-0 bg-elev-1 px-3 py-1 text-muted">
                    @@ {hunk.range} @@ {hunk.section}
                  </header>
                  <For each={hunk.lines}>
                    {(line, l) => {
                      const ref = () => ({ hunk: h(), line: l() });
                      return (
                        <div
                          data-line={key(ref())}
                          class={`flex whitespace-pre px-3 ${tone[line.kind] ?? ""}`}
                          classList={{
                            "outline outline-1 outline-accent": key(cursor()) === key(ref()),
                            "bg-accent/25": selected().has(key(ref())),
                          }}
                        >
                          <span class="w-4 shrink-0 select-none">{sign[line.kind]}</span>
                          <span>{line.text}</span>
                        </div>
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
