import { createSignal } from "solid-js";
import {
  type AddressView,
  commands,
  type HandedFile,
  type MailAccountView,
  type Mailbox,
  type MailContactView,
  type MailFolderView,
  type MailTarget,
  type MailUnread,
  type MailView,
  type ThreadView_Serialize,
} from "../bindings";
import { intlLocale, t } from "../i18n";
import { settingAt, writeSetting } from "../settings/settings-file";
import { openExternal } from "./links";
import { losesFormatting, quoteHtml, textToHtml } from "./mail-body";
import { pendingSaves } from "./pending-saves";
import { persistedSet } from "./persisted-set";

/** What the composer opens with; `null` keeps it closed. */
export interface ComposeInit {
  accountId?: string;
  to: string;
  cc: string;
  bcc?: string;
  subject: string;
  replyTo: string | null;
  text?: string;
  /** The text with its formatting; `text` is ignored when set. */
  html?: string;
  /** HTML below the text and the signature: the quoted original, or the forwarded message. */
  quote?: string;
  /** Opens with the From account's signature (a new message, a reply, a forward). */
  signed?: boolean;
  /** The forwarded message: its attachments, if any, are downloaded into the composer. */
  forwarding?: string;
  /** The server draft this continues: sending it moves that draft to the trash. */
  fromDraft?: string;
  /** Files already attached (a scheduled message being edited). */
  attachments?: HandedFile[];
  /** Taken back from the outbox: what it holds is saved nowhere else. */
  restored?: boolean;
  /** The scheduled message this edits: it leaves the outbox when this one is sent. */
  replacing?: string;
  /** The local draft this composer saves to; a new one when missing. */
  draftId?: string;
  /** A message whose attachments are downloaded into the composer (a server draft taken up). */
  filesFrom?: string;
  /** Taken up from a draft with formatting the composer can't hold (tables, colours). */
  formattingDropped?: boolean;
}

export const [composing, setComposing] = createSignal<ComposeInit | null>(null);

export const SAVE_DELAY_MS = 1000;
export const PUSH_DELAY_MS = 5000;

/**
 * A draft saved once edits pause for a second and, with `push`, copied to the server after
 * five quiet seconds. Quitting the app saves what still waits.
 */
export function createAutosave(save: (push: boolean) => Promise<void>, push = true) {
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pushTimer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(saveTimer);
    clearTimeout(pushTimer);
    pendingSaves.delete(flush);
  };
  const flush = (): Promise<void> => {
    cancel();
    return save(false);
  };
  const touch = () => {
    clearTimeout(saveTimer);
    pendingSaves.add(flush);
    saveTimer = setTimeout(() => {
      pendingSaves.delete(flush);
      void save(false);
    }, SAVE_DELAY_MS);
    if (!push) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => void save(true), PUSH_DELAY_MS);
  };
  return { touch, flush, cancel };
}

