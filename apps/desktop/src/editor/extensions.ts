import type { AnyExtension } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import type { SuggestionOptions } from "@tiptap/suggestion";
import type { LoroDoc } from "loro-crdt";
import { t } from "../i18n";
import { OrbitImage } from "./image";
import { LoroCollab } from "./loro";
import { type MentionAttrs, OrbitMention } from "./mention";

export interface EditorSetup {
  /** Orbit docs sync with Loro; vault docs edit plain Markdown. */
  loroDoc: LoroDoc | null;
  wikiTargets: Map<string, string>;
  renderPill?: (attrs: MentionAttrs, dom: HTMLElement) => () => void;
  mentionSuggestion?: Partial<SuggestionOptions>;
  placeholder?: string;
  /** Shows the doc's own files (`attachments/…`); without it they render as missing. */
  resolveFile?: (link: string) => Promise<string>;
  extra?: AnyExtension[];
}

export function editorExtensions(setup: EditorSetup): AnyExtension[] {
  return [
    StarterKit.configure({
      undoRedo: setup.loroDoc ? false : undefined,
      link: { openOnClick: false },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    Placeholder.configure({ placeholder: setup.placeholder ?? t("Write, or type / to insert…") }),
    Markdown,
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
