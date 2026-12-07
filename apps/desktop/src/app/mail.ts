import { createSignal } from "solid-js";
import type { AddressView, MailView } from "../bindings";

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
