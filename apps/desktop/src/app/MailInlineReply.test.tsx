import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { MailView } from "../bindings";
import { MailInlineReply } from "./MailInlineReply";
import { composing, setComposing } from "./mail";

const received: MailView = {
  id: "m1",
  account_id: "acc",
  subject: "Pricing",
  from: { name: "Maya", address: "maya@x.ch" },
  reply_to: [],
  to: [{ name: null, address: "me@orbit.test" }],
  cc: [],
  sent_at: new Date().toISOString(),
  body: "Numbers look right.",
  html: null,
  attachments: [],
  truncated: false,
  seen: true,
  outgoing: false,
  draft: false,
  starred: false,
  labels: [],
};

afterEach(() => {
  setComposing(null);
  clearMocks();
});

function setup(messages: MailView[] = [received]) {
  const queued: unknown[] = [];
  mockIPC((command, args) => {
    if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
    if (command === "unsend_mail") return true;
    if (command === "queue_mail") {
      queued.push((args as { draft: unknown }).draft);
      return "q1";
    }
    return null;
  });
  render(() => <MailInlineReply threadId="t1" messages={messages} />);
  return queued;
}

describe("MailInlineReply", () => {
  it("answers the last received message through the composer's send path", async () => {
    const queued = setup();
    const box = await screen.findByRole("textbox", { name: "Reply" });
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    fireEvent.input(box, { target: { value: "See you at 11:00" } });
    fireEvent.click(send);
    await waitFor(() => expect(queued).toHaveLength(1));
    expect(queued[0]).toMatchObject({
      account_id: "acc",
      to: "Maya <maya@x.ch>",
      subject: "Re: Pricing",
      reply_to: "m1",
    });
    expect((queued[0] as { text: string }).text).toMatch(
      /^See you at 11:00\n\nOn .+, Maya wrote:\n> Numbers look right\.$/,
    );
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(""));

    expect((await screen.findByRole("status")).textContent).toContain("Sending in 5 s");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(composing()?.text).toMatch(/^See you at 11:00\n\nOn .+ wrote:/));
    expect(composing()).toMatchObject({ signed: false, quote: undefined });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("quotes an HTML original with its formatting", async () => {
    const queued = setup([{ ...received, html: "<h1>Numbers</h1>" }]);
    fireEvent.input(await screen.findByRole("textbox", { name: "Reply" }), {
      target: { value: "Ok" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(queued).toHaveLength(1));
    expect(queued[0]).toMatchObject({
      text: expect.stringMatching(/^Ok\n\nOn .+:\n> Numbers$/),
      html: expect.stringContaining("<h1>Numbers</h1></blockquote>"),
    });
  });

  it("opens the full composer with what was typed", async () => {
    setup();
    const box = await screen.findByRole("textbox", { name: "Reply" });
    fireEvent.input(box, { target: { value: "Draft" } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Send later" }));
    await user.click(await screen.findByRole("menuitem", { name: "Open in the composer" }));
    expect(composing()).toMatchObject({ text: "Draft", replyTo: "m1" });
  });

  it("replies to everyone when asked, the user's own address left out", async () => {
    const queued = setup([
      {
        ...received,
        cc: [
          { name: null, address: "leo@z.io" },
          { name: null, address: "ME@orbit.test" },
        ],
      },
    ]);
    const box = await screen.findByRole("textbox", { name: "Reply" });
    fireEvent.click(await screen.findByRole("button", { name: "Reply all" }));
    fireEvent.input(box, { target: { value: "Thanks all" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(queued).toHaveLength(1));
    expect(queued[0]).toMatchObject({ to: "Maya <maya@x.ch>", cc: "leo@z.io", bcc: "" });
  });

  it("offers no reply all when the sender is the only other person", async () => {
    setup();
    await screen.findByRole("textbox", { name: "Reply" });
    expect(screen.queryByRole("button", { name: "Reply all" })).toBeNull();
  });

  it("adds a bare address after the selection, since the mail is plain text", async () => {
    setup();
    const box = (await screen.findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
    fireEvent.input(box, { target: { value: "See the docs" } });
    box.setSelectionRange(8, 12);
    fireEvent.click(screen.getByRole("button", { name: "Insert a link" }));
    expect(box.value).toBe("See the docs https://");
    await waitFor(() => expect(box.selectionStart).toBe(21));
  });

  it("grows with the text, up to a limit", async () => {
    setup();
    const box = await screen.findByRole("textbox", { name: "Reply" });
    const typed = (value: string, height: number) => {
      Object.defineProperty(box, "scrollHeight", { configurable: true, value: height });
      fireEvent.input(box, { target: { value } });
    };
    typed("One\nTwo\nThree", 72);
    expect(box.style.height).toBe("72px");
    typed("A long answer", 900);
    expect(box.style.height).toBe("240px");
  });

  it("keeps what was typed as the conversation's draft and gives it back on return", async () => {
    const saves: unknown[] = [];
    const discarded: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
      if (command === "mail_draft") {
        return (args as { id: string }).id === "t2" ? JSON.stringify({ text: "Earlier" }) : null;
      }
      if (command === "save_mail_draft") saves.push(args);
      if (command === "discard_mail_draft") discarded.push(args);
      return null;
    });
    const [thread, setThread] = createSignal("t1");
    render(() => <MailInlineReply threadId={thread()} messages={[received]} />);
    const box = (await screen.findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
    fireEvent.input(box, { target: { value: "Half a reply" } });

    // Another conversation: the text is saved for t1 at once, and t2 gets its own back.
    setThread("t2");
    await waitFor(() => expect(box.value).toBe("Earlier"));
    expect(saves).toEqual([
      expect.objectContaining({
        id: "t1",
        inline: true,
        push: false,
        state: '{"text":"Half a reply"}',
      }),
    ]);

    fireEvent.input(box, { target: { value: "" } });
    setThread("t1");
    await waitFor(() => expect(discarded).toEqual([{ id: "t2" }]));
  });
});
