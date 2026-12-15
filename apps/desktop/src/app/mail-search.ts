import { batch, createEffect, createSignal, on } from "solid-js";
import { commands, type MailFolderView, type MailSearchFailure } from "../bindings";
import { t } from "../i18n";
import { notifyDataChanged } from "./blocks";
import { localDay } from "./calendar";
import { MAILBOX_LABELS } from "./mail";
import { showError } from "./state";

/** The text is read by the Rust side (`MailQuery`); here filters are only written into it. */
export type MailOperator =
  | "from"
  | "to"
  | "subject"
  | "has"
  | "is"
  | "after"
  | "before"
  | "in"
  | "account";

export const SEARCH_DELAY_MS = 200;

/** Nothing to look for yet: no text, or a first operator still without its value. */
export function isBlankSearch(query: string): boolean {
  return /^\s*([a-z]+:"?)?\s*$/i.test(query);
}

/** Adds a filter to the search text; a new date replaces the previous one. */
export function appendFilter(query: string, operator: MailOperator, value: string): string {
  const clean = value.replaceAll('"', " ").trim();
  const filter = `${operator}:${/\s/.test(clean) ? `"${clean}"` : clean}`;
  const dated = operator === "after" || operator === "before";
  const kept = (
    dated ? query.replace(new RegExp(`(^|\\s)${operator}:\\S*`, "gi"), "$1") : query
  ).trim();
  if (clean && ` ${kept} `.includes(` ${filter} `)) return `${kept} `;
  // A value still to type goes right after the colon.
  return `${kept ? `${kept} ` : ""}${filter}${clean ? " " : ""}`;
}

/** The day `days` before today, as the date filters take it. */
export function daysAgo(days: number, today = new Date()): string {
  return localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - days));
}

const FOLDER_ROLES = ["inbox", "sent", "drafts", "archive", "spam", "trash"] as const;

/** What `in:` can name: the special folders, then the user's own, once each. */
export function folderFilters(
  folders: readonly MailFolderView[],
): { label: string; value: string }[] {
  const own = folders.filter((folder) => !folder.role && folder.selectable);
  const names = [...new Set(own.map((folder) => folder.display))].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
  return [
    ...FOLDER_ROLES.map((role) => ({ label: t(MAILBOX_LABELS[role]), value: role })),
    ...names.map((name) => ({ label: name, value: name })),
  ];
}

interface ServerSearchState {
  running: boolean;
  /** The server was asked about this text. */
  asked: boolean;
  more: boolean;
  /** The conversations it matched, listed even where the local filters would not. */
  threads: string[];
  failures: MailSearchFailure[];
}

const NOT_ASKED: ServerSearchState = {
  running: false,
  asked: false,
  more: false,
  threads: [],
  failures: [],
};

/** "Search the server" for the text being searched; another text starts over. */
export function createServerSearch(query: () => string) {
  const [state, setState] = createSignal(NOT_ASKED);
  createEffect(on(query, () => setState(NOT_ASKED), { defer: true }));
  const run = async () => {
    if (state().running) return;
    const asked = query();
    setState({ ...state(), running: true });
    try {
      const found = await commands.searchMailServer(asked);
      batch(() => {
        // Mail was stored either way; only the same text takes the answer.
        notifyDataChanged();
        if (query() !== asked) return;
        setState({
          running: false,
          asked: true,
          more: found.more,
          threads: [...new Set([...state().threads, ...found.threads])],
          failures: found.failures,
        });
      });
    } catch (failure) {
      if (query() === asked) setState({ ...state(), running: false });
      showError(failure, t("Couldn't search the server."));
    }
  };
  return { state, run };
}

export type ServerSearch = ReturnType<typeof createServerSearch>;
