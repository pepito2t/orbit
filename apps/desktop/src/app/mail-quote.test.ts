import { describe, expect, it } from "vitest";
import { markQuotedHtml, QUOTED, splitQuotedText } from "./mail-quote";

const quotedOf = (body: string, subject = "Re: Plan") => splitQuotedText(body, subject);

describe("splitQuotedText", () => {
  it("cuts the history under its English or French line, wrapped or not", () => {
    expect(
      quotedOf(
        "Yes.\n\nOn Mon, Dec 7, 2026 at 10:00, Maya <m@x.ch>\nwrote:\n\n> Ok?\n>\n>> before\n",
      ),
    ).toEqual({
      text: "Yes.",
      quoted: "On Mon, Dec 7, 2026 at 10:00, Maya <m@x.ch>\nwrote:\n\n> Ok?\n>\n>> before\n",
    });
    expect(quotedOf("Oui.\r\n\r\nLe 7 déc. 2026 à 10:00, Maya a écrit :\r\n> Ok ?").text).toBe(
      "Oui.",
    );
  });

  it.each([
    ["answers between the quotes", "On Dec 7, 2026, Maya wrote:\n> One?\nYes.\n> Two?\nNo."],
    ["an answer under the quote", "Hi\nOn Dec 7, 2026, Maya wrote:\n> One?\n\nYes."],
    ["a last quote without its line", "Hi\nOn Dec 7, 2026, Maya wrote:\n> One?\nYes.\n> Two?"],
    ["a quoted passage", "The spec says:\n> must not"],
    ["a sentence that ends alike", "On reflection I disagree.\nHe wrote:\n> must not"],
    ["nothing above the quote", "On Dec 7, 2026, Maya wrote:\n> One?"],
    [
      "a forwarded message",
      "See.\n---------- Forwarded message ----------\nFrom: a\n\nHi\nOn Dec 7, 2026, B wrote:\n> x",
    ],
  ])("hides nothing: %s", (_, body) => {
    expect(quotedOf(body)).toEqual({ text: body, quoted: "" });
  });

  it("hides nothing in a forward told by its subject", () => {
    const body = "See.\n\nOn Dec 7, 2026, Maya wrote:\n> One?";
    expect(quotedOf(body, "TR : Plan").quoted).toBe("");
    expect(quotedOf(body, "Fwd: Plan").quoted).toBe("");
  });
});

/** The text still shown once the marked parts are out; `null` when nothing was marked. */
function shown(html: string, subject = "Re: Plan"): string | null {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const before = body.innerHTML;
  if (!markQuotedHtml(body, subject)) {
    expect(body.innerHTML).toBe(before);
    return null;
  }
  for (const element of body.querySelectorAll(`[${QUOTED}]`)) element.remove();
  return (body.textContent ?? "").replace(/\s+/g, " ").trim();
}

const GMAIL_INTRO =
  '<div dir="ltr" class="gmail_attr">On Mon, Dec 7, 2026 at 10:00 Maya &lt;<a href="mailto:m@x.ch">m@x.ch</a>&gt; wrote:<br></div>';
const GMAIL = `<div dir="ltr">Yes.</div><br><div class="gmail_quote">${GMAIL_INTRO}<blockquote class="gmail_quote">Ok?<blockquote class="gmail_quote">before</blockquote></blockquote></div>`;
const OUTLOOK_HEADER =
  "<b>From:</b> Maya &lt;m@x.ch&gt;<br><b>Sent:</b> Monday 7 December 2026 10:00<br><b>To:</b> Me<br><b>Subject:</b> Plan";
const outlook = (own: string) =>
  `<div class="WordSection1"><p>${own}</p><div><div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm"><p>${OUTLOOK_HEADER}</p></div></div><p>Ok?</p>loose<p>Maya</p></div>`;

describe("markQuotedHtml", () => {
  it("hides Gmail's history, its line included", () => {
    expect(shown(GMAIL)).toBe("Yes.");
    expect(shown(`${GMAIL}<img src="https://t.example/p" width="1" height="1">`)).toBe("Yes.");
  });

  it("hides Apple Mail's and Thunderbird's history", () => {
    expect(
      shown(
        'Oui.<br><div><blockquote type="cite"><div>Le 7 déc. 2026 à 10:00, Maya &lt;m@x.ch&gt; a écrit :</div><br><div>Ok ?</div></blockquote></div><br>',
      ),
    ).toBe("Oui.");
    expect(
      shown(
        '<p>Yes.</p><div class="moz-cite-prefix">On 07/12/2026 10:00, Maya wrote:<br></div><blockquote type="cite" cite="mid:x">Ok?</blockquote>',
      ),
    ).toBe("Yes.");
  });

  it("hides everything from Outlook's header block on, for a reply only", () => {
    expect(shown(outlook("Yes."))).toBe("Yes.");
    expect(
      shown(
        `<div>Yes.</div><div id="appendonsend"></div><hr><div id="divRplyFwdMsg">${OUTLOOK_HEADER}</div><div>Ok?</div>`,
      ),
    ).toBe("Yes.");
    expect(shown(outlook("See this."), "FW: Plan")).toBeNull();
    expect(shown(outlook("See this."), "Plan")).toBeNull();
    expect(shown(outlook("My answers are below in red."))).toBeNull();
    expect(shown(outlook(""))).toBeNull();
  });

  it.each([
    [
      "answers between the quotes",
      `<div>Hi</div><div class="gmail_quote">${GMAIL_INTRO}<blockquote class="gmail_quote">One?</blockquote><div>Yes.</div><blockquote class="gmail_quote">Two?</blockquote></div>`,
    ],
    ["an answer under the quote", `${GMAIL}<div>No.</div>`],
    ["an image under the quote", `${GMAIL}<img src="data:image/png;base64,AA==" width="300">`],
    [
      "nothing above the quote",
      `<div class="gmail_quote">${GMAIL_INTRO}<blockquote class="gmail_quote">One?</blockquote></div>`,
    ],
    [
      "a forwarded message",
      `<div>See.</div><div class="gmail_quote"><div class="gmail_attr">---------- Forwarded message ---------<br>From: Maya</div>${GMAIL}</div>`,
    ],
    [
      "Apple Mail's forward",
      '<div>See.</div><blockquote type="cite"><div>Begin forwarded message:</div><div>From: Maya</div><div>Ok?</div></blockquote>',
    ],
    ["a quoted passage", '<p>The spec says</p><blockquote type="cite">must not</blockquote>'],
  ])("hides nothing: %s", (_, html) => {
    expect(shown(html)).toBeNull();
  });
});
