import type {
  AnyExtension,
  JSONContent,
  MarkdownRendererHelpers,
  RenderContext,
} from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";

type Write = (
  node: JSONContent,
  helpers: MarkdownRendererHelpers,
  context: RenderContext,
) => string;

const HEADING = /^( {0,3})(?=#{1,6}(?:[ \t]|$))/;
const BULLET = /^( {0,3})(?=[-+](?:[ \t]|$))/;
const RULE = /^( {0,3})(?=(?:-[ \t]*){3,}$)/;
const UNDERLINE = /^( {0,3})(?=(?:-+|=+)[ \t]*$)/;
const NUMBER = /^( {0,3}\d{1,9})(?=[.)](?:[ \t]|$))/;
// Inside a paragraph, only a list starting at 1 begins one: "2. " is plain text there.
const FIRST_NUMBER = /^( {0,3}1)(?=[.)][ \t])/;

function escapeLineStart(line: string, index: number): string {
  const marks =
    index === 0 ? [HEADING, BULLET, RULE, NUMBER] : [HEADING, BULLET, UNDERLINE, FIRST_NUMBER];
  const mark = marks.find((pattern) => pattern.test(line));
  return mark ? line.replace(mark, "$1\\") : line;
}

/** Keeps the lines of a paragraph from reading as headings, lists or rules once saved. */
const escapeLineStarts = (markdown: string): string =>
  markdown.split("\n").map(escapeLineStart).join("\n");

/** Tiptap escapes Markdown inside a line only, so its paragraph is taught the line starts. */
export const StarterKitWithEscapes = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension: AnyExtension) => {
      const write: Write | undefined = extension.config.renderMarkdown;
      if (extension.name !== "paragraph" || !write) return extension;
      return extension.extend({
        renderMarkdown: (
          node: JSONContent,
          helpers: MarkdownRendererHelpers,
          context: RenderContext,
        ) => {
          const markdown = write(node, helpers, context);
          // A cell's line starts with its "|".
          return context.parentType === "table" ? markdown : escapeLineStarts(markdown);
        },
      });
    });
  },
});
