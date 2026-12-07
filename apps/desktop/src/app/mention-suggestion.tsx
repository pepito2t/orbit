import type { Editor, Range } from "@tiptap/core";
import type { SuggestionOptions } from "@tiptap/suggestion";
import { render } from "solid-js/web";
import { commands } from "../bindings";
import type { MentionAttrs } from "../editor/mention";
import { suggestionRenderer } from "../editor/SuggestionPopup";
import { t } from "../i18n";
import { BlockIcon, displayTitle, KIND_META } from "./blocks";
import { MentionPill } from "./MentionPill";
import type { BlockSummary } from "./summaries";
import { StatusIcon } from "./tasks";

const LIMIT = 8;

export function renderPill(attrs: MentionAttrs, dom: HTMLElement): () => void {
  return render(() => <MentionPill attrs={attrs} />, dom);
}

/**
 * `@` autocomplete over every block. In a vault note, a mention of another vault note is
 * written as `[[Name]]` so Obsidian keeps understanding the file.
 */
export function mentionSuggestion(options: {
  inVault: boolean;
  selfId: string;
}): Partial<SuggestionOptions<BlockSummary>> {
  return {
    char: "@",
    allowSpaces: true,
    items: async ({ query }) => {
      try {
        const blocks = await commands.searchBlocks(query, LIMIT + 1);
        const ids = blocks.map((block) => block.id).filter((id) => id !== options.selfId);
        const summaries = await commands.blockSummaries(ids.slice(0, LIMIT));
        return ids
          .map((id) => summaries.find((summary) => summary.block.id === id))
          .filter((summary): summary is BlockSummary => summary !== undefined);
      } catch (error) {
        console.warn("mention search failed", error);
        return [];
      }
    },
    command: ({ editor, range, props }: { editor: Editor; range: Range; props: BlockSummary }) => {
      const attrs: MentionAttrs = {
        id: props.block.id,
        label: displayTitle(props.block),
        wiki: options.inVault && props.in_vault ? props.block.title : null,
      };
      editor
        .chain()
        .focus()
        .insertContentAt(range, [
          { type: "mention", attrs },
          { type: "text", text: " " },
        ])
        .run();
    },
    render: suggestionRenderer<BlockSummary>(
      "Mention",
      (summary) => (
        <>
          {summary.block.kind === "task" ? (
            <StatusIcon status={summary.status} size={14} />
          ) : (
            <BlockIcon kind={summary.block.kind} size={14} />
          )}
          <span class="flex-1 truncate">{displayTitle(summary.block)}</span>
          <span class="text-xs text-muted">{t(KIND_META[summary.block.kind].label)}</span>
        </>
      ),
      "No block found",
    ),
  };
}
