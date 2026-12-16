import type { AnyExtension } from "@tiptap/core";
import { TaskItem } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import type { SuggestionOptions } from "@tiptap/suggestion";
import type { LoroDoc } from "loro-crdt";
import { common, createLowlight } from "lowlight";
import { Marked, type marked } from "marked";
import { t } from "../i18n";
import { Callout, CalloutTitle } from "./callout";
import { CodeBlockWidgets } from "./code-widgets";
import { Embed } from "./embeds";
import { FootnoteDefinition, FootnoteReference } from "./footnote";
import { OrbitImage } from "./image";
import { LinkClick } from "./link-click";
import { LoroCollab } from "./loro";
import { TableFast, TaskListFast } from "./markdown-scan";
import { Highlight, TextColor } from "./marks";
import { MathEditing, OrbitBlockMath, OrbitInlineMath } from "./math";
import { type MentionAttrs, OrbitMention } from "./mention";
import { StarterKitWithEscapes } from "./paragraph";

const lowlight = createLowlight(common);
export const CODE_LANGUAGES = lowlight.listLanguages().sort();

export interface EditorSetup {
  /** Orbit docs sync with Loro; vault docs edit plain Markdown. */
  loroDoc: LoroDoc | null;
  /** The doc being edited, handed to embed renderers. */
  docId?: string;
  wikiTargets: Map<string, string>;
  renderPill?: (attrs: MentionAttrs, dom: HTMLElement) => () => void;
  mentionSuggestion?: Partial<SuggestionOptions>;
  placeholder?: string;
  /** Shows the doc's own files (`attachments/…`); without it they render as missing. */
  resolveFile?: (link: string) => Promise<string>;
  extra?: AnyExtension[];
}

/**
 * Markdown with a parser of its own: by default every editor adds its syntax rules to marked's
 * shared instance, so parsing slows down with each editor ever opened.
 */
export function markdownOfItsOwn(): AnyExtension {
  // Typed as marked's shared function, the option only uses what every `Marked` instance has.
  return Markdown.configure({ marked: new Marked() as unknown as typeof marked });
}

export function editorExtensions(setup: EditorSetup): AnyExtension[] {
  return [
    StarterKitWithEscapes.configure({
      undoRedo: setup.loroDoc ? false : undefined,
      link: { openOnClick: false },
      codeBlock: false,
    }),
    CodeBlockWidgets.configure({ lowlight, defaultLanguage: null, docId: setup.docId ?? null }),
    LinkClick,
    Highlight,
    TextColor,
    CalloutTitle,
    Callout,
    FootnoteReference,
    FootnoteDefinition,
    OrbitInlineMath.configure({ katexOptions: { throwOnError: false } }),
    OrbitBlockMath.configure({ katexOptions: { throwOnError: false, displayMode: true } }),
    MathEditing,
    Embed.configure({ docId: setup.docId ?? null }),
    TaskListFast,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: false }),
    TableFast.configure({ resizable: false }),
    Placeholder.configure({ placeholder: setup.placeholder ?? t("Write, or type / to insert…") }),
    markdownOfItsOwn(),
    OrbitImage.configure({ resolveFile: setup.resolveFile ?? null }),
    OrbitMention.configure({
      wikiTargets: setup.wikiTargets,
      renderPill: setup.renderPill ?? null,
      ...(setup.mentionSuggestion ? { suggestion: setup.mentionSuggestion } : {}),
    }),
    LoroCollab.configure({ doc: setup.loroDoc }),
    ...(setup.extra ?? []),
  ];
}

const normalize = (markdown: string) => markdown.replace(/\r\n/g, "\n").trimEnd();

/**
 * True when the editor writes back exactly the Markdown it read. Vault notes that fail this
 * (frontmatter, callouts, embeds…) open read-only, so Orbit never rewrites them lossily.
 */
export function roundTripsExactly(original: string, rewritten: string): boolean {
  return normalize(original) === normalize(rewritten);
}

const textOf = (markdown: string) => (markdown.match(/[\p{L}\p{N}]/gu) ?? []).join("");

/**
 * True when the editor keeps every letter and digit, only restyling the Markdown (`*` bullets
 * become `-`…). Notes of Orbit's notes folder open editable under this looser rule, as docs did.
 */
export function keepsText(original: string, rewritten: string): boolean {
  return textOf(original) === textOf(rewritten);
}

/** The editor writes `\n`; a note read with CRLF line endings is written back with them. */
export function withLineEnding(markdown: string, lineEnding: string): string {
  return lineEnding === "\r\n" ? markdown.replace(/\r?\n/g, "\r\n") : markdown;
}

const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/;

/** A note's YAML front matter (with the blank lines after it) and its body. */
export function splitFrontMatter(markdown: string): [front: string, body: string] {
  const front = FRONT_MATTER.exec(markdown)?.[0] ?? "";
  return [front, markdown.slice(front.length)];
}
