import ArrowLeft from "lucide-solid/icons/arrow-left";
import ArrowRight from "lucide-solid/icons/arrow-right";
import CirclePlay from "lucide-solid/icons/circle-play";
import Copy from "lucide-solid/icons/copy";
import ExternalLink from "lucide-solid/icons/external-link";
import { createSignal, For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { openExternal } from "./ForgeView";
import { GuideScene } from "./GuideScene";
import { GUIDES } from "./guides";

const [guideId, setGuideId] = createSignal<string | null>(null);
const [stepIndex, setStepIndex] = createSignal(0);

export function openGuide(id: string): void {
  if (!GUIDES[id]) return;
  setStepIndex(0);
  setGuideId(id);
}

export { guideId };

/** A connection walkthrough: one step at a time, ←/→ to move, Esc to leave. */
export function GuideDialog(): JSX.Element {
  const guide = () => {
    const id = guideId();
    return id ? GUIDES[id] : undefined;
  };
  const step = () => guide()?.steps[stepIndex()];
  const count = () => guide()?.steps.length ?? 0;
  const last = () => stepIndex() === count() - 1;
  const [copiedIndex, setCopiedIndex] = createSignal<number | null>(null);
  const close = () => setGuideId(null);
  const go = (to: number) => {
    setCopiedIndex(null);
    setStepIndex(Math.min(Math.max(to, 0), count() - 1));
  };
  const next = () => (last() ? close() : go(stepIndex() + 1));
  const copy = async (text: string, index: number) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIndex(index);
    } catch (failure) {
      console.warn("clipboard write failed", failure);
    }
  };

  return (
    <Dialog
      open={guide() !== undefined}
      onOpenChange={(open) => !open && close()}
      title={t(guide()?.title ?? "Guide")}
      nested
      class="max-w-3xl p-5"
    >
      <Show when={step()} keyed>
        {(current) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between steps; the buttons do the same.
          <div
            class="flex flex-col gap-5 md:flex-row"
            onKeyDown={(event) => {
              if (event.key === "ArrowRight") next();
              else if (event.key === "ArrowLeft") go(stepIndex() - 1);
              else return;
              event.preventDefault();
            }}
          >
            <div class="guide-enter h-72 shrink-0 overflow-hidden rounded-xl border border-border bg-[radial-gradient(circle_at_30%_20%,color-mix(in_srgb,var(--accent)_18%,transparent),transparent_60%)] md:w-[22rem]">
              <GuideScene scene={current.scene} />
            </div>
            <div class="guide-enter flex min-w-0 flex-1 flex-col gap-3">
              <p class="text-xs text-muted">
                {t("Step {current} of {total} · ≈ {minutes} min in total", {
                  current: stepIndex() + 1,
                  total: count(),
                  minutes: guide()?.minutes ?? 0,
                })}
              </p>
              <h3 class="text-lg font-semibold tracking-tight">{t(current.title)}</h3>
              <p class="leading-relaxed">{t(current.body)}</p>
              <Show when={current.links?.length}>
                <div class="flex flex-wrap gap-2">
                  <For each={current.links}>
                    {(link) => (
                      <button
                        type="button"
                        onClick={() => openExternal(link.url)}
                        class="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm hover:border-accent"
                      >
                        <ExternalLink size={13} /> {t(link.label)}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={current.copies?.length}>
                <table class="w-full border-collapse text-sm">
                  <tbody>
                    <For each={current.copies}>
                      {(entry, index) => (
                        <tr class="border-b border-border last:border-0">
                          <th
                            scope="row"
                            class="py-1.5 pr-3 text-left align-middle text-xs font-normal text-muted"
                          >
                            {t(entry.field)}
                          </th>
                          <td class="py-1.5 pr-2 align-middle">
                            <code class="block whitespace-pre-line break-all font-mono text-xs">
                              {entry.value}
                            </code>
                          </td>
                          <td class="w-px py-1.5 align-middle">
                            <button
                              type="button"
                              aria-label={t("Copy {field}", { field: t(entry.field) })}
                              onClick={() => void copy(entry.value, index())}
                              class="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs hover:border-accent"
                            >
                              <Copy size={12} />{" "}
                              {copiedIndex() === index() ? t("Copied") : t("Copy")}
                            </button>
                          </td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </Show>
              <div class="mt-auto flex items-center gap-3 pt-2">
                <div class="flex gap-1.5" role="tablist" aria-label={t("Steps")}>
                  <For each={guide()?.steps}>
                    {(entry, index) => (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={index() === stepIndex()}
                        aria-label={t("Step {number}: {title}", {
                          number: index() + 1,
                          title: t(entry.title),
                        })}
                        onClick={() => go(index())}
                        class="h-1.5 w-1.5 rounded-full bg-elev-2 transition-all aria-selected:w-5 aria-selected:bg-accent"
                      />
                    )}
                  </For>
                </div>
                <button
                  type="button"
                  aria-label={t("Previous step")}
                  disabled={stepIndex() === 0}
                  onClick={() => go(stepIndex() - 1)}
                  class="ml-auto flex size-8 items-center justify-center rounded-md border border-border text-muted hover:text-text disabled:opacity-40"
                >
                  <ArrowLeft size={14} />
                </button>
                <button
                  type="button"
                  autofocus
                  onClick={next}
                  class="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-sm text-accent-contrast"
                >
                  {last() ? t("Let's go") : t("Next")} <ArrowRight size={14} />
                </button>
              </div>
            </div>
          </div>
        )}
      </Show>
    </Dialog>
  );
}

/** The way into a guide: a card the first time, a small link afterwards. */
export function GuideLauncher(props: { id: string; firstTime: boolean }): JSX.Element {
  const guide = () => GUIDES[props.id];
  return (
    <Show when={guide()}>
      {(found) => (
        <Show
          when={props.firstTime}
          fallback={
            <button
              type="button"
              onClick={() => openGuide(props.id)}
              class="inline-flex w-fit items-center gap-1.5 text-xs text-accent hover:underline"
            >
              <CirclePlay size={13} /> {t("Replay the step-by-step guide")}
            </button>
          }
        >
          <button
            type="button"
            onClick={() => openGuide(props.id)}
            class="group flex items-center gap-3 rounded-lg border border-accent/40 bg-accent/5 p-3 text-left hover:border-accent"
          >
            <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-contrast transition-transform group-hover:scale-105">
              <CirclePlay size={18} />
            </span>
            <span class="flex flex-col">
              <span class="font-medium">{t("First time connecting? Follow the guide")}</span>
              <span class="text-xs text-muted">
                {t("{count} animated steps · ≈ {minutes} min", {
                  count: found().steps.length,
                  minutes: found().minutes,
                })}
              </span>
            </span>
          </button>
        </Show>
      )}
    </Show>
  );
}
