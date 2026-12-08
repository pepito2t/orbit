import { createSignal } from "solid-js";
import type { AddressView, MailAccountView, Mailbox, MailboxUnread, MailView } from "../bindings";

/** What the composer opens with; `null` keeps it closed. */
export interface ComposeInit {
  accountId?: string;
  to: string;
  cc: string;
  subject: string;
  replyTo: string | null;
  text?: string;
  /** Written by an agent: the user checks the recipients before sending. */
  byAgent?: boolean;
}

export const [composing, setComposing] = createSignal<ComposeInit | null>(null);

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

function withPrefix(subject: string): string {
  return /^re\s*:/i.test(subject.trim()) ? subject.trim() : `Re: ${subject.trim()}`;
}

/** The addresses an answer goes to: Reply-To when the sender set one. */
function senderTarget(message: MailView): AddressView[] {
  return message.reply_to.length > 0 ? message.reply_to : [message.from];
}

/** Answers the sender (or, for my own message, its recipients); "all" keeps everyone in copy. */
export function replyTo(message: MailView, all: boolean, myAddresses: string[]): ComposeInit {
  const mine = (address: AddressView) => myAddresses.includes(address.address.toLowerCase());
  const to = message.outgoing ? message.to.filter((a) => !mine(a)) : senderTarget(message);
  const already = (address: AddressView) =>
    to.some((target) => target.address.toLowerCase() === address.address.toLowerCase());
  const cc = all ? [...message.to, ...message.cc].filter((a) => !mine(a) && !already(a)) : [];
  return {
    accountId: message.account_id,
    to: to.map(formatAddress).join(", "),
    cc: cc.map(formatAddress).join(", "),
    subject: withPrefix(message.subject),
    replyTo: message.id,
  };
}

/** What the thread list shows: a mailbox of one account, or of every account (`null`). */
export interface MailPlace {
  account: string | null;
  mailbox: Mailbox;
}

const PLACE_KEY = "orbit.mail.place";
const COLLAPSED_KEY = "orbit.mail.collapsed";

/** The Mail sidebar's list label: `b` focuses it. */
export const MAIL_SIDEBAR_LABEL = "Mailboxes";

export const MAILBOX_LABELS: Record<Mailbox, string> = {
  inbox: "Inbox",
  signal: "Important",
  noise: "Other",
  archive: "Archived",
  sent: "Sent",
  trash: "Trash",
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

function storedPlace(): MailPlace {
  const value = storedJson(PLACE_KEY) as Partial<MailPlace> | null;
  return value && typeof value.mailbox === "string" && MAILBOXES.has(value.mailbox)
    ? { account: typeof value.account === "string" ? value.account : null, mailbox: value.mailbox }
    : { account: null, mailbox: "signal" };
}

const [mailPlace, setPlaceSignal] = createSignal<MailPlace>(storedPlace());

export { mailPlace };

/** Set to ask the sidebar for the focus once it has rows (it may still be loading). */
export const [sidebarFocusWanted, setSidebarFocusWanted] = createSignal(false);

export function setMailPlace(place: MailPlace): void {
  setPlaceSignal(place);
  localStorage.setItem(PLACE_KEY, JSON.stringify(place));
}

const storedCollapsed = storedJson(COLLAPSED_KEY);
const [collapsedAccounts, setCollapsedSignal] = createSignal<ReadonlySet<string>>(
  new Set(Array.isArray(storedCollapsed) ? storedCollapsed.map(String) : []),
);

export { collapsedAccounts };

export function toggleAccountCollapsed(id: string): void {
  const next = new Set(collapsedAccounts());
  if (!next.delete(id)) next.add(id);
  setCollapsedSignal(next);
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
}

export type MailEntry =
  | { kind: "account"; key: string; account: MailAccountView; unread: number; collapsed: boolean }
  | { kind: "mailbox"; key: string; place: MailPlace; label: string; unread: number; all: boolean };

export function placeKey(place: MailPlace): string {
  return `${place.account ?? "all"}:${place.mailbox}`;
}

/** Unread conversations of a place; Sent and Trash show none. */
export function unreadIn(place: MailPlace, counts: readonly MailboxUnread[]): number {
  const boxes: Mailbox[] = place.mailbox === "inbox" ? ["signal", "noise"] : [place.mailbox];
  return counts
    .filter((count) => place.account === null || count.account_id === place.account)
    .filter((count) => boxes.includes(count.mailbox))
    .reduce((sum, count) => sum + count.unread, 0);
}

const UNIFIED: Mailbox[] = ["inbox", "signal", "noise", "archive"];
const PER_ACCOUNT: Mailbox[] = ["inbox", "sent", "archive", "trash"];
const SINGLE_ACCOUNT: Mailbox[] = ["inbox", "signal", "noise", "sent", "archive", "trash"];

/**
 * The sidebar rows: every account's inboxes together first, then one group per account. With a
 * single account, its group holds everything and its places stay account-less (the same mail).
 */
export function mailEntries(
  accounts: readonly MailAccountView[],
  counts: readonly MailboxUnread[],
  collapsed: ReadonlySet<string>,
): MailEntry[] {
  const withMail = accounts.filter((account) => account.has_mail);
  const single = withMail.length === 1;
  const mailbox = (account: string | null, box: Mailbox, all: boolean): MailEntry => {
    const place = { account, mailbox: box };
    const label = all && box === "inbox" ? "All inboxes" : MAILBOX_LABELS[box];
    return {
      kind: "mailbox",
      key: placeKey(place),
      place,
      label,
      unread: unreadIn(place, counts),
      all,
    };
  };
  const entries: MailEntry[] = single ? [] : UNIFIED.map((box) => mailbox(null, box, true));
  for (const account of withMail) {
    const isCollapsed = collapsed.has(account.id);
    entries.push({
      kind: "account",
      key: `account:${account.id}`,
      account,
      unread: unreadIn({ account: account.id, mailbox: "inbox" }, counts),
      collapsed: isCollapsed,
    });
    if (isCollapsed) continue;
    for (const box of single ? SINGLE_ACCOUNT : PER_ACCOUNT) {
      entries.push(mailbox(single ? null : account.id, box, false));
    }
  }
  return entries;
}