/** One entry per recipient, split on commas, semicolons and new lines outside quotes. */
export function splitRecipients(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    if (!quoted && (char === "," || char === ";" || char === "\n")) {
      parts.push(current);
      current = "";
    } else current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** The address of `Name <address>`, or the entry itself. */
export function recipientAddress(entry: string): string {
  return (/<([^>]*)>\s*$/.exec(entry)?.[1] ?? entry).trim();
}

/** What a recipient chip shows: the name, else the address. */
export function recipientLabel(entry: string): string {
  const name = /^(.*?)\s*<[^>]*>\s*$/.exec(entry)?.[1]?.replace(/^"|"$/g, "").trim();
  return name || recipientAddress(entry);
}

export function isValidRecipient(entry: string): boolean {
  return /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/.test(recipientAddress(entry));
}

/** Contacts (best first) matching what is typed, by the start of a word of their name or address. */
export function suggestRecipients(
  contacts: readonly MailContactView[],
  typed: string,
  chosen: readonly string[],
  limit = 6,
): MailContactView[] {
  const query = typed.trim().toLowerCase();
  if (!query) return [];
  const taken = new Set(chosen.map((entry) => recipientAddress(entry).toLowerCase()));
  const matches = (text: string | null | undefined) => {
    const lower = text?.toLowerCase() ?? "";
    return (
      lower.startsWith(query) || lower.split(/[\s.@_+-]+/).some((word) => word.startsWith(query))
    );
  };
  return contacts
    .filter(
      (contact) =>
        !taken.has(contact.address) && (matches(contact.address) || matches(contact.name)),
    )
    .slice(0, limit);
}

/** A message to write from a `mailto:` link: its recipients, subject and body. */
export function composeFromMailto(href: string): ComposeInit | null {
  const match = /^mailto:([^?]*)(?:\?(.*))?$/is.exec(href.trim());
  if (!match) return null;
  const decode = (part: string) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  const fields = new Map<string, string>();
  for (const pair of (match[2] ?? "").split("&")) {
    const equals = pair.indexOf("=");
    if (equals > 0) fields.set(pair.slice(0, equals).toLowerCase(), decode(pair.slice(equals + 1)));
  }
  const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(", ");
  return {
    to: join(decode(match[1] ?? ""), fields.get("to")),
    cc: fields.get("cc") ?? "",
    subject: fields.get("subject") ?? "",
    text: fields.get("body") ?? "",
    replyTo: null,
    signed: true,
  };
}

/** A link clicked in a mail: `mailto:` opens Orbit's composer, a web address the browser. */
export function openMailLink(href: string): void {
  const compose = composeFromMailto(href);
  if (compose) setComposing(compose);
  else openExternal(href);
}

/** Asked by the app's navigation guard when a `mailto:` link escaped the click handlers. */
export const MAILTO_EVENT = "orbit://mailto";

export function composeNew(accountId?: string): void {
  setComposing({ accountId, to: "", cc: "", subject: "", replyTo: null, signed: true });
}

const SIGNATURES = "mail.signatures";

/** The signature the user wrote for an account in Settings; empty when none. */
export function signatureOf(accountId: string): string {
  const signature = settingAt(`${SIGNATURES}.${accountId}`);
  return typeof signature === "string" ? signature : "";
}

export function setSignature(accountId: string, signature: string): void {
  writeSetting(`${SIGNATURES}.${accountId}`, signature);
}

/** What a message opens with: what was written, the "-- " signature, then the quote. */
export function openingHtml(init: ComposeInit, accountId: string): string {
  const signature = init.signed ? signatureOf(accountId).trimEnd() : "";
  const signed = signature ? textToHtml(`\n-- \n${signature}`) : "";
  return `${init.html ?? textToHtml(init.text ?? "")}${signed}${init.quote ?? ""}`;
}

/** A held message (undo send, send later) went out, or could not. */
export const OUTBOX_EVENT = "orbit://mail-outbox";

export const UNDO_SEND = "mail.undoSendSeconds";
export const UNDO_SEND_CHOICES = [0, 5, 10, 20] as const;

/** How long a sent message can still be taken back; 0 sends at once. */
export function undoSendSeconds(): number {
  const chosen = settingAt(UNDO_SEND);
  return UNDO_SEND_CHOICES.find((choice) => choice === chosen) ?? 5;
}

export function personName(address: AddressView): string {
  return address.name?.trim() || address.address;
}

export function formatAddress(address: AddressView): string {
  const name = address.name?.trim();
  if (!name) return address.address;
  // A comma or semicolon would split the recipient list: quote the name.
  return /[,;]/.test(name)
    ? `"${name.replaceAll('"', "")}" <${address.address}>`
    : `${name} <${address.address}>`;
}

function withPrefix(prefix: string, subject: string): string {
  const trimmed = subject.trim();
  return trimmed.toLowerCase().startsWith(`${prefix.toLowerCase()}:`)
    ? trimmed
    : `${prefix}: ${trimmed}`;
}

function sentWhen(message: MailView): string {
  return new Date(message.sent_at).toLocaleString(intlLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** "On <date>, <name> wrote:" and the original, quoted with its formatting. */
export function quoteOf(message: MailView): string {
  const intro = t("On {date}, {name} wrote:", {
    date: sentWhen(message),
    name: personName(message.from),
  });
  return textToHtml(`\n${intro}`) + quoteHtml(message);
}

/** A forward: no recipient yet, the original's headers and text, its files attached once fetched. */
export function forwardOf(message: MailView): ComposeInit {
  const header = [
    t("---------- Forwarded message ----------"),
    `${t("From")}: ${formatAddress(message.from)}`,
    `${t("Date")}: ${sentWhen(message)}`,
    `${t("Subject")}: ${message.subject}`,
    `${t("To")}: ${message.to.map(formatAddress).join(", ")}`,
    ...(message.cc.length > 0 ? [`Cc: ${message.cc.map(formatAddress).join(", ")}`] : []),
  ];
  return {
    accountId: message.account_id,
    to: "",
    cc: "",
    subject: withPrefix("Fwd", message.subject),
    replyTo: null,
    quote:
      textToHtml(`\n${header.join("\n")}\n`) +
      (message.html ? quoteHtml(message) : textToHtml(message.body.trimEnd())),
    signed: true,
    forwarding: message.id,
  };
}

/**
 * A server draft taken up in the composer: its files are downloaded again (sending trashes the
 * draft), and formatting it loses is announced rather than dropped silently.
 */
export function composeFromDraft(draft: MailView): ComposeInit {
  return {
    accountId: draft.account_id,
    to: draft.to.map(formatAddress).join(", "),
    cc: draft.cc.map(formatAddress).join(", "),
    subject: draft.subject,
    replyTo: null,
    text: draft.body,
    html: draft.html ?? undefined,
    fromDraft: draft.id,
    filesFrom: draft.attachments.length > 0 ? draft.id : undefined,
    formattingDropped: !!draft.html && losesFormatting(draft.html),
  };
}

/** What a forward of a thread sends: its last message, drafts left out. */
export function forwardTarget(messages: MailView[]): MailView | undefined {
  return messages.filter((message) => !message.draft).at(-1);
}

/** The addresses an answer goes to: Reply-To when the sender set one. */
function senderTarget(message: MailView): AddressView[] {
  return message.reply_to.length > 0 ? message.reply_to : [message.from];
}

/** What a reply answers: the thread's last message (mine goes to its recipients), drafts left out. */
export function replyTarget(messages: MailView[]): MailView | undefined {
  return forwardTarget(messages) ?? messages.at(-1);
}

/**
 * The user's own addresses, lowercased: every account's, and those mail went out from in these
 * messages (an alias, filed in Sent).
 */
export function myAddresses(accounts: { email: string }[], messages: MailView[] = []): string[] {
  const sentFrom = messages.filter((message) => message.outgoing).map((m) => m.from.address);
  return [...new Set([...accounts.map((a) => a.email), ...sentFrom].map((a) => a.toLowerCase()))];
}

/** Answers the sender (or, for my own message, its recipients); "all" keeps everyone in copy. */
export function replyTo(message: MailView, all: boolean, myAddresses: string[]): ComposeInit {
  const me = new Set(myAddresses.map((address) => address.toLowerCase()));
  const mine = (address: AddressView) => me.has(address.address.toLowerCase());
  const others = message.to.filter((a) => !mine(a));
  // A message I sent only to myself is answered to myself, not to nobody.
  const ownTo = others.length > 0 ? others : message.to;
  const to = message.outgoing || mine(message.from) ? ownTo : senderTarget(message);
  const already = (address: AddressView) =>
    to.some((target) => target.address.toLowerCase() === address.address.toLowerCase());
  const cc = all ? [...message.to, ...message.cc].filter((a) => !mine(a) && !already(a)) : [];
  return {
    accountId: message.account_id,
    to: to.map(formatAddress).join(", "),
    cc: cc.map(formatAddress).join(", "),
    subject: withPrefix("Re", message.subject),
    replyTo: message.id,
    quote: quoteOf(message),
    signed: true,
  };
}

/**
 * What the thread list shows: a mailbox of one account, or of every account (`null`). A user
 * folder (`mailbox: "folder"`) always names its account and its server `folder` name.
 */
export interface MailPlace {
  account: string | null;
  mailbox: Mailbox;
  folder?: string;
}

const PLACE_KEY = "orbit.mail.place";
const COLLAPSED_KEY = "orbit.mail.collapsed";

/** The Mail sidebar's list label: `b` focuses it. */
export const MAIL_SIDEBAR_LABEL = "Mailboxes";

export const MAILBOX_LABELS: Record<Mailbox, string> = {
  inbox: "Inbox",
  signal: "Important",
  noise: "Other",
  archive: "Archive (mailbox)",
  sent: "Sent",
  drafts: "Drafts",
  spam: "Spam",
  trash: "Trash",
  folder: "Folder",
  snoozed: "Snoozed",
  starred: "Starred",
};

const MAILBOXES = new Set(Object.keys(MAILBOX_LABELS));

function storedJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    // A hand-edited or older value: start from the default.
    return null;
  }
}

function remember(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (failure) {
    console.warn(`couldn't remember ${key}`, failure);
  }
}

function storedPlace(): MailPlace {
  const value = storedJson(PLACE_KEY) as Partial<MailPlace> | null;
  if (!value || typeof value.mailbox !== "string" || !MAILBOXES.has(value.mailbox)) {
    return { account: null, mailbox: "inbox" };
  }
  const account = typeof value.account === "string" ? value.account : null;
  if (value.mailbox === "signal" || value.mailbox === "noise") return { account, mailbox: "inbox" };
  if (value.mailbox !== "folder") return { account, mailbox: value.mailbox };
  return typeof value.folder === "string" && account
    ? { account, mailbox: "folder", folder: value.folder }
    : { account: null, mailbox: "inbox" };
}

const [mailPlace, setPlaceSignal] = createSignal<MailPlace>(storedPlace());

export { mailPlace };

/** Set to ask the sidebar for the focus once it has rows (it may still be loading). */
export const [sidebarFocusWanted, setSidebarFocusWanted] = createSignal(false);

/** A conversation to snooze. */
export interface Snoozable {
  id: string;
  snoozed_until?: string | null;
}

/** The conversations to snooze together; `null` keeps the snooze dialog closed. */
export const [snoozing, setSnoozing] = createSignal<readonly Snoozable[] | null>(null);

/** The last snooze (or, with no `until`, the last return), told to the lists before they reload. */
export const [lastSnooze, setLastSnooze] = createSignal<{
  ids: readonly string[];
  until: Date | null;
} | null>(null);

export function setMailPlace(place: MailPlace): void {
  setPlaceSignal(place);
  remember(PLACE_KEY, place);
}

const [splitPlaces, setSplitPlaces] = createSignal<ReadonlyMap<number, MailPlace>>(new Map());

/**
 * Each split shows its own place; the first pane shows the remembered one, and another follows
 * it until it picks its own. shortcut: keyed by pane index, so closing a split can hand a place
 * to its neighbour; key by pane id if panes get one.
 */
export function placeOfPane(pane: number): MailPlace {
  return (pane > 0 ? splitPlaces().get(pane) : undefined) ?? mailPlace();
}

export function setPlaceOfPane(pane: number, place: MailPlace): void {
  // A copy: picking the place already shown still counts as a pick (it leaves a search).
  const picked = { ...place };
  if (pane === 0) setMailPlace(picked);
  else setSplitPlaces(new Map(splitPlaces()).set(pane, picked));
}

/** Folded sidebar rows: account ids and folder keys (`folder:<account>:<path>`). */
export const [collapsedRows, toggleCollapsed] = persistedSet(COLLAPSED_KEY);

export function setCollapsed(key: string, collapsed: boolean): void {
  if (collapsedRows().has(key) !== collapsed) toggleCollapsed(key);
}

/** A row that folds what is under it. */
export interface Fold {
  key: string;
  collapsed: boolean;
}

export type MailEntry =
  | {
      kind: "account";
      key: string;
      place: MailPlace;
      account: MailAccountView;
      unread: number;
      fold?: Fold;
    }
  | {
      kind: "mailbox";
      key: string;
      place: MailPlace;
      label: string;
      unread: number;
      all: boolean;
      depth: number;
      fold?: Fold;
    }
  /** A folder that only holds other folders, or one Orbit can't list: it only folds. */
  | { kind: "group"; key: string; label: string; depth: number; fold: Fold };

export function placeKey(place: MailPlace): string {
  const key = `${place.account ?? "all"}:${place.mailbox}`;
  return place.mailbox === "folder" ? `${key}:${place.folder ?? ""}` : key;
}

/** Unread conversations of a place; Sent, Drafts, Spam and Trash show none. */
export function unreadIn(place: MailPlace, counts: readonly MailUnread[]): number {
  const counted = (count: MailUnread): boolean => {
    switch (place.mailbox) {
      case "inbox":
        return count.role === "inbox";
      case "signal":
      case "noise":
        return count.role === "inbox" && count.category === place.mailbox;
      case "archive":
        return count.role === "archive";
      case "folder":
        return count.folder === place.folder;
      default:
        return false;
    }
  };
  return counts
    .filter((count) => place.account === null || count.account_id === place.account)
    .filter(counted)
    .reduce((sum, count) => sum + count.unread, 0);
}

/** Where a move starts from, or goes back to, for a place. */
export function placeTarget(place: MailPlace): MailTarget {
  switch (place.mailbox) {
    case "inbox":
    case "signal":
    case "noise":
    case "snoozed":
    case "starred":
      return { role: "inbox" };
    case "folder":
      return place.folder ? { folder: place.folder } : { role: "inbox" };
    default:
      return { role: place.mailbox };
  }
}

/**
 * A folder's names from the top: it sits under the longest listed folder its name starts with,
 * so a delimiter inside a name ("<crew/>" on Gmail, where "/" nests) stays part of it.
 */
function folderPath(folder: MailFolderView, folders: readonly MailFolderView[]): string[] {
  const delimiter = folder.delimiter;
  if (!delimiter) return [folder.display];
  let parent: MailFolderView | undefined;
  for (const other of folders) {
    const longer = other.display.length > (parent?.display.length ?? -1);
    if (longer && folder.display.startsWith(`${other.display}${delimiter}`)) parent = other;
  }
  if (!parent) return [folder.display];
  const own = folder.display.slice(parent.display.length + delimiter.length);
  return [...folderPath(parent, folders), own];
}

/** A folder's own name, without its parents (the account's `folders`). */
export function folderLabel(folder: MailFolderView, folders: readonly MailFolderView[]): string {
  return folderPath(folder, folders).at(-1) ?? folder.display;
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let at = 0; at < Math.min(a.length, b.length); at++) {
    const order = (a[at] ?? "").localeCompare(b[at] ?? "", undefined, { sensitivity: "base" });
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/** The user's own folders of an account as an indented tree, parents included. */
function folderEntries(
  accountId: string,
  folders: readonly MailFolderView[],
  counts: readonly MailUnread[],
  collapsed: ReadonlySet<string>,
): MailEntry[] {
  const pathOf = new Map(folders.map((folder) => [folder, folderPath(folder, folders)]));
  const byPath = new Map(folders.map((folder) => [pathOf.get(folder)?.join("/"), folder]));
  const shown = new Map<string, string[]>();
  for (const folder of folders) {
    if (folder.role || !folder.selectable) continue;
    const path = pathOf.get(folder) ?? [folder.display];
    for (let length = 1; length <= path.length; length++) {
      shown.set(path.slice(0, length).join("/"), path.slice(0, length));
    }
  }
  const paths = [...shown.values()].sort(comparePaths);
  const foldKey = (path: readonly string[]) => `folder:${accountId}:${path.join("/")}`;
  const entries: MailEntry[] = [];
  for (const path of paths) {
    const hidden = path.some((_, at) => at > 0 && collapsed.has(foldKey(path.slice(0, at))));
    if (hidden) continue;
    const key = path.join("/");
    const parent = paths.some(
      (other) => other.length === path.length + 1 && other.slice(0, -1).join("/") === key,
    );
    const fold = parent
      ? { key: foldKey(path), collapsed: collapsed.has(foldKey(path)) }
      : undefined;
    const folder = byPath.get(key);
    const label = path.at(-1) ?? key;
    const depth = path.length - 1;
    if (folder && !folder.role && folder.selectable) {
      const place: MailPlace = { account: accountId, mailbox: "folder", folder: folder.name };
      const unread = unreadIn(place, counts);
      entries.push({
        kind: "mailbox",
        key: placeKey(place),
        all: false,
        place,
        label,
        unread,
        depth,
        fold,
      });
    } else if (fold) {
      entries.push({ kind: "group", key: `group:${fold.key}`, label, depth, fold });
    }
  }
  return entries;
}

/** The boxes every account shares, in sidebar order; `1`–`7` open them. */
export const SIDEBAR_BOXES: Mailbox[] = [
  "inbox",
  "snoozed",
  "starred",
  "sent",
  "drafts",
  "archive",
  "trash",
];

/** Snoozed and drafts are counted by items held, not by unread mail. */
export interface HeldCounts {
  snoozed: number;
  drafts: number;
}

/**
 * The sidebar rows: the boxes of every account together, then each account (its inbox) with its
 * own folders under it, folded by the account id.
 */
export function mailEntries(
  accounts: readonly MailAccountView[],
  counts: readonly MailUnread[],
  collapsed: ReadonlySet<string>,
  folders: readonly MailFolderView[] = [],
  held: HeldCounts = { snoozed: 0, drafts: 0 },
): MailEntry[] {
  const withMail = accounts.filter((account) => account.has_mail);
  const heldIn = (box: Mailbox): number | undefined =>
    box === "snoozed" || box === "drafts" ? held[box] : undefined;
  const entries: MailEntry[] = SIDEBAR_BOXES.map((box) => {
    const place = { account: null, mailbox: box };
    return {
      kind: "mailbox",
      key: placeKey(place),
      place,
      label: MAILBOX_LABELS[box],
      unread: heldIn(box) ?? unreadIn(place, counts),
      all: true,
      depth: 0,
    };
  });
  for (const account of withMail) {
    const place: MailPlace = { account: account.id, mailbox: "inbox" };
    const own = folders.filter((folder) => folder.account_id === account.id);
    const tree = folderEntries(account.id, own, counts, collapsed);
    const fold =
      tree.length > 0 ? { key: account.id, collapsed: collapsed.has(account.id) } : undefined;
    entries.push({
      kind: "account",
      key: placeKey(place),
      place,
      account,
      unread: unreadIn(place, counts),
      fold,
    });
    if (!fold?.collapsed) entries.push(...tree);
  }
  return entries;
}

const bodiesTried = new Set<string>();

/** A conversation's messages. Those stored before Orbit kept HTML get their body downloaded, once per session. */
export async function threadMessages(id: string): Promise<MailView[]> {
  const messages = await commands.mailThread(id);
  const missing = messages.some((message) => message.html === null && !message.truncated);
  if (!missing || bodiesTried.has(id)) return messages;
  bodiesTried.add(id);
  try {
    return await commands.loadMailBodies(id);
  } catch (failure) {
    console.error("load_mail_bodies failed", failure);
    return messages;
  }
}

const withSubjects = (threads: ThreadView_Serialize[]): ThreadView_Serialize[] =>
  threads.map((thread) => (thread.subject ? thread : { ...thread, subject: t("(no subject)") }));

/** The newest `limit` conversations of a mailbox, a missing subject shown as such. */
export async function loadThreads(
  mailbox: Mailbox,
  account: string | null,
  folder: string | null,
  limit: number | null = null,
): Promise<ThreadView_Serialize[]> {
  return withSubjects(await commands.mailThreads(mailbox, account, folder, limit));
}

/** Stored conversations matching a search, plus `also`, those the mail server matched. */
export async function searchThreads(
  query: string,
  also: string[],
  limit: number,
): Promise<ThreadView_Serialize[]> {
  return withSubjects(await commands.searchMail(query, also, limit));
}

/** Where a conversation met outside its mailbox (a search result) lives. */
export function placeOfThread(
  thread: { account_id: string; folder?: string | null },
  folders: readonly MailFolderView[],
): MailPlace {
  const account = thread.account_id;
  const folder = folders.find((own) => own.account_id === account && own.name === thread.folder);
  if (!folder) return { account, mailbox: "inbox" };
  return folder.role
    ? { account, mailbox: folder.role }
    : { account, mailbox: "folder", folder: folder.name };
}
