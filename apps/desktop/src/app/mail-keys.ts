import { onCleanup } from "solid-js";
import { t } from "../i18n";
import { type Command, isOverlayOpen } from "../keymap/keymap";
import { MAILBOX_LABELS, SIDEBAR_BOXES } from "./mail";

/** What the mail keys do, in the order Settings › Shortcuts lists them. */
const MAIL_KEYS = [
  ["reply", "Reply", ["r"]],
  ["replyAll", "Reply all", ["shift+r"]],
  ["forward", "Forward (mail)", ["f"]],
  ["archive", "Archive", ["e"]],
  // "#" is typed with ⌥ on Swiss and French Mac keyboards.
  ["trash", "Trash", ["#", "alt+#", "backspace"]],
  ["star", "Star / remove star", ["s"]],
  ["toggleRead", "Mark as read / unread", ["u"]],
  ["markRead", "Mark as read", ["shift+i"]],
  ["markUnread", "Mark as unread", ["shift+u"]],
  ["snooze", "Snooze…", ["z"]],
  ["move", "Move to…", ["v"]],
  ["spam", "Mark as spam / not spam", ["!"]],
  ["card", "Create Trello card", ["t"]],
  ["select", "Select / unselect the thread", ["x"]],
  ["selectAll", "Select all threads", ["mod+a"]],
  ["search", "Search mail", ["/"]],
  ["newMail", "New mail", ["c"]],
  ["next", "Next thread", ["j"]],
  ["previous", "Previous thread", ["k"]],
  ["sidebar", "Go to the mailboxes", ["b"]],
  ["nextBox", "Next mailbox", ["]"]],
  ["previousBox", "Previous mailbox", ["["]],
] as const;

/** Actions the palette already offers elsewhere, or that only make sense as a key. */
const KEY_ONLY: ReadonlySet<string> = new Set(["newMail", "next", "previous"]);

export type MailKeyId = (typeof MAIL_KEYS)[number][0] | `box${number}`;
export type MailKeyHandlers = Partial<Record<MailKeyId, () => void>>;

/** A mail list or conversation that takes the mail keys while the focus is inside it. */
export interface MailKeyProvider {
  contains: (element: Element) => boolean;
  /** Its pane is the focused one: the palette, which holds the focus, acts on it. */
  inFocusedPane: () => boolean;
  /** Read when a key is pressed: only the actions that apply now. */
  handlers: () => MailKeyHandlers;
}

const providers = new Set<MailKeyProvider>();

/** Registers a provider for the owner's lifetime. */
export function provideMailKeys(provider: MailKeyProvider): void {
  providers.add(provider);
  onCleanup(() => providers.delete(provider));
}

function activeHandlers(): MailKeyHandlers | undefined {
  const focused = document.activeElement;
  const overlay = isOverlayOpen();
  for (const provider of providers) {
    const active = overlay
      ? provider.inFocusedPane()
      : focused !== null && provider.contains(focused);
    if (active) return provider.handlers();
  }
  return undefined;
}

/** The mail keys, in the registry: rebindable in Settings and listed in the palette. */
export function mailCommands(): Command[] {
  const command = (
    id: MailKeyId,
    title: string,
    keys: readonly string[],
    hideInPalette = false,
  ): Command => ({
    id: `mail.${id}`,
    title,
    group: "Mail",
    keys: [...keys],
    hideInPalette,
    when: () => activeHandlers()?.[id] !== undefined,
    run: () => activeHandlers()?.[id]?.(),
  });
  return [
    ...MAIL_KEYS.map(([id, title, keys]) => command(id, title, keys, KEY_ONLY.has(id))),
    ...SIDEBAR_BOXES.map((box, index) =>
      command(
        `box${index + 1}`,
        t("Go to {label}", { label: t(MAILBOX_LABELS[box]) }),
        [`${index + 1}`],
        true,
      ),
    ),
  ];
}
