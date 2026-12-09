import { createResource, For, type JSX } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { KeyHints } from "../ui/KeyHints";
import { DiffFiles } from "./GitHistory";
import { gitVersion, showActions, stashActions } from "./git";

/** What a stash holds, and what can be done with it. */
export function GitStash(props: {
  path: string;
  index: number;
  commit: string;
  message: string;
}): JSX.Element {
  const [files] = createResource(
    () => ({ repo: props.path, index: props.index, version: gitVersion() }),
    ({ repo, index }) => commands.gitStashDiff(repo, index),
  );
  const actions = () =>
    stashActions(props.path, {
      index: props.index,
      commit: props.commit,
      message: props.message,
      at: 0,
    });

  return (
    <section
      tabIndex={-1}
      data-autofocus
      aria-label={props.message}
      onKeyDown={(event) => {
        if (event.key !== "a" || event.metaKey || event.ctrlKey || event.altKey) return;
        event.preventDefault();
        showActions(props.message, actions());
      }}
      class="group/hints relative flex min-h-0 flex-1 flex-col outline-none"
    >
      <header class="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
        <span class="truncate font-medium">{props.message}</span>
        <span class="ml-auto flex gap-1.5">
          <For each={actions()}>
            {(action) => (
              <button
                type="button"
                onClick={() => action.run()}
                class="h-6 rounded-md border border-border px-2 text-muted hover:text-text"
                classList={{ "text-danger": action.danger }}
              >
                {action.label}
              </button>
            )}
          </For>
        </span>
      </header>
      <div class="min-h-0 flex-1 overflow-auto">
        <DiffFiles files={files} label={t("Stash")} />
      </div>
      <KeyHints hints={[{ keys: ["a"], label: t("actions") }]} />
    </section>
  );
}
