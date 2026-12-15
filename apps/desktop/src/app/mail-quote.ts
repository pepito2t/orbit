/** Marks the quoted history in a mail's HTML; `mailFrame`'s style hides what carries it. */
export const QUOTED = "data-orbit-quoted";

// "On <date>, <name> wrote:": a year or a time must be there, so a sentence ending alike isn't one.
const INTRO =
  /^(?:On|Le)\s(?=.*(?:\d{4}|\d{1,2}\s?[:h.]\s?\d{2})).{1,300}\s(?:wrote|a écrit)\s?:$/iu;
const FORWARD_SUBJECT = /^\s*(?:fwd?|tr|wg)\s*:/i;
const REPLY_SUBJECT = /^\s*(?:re|rép?|aw|sv)\s*:/i;
const FORWARD_MARK =
  /-{3,}\s*(?:forwarded message|message transféré|message d'origine)|begin forwarded message|début du message (?:réexpédié|transféré)/i;
const OUTLOOK_HEADER =
  /^(?:From|De|Von)\s?:.+(?:Sent|Date|Envoyé|Gesendet)\s?:.+(?:To|À|An)\s?:.+(?:Subject|Objet|Betreff)\s?:/i;
// Outlook users answer inside the quoted text, with nothing in the HTML to tell; they say so above it.
const ANSWERS_INSIDE =
  /\b(?:below|in-?line|in (?:red|blue|green)|ci-dessous|plus bas|dans le texte|en (?:rouge|bleu|vert)|unten|in rot)(?!\p{L})/iu;

const INTRO_MAX_PIECES = 12;

function oneLine(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** How many pieces (lines, text nodes) ending the list make an "On … wrote:", shortest first; 0 if none. */
function introLength(pieces: readonly string[], most: number): number {
  for (let count = 1; count <= Math.min(most, pieces.length); count += 1) {
    if (INTRO.test(oneLine(pieces.slice(-count).join(" ")))) return count;
  }
  return 0;
}

/**
 * A plain text mail cut before the history quoted at its end (`> ` lines under "On … wrote:").
 * `quoted` is empty when there is none or it isn't sure: a forward, answers between the quotes.
 */
export function splitQuotedText(body: string, subject: string): { text: string; quoted: string } {
  const whole = { text: body, quoted: "" };
  if (FORWARD_SUBJECT.test(subject)) return whole;
  const lines = body.split(/\r?\n/);
  let start = lines.length;
  let marked = false;
  while (start > 0 && /^\s*(?:>|$)/.test(lines[start - 1] ?? "")) {
    start -= 1;
    marked ||= (lines[start] ?? "").trim() !== "";
  }
  if (!marked) return whole;
  const intro = introLength(lines.slice(0, start), 3);
  const text = lines.slice(0, start - intro).join("\n");
  if (intro === 0 || text.trim() === "" || FORWARD_MARK.test(text)) return whole;
  return { text: text.trimEnd(), quoted: lines.slice(start - intro).join("\n") };
}

function isTrackingPixel(image: Element): boolean {
  return ["width", "height"].some((side) => /^[01](?:px)?$/.test(image.getAttribute(side) ?? ""));
}

/** What a reader sees of `body`, in order: text nodes with text in them, and images. */
function visibleContent(body: Element): Node[] {
  const found: Node[] = [];
  const walker = body.ownerDocument.createTreeWalker(
    body,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Element) {
      if (node.tagName === "IMG" && !isTrackingPixel(node)) found.push(node);
    } else if (node.textContent?.trim() && !node.parentElement?.closest("style, title")) {
      found.push(node);
    }
  }
  return found;
}

function hide(node: Node): void {
  if (node instanceof Element) {
    node.setAttribute(QUOTED, "");
    return;
  }
  const wrapper = node.ownerDocument?.createElement("span");
  if (!wrapper) return;
  wrapper.setAttribute(QUOTED, "");
  node.parentNode?.replaceChild(wrapper, node);
  wrapper.append(node);
}

// An image has no text: the mark stands in, so an intro never reaches across one.
const textsOf = (nodes: readonly Node[]) => nodes.map((node) => node.textContent || "\u{fffc}");

/** Gmail, Apple Mail, Thunderbird: the last quote block, when nothing follows it. */
function markBlockquote(body: Element, content: readonly Node[]): boolean {
  const selector = "blockquote.gmail_quote, blockquote[type=cite i]";
  const quote = [...body.querySelectorAll(selector)]
    .filter((element) => !element.parentElement?.closest(selector))
    .at(-1);
  const first = content.findIndex((node) => quote?.contains(node));
  if (!quote || first < 0 || content.slice(first).some((node) => !quote.contains(node))) {
    return false;
  }
  const above = content.slice(0, first);
  const intro = introLength(textsOf(above), INTRO_MAX_PIECES);
  // Apple Mail writes "On … wrote:" inside the block, the others above it.
  const inside = textsOf(content.slice(first, first + INTRO_MAX_PIECES));
  const introInside = inside.some((_, index) =>
    INTRO.test(oneLine(inside.slice(0, index + 1).join(" "))),
  );
  const own = above.slice(0, above.length - intro);
  if ((!introInside && intro === 0) || own.length === 0) return false;
  if (FORWARD_MARK.test(oneLine(textsOf(own).join(" ")))) return false;
  for (const node of above.slice(own.length)) hide(node);
  hide(quote);
  return true;
}

/** Outlook: a From / Sent / To / Subject block, the history being everything after it. */
function markOutlookReply(body: Element, content: readonly Node[], subject: string): boolean {
  if (!REPLY_SUBJECT.test(subject)) return false;
  const header = [...body.querySelectorAll("#divRplyFwdMsg, div[style*='border-top' i]")].find(
    (element) => OUTLOOK_HEADER.test(oneLine(element.textContent ?? "")),
  );
  const first = content.findIndex((node) => header?.contains(node));
  if (!header || first <= 0) return false;
  const own = oneLine(textsOf(content.slice(0, first)).join(" "));
  if (FORWARD_MARK.test(own) || ANSWERS_INSIDE.test(own)) return false;
  const rule = header.previousElementSibling;
  if (rule?.tagName === "HR") hide(rule);
  for (let node: Node = header; node !== body && node.parentNode; node = node.parentNode) {
    const following: Node[] = [];
    for (let next = node.nextSibling; next; next = next.nextSibling) following.push(next);
    for (const next of following) {
      if (next instanceof Element || next.textContent?.trim()) hide(next);
    }
  }
  hide(header);
  return true;
}

/**
 * Marks the history quoted at the end of an HTML mail with `QUOTED`; `false`, and nothing marked,
 * when there is none or it isn't sure (a forward, answers between the quotes, nothing above it).
 */
export function markQuotedHtml(body: Element, subject: string): boolean {
  if (FORWARD_SUBJECT.test(subject)) return false;
  const content = visibleContent(body);
  return markBlockquote(body, content) || markOutlookReply(body, content, subject);
}
