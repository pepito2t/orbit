import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { MailView } from "../bindings";
import { createKeymap } from "../keymap/keymap";
import { notifyDataChanged } from "./blocks";
import { attachmentKind } from "./FileCard";
import { MailThread } from "./MailThread";
import { mailCommands } from "./mail-keys";
import { dismissToast, toast } from "./state";

afterEach(() => {
  clearMocks();
  dismissToast();
});

const message: MailView = {
  id: "m1",
  account_id: "acc",
  subject: "Pricing",
  from: { name: "Maya", address: "maya@x.ch" },
  reply_to: [],
  to: [{ name: null, address: "me@orbit.test" }],
  cc: [],
  sent_at: new Date().toISOString(),
  body: "The sheet.",
  attachments: [
    { name: "notes.txt", size: 10 },
    { name: "pricing.xlsx", size: 38_000 },
  ],
  truncated: false,
  seen: true,
  outgoing: false,
  draft: false,
  starred: false,
  labels: [],
};

function setup(download: () => unknown) {
  const asked: unknown[] = [];
  mockIPC((command, args) => {
    if (command === "mail_thread") return [message];
    if (command === "mail_accounts") return [];
    if (command === "download_mail_attachment") {
      asked.push(args);
      return download();
    }
    return null;
  });
  render(() => <MailThread id="t1" archived={false} />);
  return asked;
}

