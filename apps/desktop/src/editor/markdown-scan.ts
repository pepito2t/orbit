import { InputRule, type MarkdownTokenizer } from "@tiptap/core";
import { TaskList } from "@tiptap/extension-list";
import { Table } from "@tiptap/extension-table";

/**
 * The text before the next blank line. The Markdown parser asks every block syntax where it
 * could start at each paragraph: searching the whole rest of the note each time is quadratic.
 */
export function firstBlock(src: string): string {
  const end = src.indexOf("\n\n");
  return end < 0 ? src : src.slice(0, end);
}

const TASK_ITEM = /^\s*[-+*]\s+\[[ xX]\]\s+/;

function guarded(
  tokenizer: MarkdownTokenizer | undefined,
  patch: (tokenizer: MarkdownTokenizer) => Partial<MarkdownTokenizer>,
): MarkdownTokenizer | undefined {
  return tokenizer && { ...tokenizer, ...patch(tokenizer) };
}

/** Upstream splits the whole rest of the note into lines at every block, task list or not. */
export const TaskListFast = TaskList.extend({
  markdownTokenizer: guarded(TaskList.config.markdownTokenizer, (tokenizer) => ({
    tokenize: (src, tokens, lexer) =>
      TASK_ITEM.test(src) ? tokenizer.tokenize(src, tokens, lexer) : undefined,
  })),
  addInputRules() {
    return [
      // Typing `- [ ] `: `- ` already made a bullet, which upstream's own rule can't turn into a task.
      new InputRule({
        find: /^\[([ xX]?)\]\s$/,
        handler: ({ state, range, match, chain }) => {
          if (state.selection.$from.node(-1)?.type.name !== "listItem") return null;
          chain()
            .deleteRange(range)
            .toggleTaskList()
            .updateAttributes("taskItem", { checked: match[1]?.toLowerCase() === "x" })
            .run();
        },
      }),
    ];
  },
});

/** Upstream splits the whole rest of the note into lines to read its first two. */
export const TableFast = Table.extend({
  markdownTokenizer: guarded(Table.config.markdownTokenizer, ({ start }) => ({
    start: (src: string) => (typeof start === "function" ? start(firstBlock(src)) : -1),
  })),
});
