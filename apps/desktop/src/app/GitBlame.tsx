import X from "lucide-solid/icons/x";
import { createResource, For, type JSX, onMount, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { iconButton } from "../ui/inputs";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { relativeTime } from "./time-groups";

/** Who last changed each line of a file: in the work tree, or as of `commit`. Esc leaves. */
export function GitBlame(props: {
  path: string;
  file: string;
  commit?: string;
  onLeave: () => void;
}): JSX.Element {
  let section: HTMLElement | undefined;
  const [lines, { refetch }] = createResource(
    () => ({ repo: props.path, file: props.file, commit: props.commit ?? null }),
    ({ repo, file, commit }) => commands.gitBlame(repo, file, commit),
  );
  onMount(() => section?.focus());

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label={t("Blame of {path}", { path: props.file })}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        props.onLeave();
      }}
      class="flex h-full min-h-0 flex-col outline-none"
    >
      <header class="flex items-center gap-2 border-b border-border bg-elev-2 px-3 py-1 text-xs">
        <span class="truncate font-medium">{t("Blame of {path}", { path: props.file })}</span>
        <button
          type="button"
          aria-label={t("Close")}
          title={`${t("Close")} (Esc)`}
          onClick={() => props.onLeave()}
          class={`${iconButton} ml-auto size-6 shrink-0`}
        >
          <X size={13} />
        </button>
      </header>
      <div class="min-h-0 flex-1 overflow-auto font-mono text-xs">
        <Show when={lines.state === "pending"}>
          <div class="p-3">
            <SkeletonText label={t("Blame")} lines={8} />
          </div>
        </Show>
        <Show when={lines.error}>
          <ErrorState
            message={errorMessage(lines.error, t("Couldn't load."))}
            onRetry={() => void refetch()}
          />
        </Show>
        <table class="w-full border-collapse">
          <tbody>
            <For each={ready(lines)}>
              {(line, index) => {
                const first = () => ready(lines)?.[index() - 1]?.short !== line.short;
                return (
                  <tr class="align-top" classList={{ "border-t border-border": first() }}>
                    <td
                      class="w-56 max-w-56 truncate px-3 font-sans text-muted"
                      title={line.summary}
                    >
                      <Show when={first()}>
                        {line.short
                          ? `${line.short} · ${line.author} · ${relativeTime(new Date((line.at ?? 0) * 1000))}`
                          : t("Not committed yet")}
                      </Show>
                    </td>
                    <td class="w-10 select-none pr-2 text-right text-muted">{index() + 1}</td>
                    <td class="whitespace-pre pr-3">{line.text}</td>
                  </tr>
                );
              }}
            </For>
          </tbody>
        </table>
      </div>
    </section>
  );
}
