import { createResource, type JSX, Show } from "solid-js";
import { type Block_Serialize, commands } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { ready } from "./blocks";
import { showError } from "./state";
import { relativeTime } from "./time-groups";

/** Words a reader sees: link targets and Markdown marks are not words. */
export function wordCount(markdown: string): number {
  return markdown
    .replace(/\]\([^)]*\)/g, "]")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

interface MetaRowProps {
  block: Block_Serialize;
  markdown: string | undefined;
  /** The doc's vault, `null` for an Orbit doc, `undefined` while it loads. */
  vaultName: string | null | undefined;
}

/**
 * Who edited the block and when, its length, and for a doc where it lives. A workspace has one
 * user (sync never records anyone else), so a doc's last editor is the signed-in user.
 */
export function MetaRow(props: MetaRowProps): JSX.Element {
  const isDoc = () => props.block.kind === "doc";
  const [user] = createResource(isDoc, () => commands.currentUser());
  const when = () => relativeTime(new Date(props.block.updated_at));
  const reveal = () =>
    commands
      .revealDocSource(props.block.id)
      .catch((error: unknown) => showError(error, t("Couldn't show the file.")));

  return (
    <div class="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted">
      <Show when={isDoc() && ready(user)}>
        {(me) => <Avatar name={me().name ?? me().login} src={me().avatar} size={22} />}
      </Show>
      <span title={t("Created {time}", { time: relativeTime(new Date(props.block.created_at)) })}>
        {isDoc() && ready(user)
          ? t("You edited {time}", { time: when() })
          : t("Edited {time}", { time: when() })}
      </span>
      <Show when={props.markdown}>
        {(markdown) => (
          <>
            <span aria-hidden="true">•</span>
            <span>{t("{count} words", { count: wordCount(markdown()) })}</span>
          </>
        )}
      </Show>
      <Show when={isDoc() && props.vaultName !== undefined}>
        <button
          type="button"
          title={t("Show the file in its folder")}
          onClick={() => void reveal()}
          class="ml-auto flex h-6 items-center rounded-full border border-border bg-elev-2 px-2.5 text-meta text-muted hover:bg-hover hover:text-text"
        >
          {props.vaultName ?? "Orbit"}
        </button>
      </Show>
    </div>
  );
}