describe("MailThread attachments", () => {
  it("downloads the clicked attachment by its place in the message", async () => {
    const asked = setup(() => "/Downloads/pricing.xlsx");
    fireEvent.click(await screen.findByRole("button", { name: "Download pricing.xlsx" }));
    await waitFor(() => expect(toast()?.message).toBe("Saved to Downloads"));
    expect(asked).toEqual([{ message: "m1", index: 1 }]);
  });

  it("says so when the download fails", async () => {
    setup(() => {
      throw { kind: "invalid", message: "This message is no longer on the server." };
    });
    fireEvent.click(await screen.findByRole("button", { name: "Download notes.txt" }));
    await waitFor(() => expect(toast()?.tone).toBe("error"));
  });

  it("opens a file, asking first when the app says its type can run code", async () => {
    const asked: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_thread") {
        return [{ ...message, attachments: [{ name: "setup.exe", size: 10 }] }];
      }
      if (command === "open_mail_attachment") {
        asked.push(args);
        return (args as { confirmed: boolean }).confirmed;
      }
      return null;
    });
    render(() => <MailThread id="t1" archived={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open setup.exe" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open anyway" }));
    await waitFor(() =>
      expect(asked).toEqual([
        { message: "m1", index: 0, confirmed: false },
        { message: "m1", index: 0, confirmed: true },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("previews an image in the app", async () => {
    const url = "data:image/png;base64,iVBORw0KGgo=";
    mockIPC((command) => {
      if (command === "mail_thread") {
        return [{ ...message, attachments: [{ name: "Plan.PNG", size: 10 }] }];
      }
      return command === "preview_mail_attachment" ? url : null;
    });
    render(() => <MailThread id="t1" archived={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview Plan.PNG" }));
    expect((await screen.findByRole("img", { name: "Plan.PNG" })).getAttribute("src")).toBe(url);
  });

  it("names a file's kind from its extension", () => {
    expect(attachmentKind("Q1.XLSX")).toBe("sheet");
    expect(attachmentKind("scan.pdf")).toBe("pdf");
    expect(attachmentKind("README")).toBe("other");
  });
});

describe("MailThread order", () => {
  const older: MailView = {
    ...message,
    id: "m0",
    body: "First mail.",
    attachments: [],
    sent_at: "2026-01-01T10:00:00Z",
  };
  const newer: MailView = {
    ...message,
    id: "m1",
    body: "Latest reply.",
    attachments: [],
    sent_at: "2026-01-02T10:00:00Z",
  };

  it("shows the newest message first and keeps it in place when the data refreshes", async () => {
    let fetches = 0;
    mockIPC((command) => {
      if (command === "mail_thread") {
        fetches += 1;
        return [{ ...older }, { ...newer }];
      }
      if (command === "mail_accounts") return [];
      return null;
    });
    render(() => <MailThread id="t1" archived={false} />);
    const latest = await screen.findByText("Latest reply.");
    const first = screen.getByText("First mail.");
    expect(latest.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const before = fetches;
    notifyDataChanged();
    await waitFor(() => expect(fetches).toBeGreaterThan(before));
    await new Promise((settle) => setTimeout(settle, 50));
    expect(screen.getByText("Latest reply.")).toBe(latest);
  });
});

describe("MailThread reading", () => {
  const thread = (count: number, change: (index: number) => Partial<MailView> = () => ({})) =>
    Array.from(
      { length: count },
      (_, index): MailView => ({
        ...message,
        id: `m${index}`,
        body: `Body ${index}.`,
        html: `<p>Body ${index}.</p>`,
        attachments: [],
        sent_at: `2026-01-0${index + 1}T10:00:00Z`,
        ...change(index),
      }),
    );
  const show = (messages: () => MailView[]) => {
    let fetches = 0;
    mockIPC((command) => {
      if (command === "mail_thread") {
        fetches += 1;
        return messages();
      }
      return command === "mail_accounts" ? [{ email: "Me@orbit.test" }] : null;
    });
    const { container } = render(() => <MailThread id="t1" archived={false} />);
    return { frames: () => container.querySelectorAll("iframe"), fetches: () => fetches };
  };
  const refresh = async (fetches: () => number) => {
    const before = fetches();
    notifyDataChanged();
    await waitFor(() => expect(fetches()).toBeGreaterThan(before));
    await new Promise((settle) => setTimeout(settle, 50));
  };

  it("closes the older read messages of a long thread, without building their frames", async () => {
    let messages = thread(5, (index) => ({ seen: index !== 1 }));
    const { frames, fetches } = show(() => messages);
    const closed = await screen.findByRole("button", { name: /Maya.*Body 0\./ });
    expect(closed.getAttribute("aria-expanded")).toBe("false");
    expect(frames()).toHaveLength(2);
    const [newest] = frames();

    messages = [
      ...thread(5),
      { ...message, id: "m5", body: "Just in.", html: "", sent_at: "2026-01-06T10:00:00Z" },
    ];
    await refresh(fetches);
    expect(await screen.findByText("Just in.")).toBeTruthy();
    expect(frames()).toHaveLength(2);
    expect(frames()[0]).toBe(newest);

    fireEvent.click(closed);
    expect(frames()).toHaveLength(3);
    fireEvent.click(closed);
    expect(frames()).toHaveLength(2);
  });

  it("keeps every message of a short thread open", async () => {
    const { frames } = show(() => thread(3));
    await waitFor(() => expect(frames()).toHaveLength(3));
  });

  it("prints every message, the closed ones and their quotes included", async () => {
    const printed: string[] = [];
    const original = window.print;
    window.print = () => {
      printed.push(document.querySelector("[data-print-sheet]")?.textContent ?? "");
    };
    const quote = "Yes.\n\nOn Dec 7, 2026, Maya wrote:\n> Really?";
    show(() => thread(5, (index) => ({ html: "", body: index === 0 ? quote : `Body ${index}.` })));
    await screen.findByText("Body 4.");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Print" }));
    await waitFor(() => expect(printed).toHaveLength(1));
    for (const text of ["> Really?", "Body 1.", "Body 2.", "Body 3.", "Body 4."]) {
      expect(printed[0]).toContain(text);
    }
    window.print = original;
  });

  it("hides the quoted history behind a button, in text and in HTML", async () => {
    const quoted = "Yes.\n\nOn Dec 7, 2026, Maya wrote:\n> Really?";
    const html =
      '<p>No.</p><div>On Dec 7, 2026, Maya wrote:</div><blockquote type="cite">Sure?</blockquote>';
    const { frames } = show(() =>
      thread(2, (index) => (index === 0 ? { body: quoted, html: "" } : { html })),
    );
    const [inHtml, inText] = await screen.findAllByRole("button", { name: "Show quoted text" });
    expect(screen.queryByText(/Really\?/)).toBeNull();
    fireEvent.click(inText as HTMLElement);
    expect(screen.getByText(/Really\?/)).toBeTruthy();

    const frame = frames()[0] as HTMLIFrameElement;
    fireEvent.load(frame);
    const root = frame.contentDocument?.documentElement;
    fireEvent.click(inHtml as HTMLElement);
    expect(root?.hasAttribute("data-orbit-quote-shown")).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Hide quoted text" })[0] as HTMLElement);
    expect(root?.hasAttribute("data-orbit-quote-shown")).toBe(false);
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
  });

  it("names the recipients, and their full addresses on a click", async () => {
    show(() =>
      thread(1, () => ({
        to: [
          { name: null, address: "me@orbit.test" },
          { name: "Léa", address: "lea@x.ch" },
        ],
        cc: [{ name: "Paul", address: "paul@x.ch" }],
      })),
    );
    const recipients = await screen.findByRole("button", { name: "to me, Léa, Cc Paul" });
    expect(screen.queryByText(/paul@x\.ch/)).toBeNull();
    fireEvent.click(recipients);
    const article = recipients.closest("article") as HTMLElement;
    expect(within(article).getByText("Paul <paul@x.ch>")).toBeTruthy();
    expect(within(article).getByText("me@orbit.test, Léa <lea@x.ch>")).toBeTruthy();
  });
});

describe("MailThread keys outside Mail", () => {
  it("a thread opened as a page takes the mail keys, Shift+U and Shift+I included", async () => {
    const keymap = createKeymap(mailCommands);
    window.addEventListener("keydown", keymap.handleKeyDown);
    const calls: { command: string; args: unknown }[] = [];
    mockIPC((command, args) => {
      calls.push({ command, args });
      return command === "mail_thread" ? [message] : null;
    });
    render(() => (
      <article tabIndex={-1} aria-label="Page">
        <MailThread id="t1" archived={false} />
      </article>
    ));
    await screen.findByText("The sheet.");
    const page = screen.getByRole("article", { name: "Page" });
    page.focus();
    for (const key of [
      { key: "U", shiftKey: true },
      { key: "I", shiftKey: true },
      { key: "u" },
      { key: "s" },
    ]) {
      fireEvent.keyDown(page, key);
    }
    await waitFor(() =>
      expect(
        calls
          .filter((call) => ["set_mail_thread_seen", "star_mail_thread"].includes(call.command))
          .map((call) => [call.command, call.args]),
      ).toEqual([
        ["set_mail_thread_seen", { id: "t1", seen: false }],
        ["set_mail_thread_seen", { id: "t1", seen: true }],
        ["set_mail_thread_seen", { id: "t1", seen: false }],
        ["star_mail_thread", { id: "t1", starred: true }],
      ]),
    );
    window.removeEventListener("keydown", keymap.handleKeyDown);
  });
});
