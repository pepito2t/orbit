import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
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

  it("puts the picked emoji where the cursor is", async () => {
    setup();
    const box = (await screen.findByRole("textbox", { name: "Reply" })) as HTMLTextAreaElement;
    fireEvent.input(box, { target: { value: "Thanks !" } });
    box.setSelectionRange(7, 7);
    fireEvent.click(screen.getByRole("button", { name: "Insert an emoji" }));
    fireEvent.click(await screen.findByRole("button", { name: "🙏" }));
    expect(box.value).toBe("Thanks 🙏!");
  });
});
