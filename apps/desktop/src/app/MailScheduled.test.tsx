import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { ScheduledMail_Serialize as ScheduledMail } from "../bindings";
import { MailScheduled } from "./MailScheduled";
import { composing, setComposing } from "./mail";

afterEach(() => {
  setComposing(null);
  clearMocks();
});

const scheduled: ScheduledMail = {
  id: "q1",
  draft: {
    account_id: "acc",
    to: "ana@y.com",
    cc: "",
    bcc: "",
    subject: "Plan",
    text: "Monday it is",
    html: "<p><strong>Hi</strong></p>",
    reply_to: null,
    attachments: ["/tmp/a.pdf"],
    from_draft: null,
  },
  send_at: "2030-01-07T08:00:00Z",
  error: null,
};

function mockOutbox(): string[] {
  const calls: string[] = [];
  mockIPC(
    (command) => {
      calls.push(command);
      if (command === "scheduled_mail") return [scheduled];
      if (command === "scheduled_mail_files")
        return [{ path: "/tmp/a.pdf", name: "a.pdf", size: 10, keeps_metadata: false }];
      return true;
    },
    { shouldMockEvents: true },
  );
  return calls;
}

describe("MailScheduled", () => {
  it("lists what waits and reopens a message to edit with its files", async () => {
    mockOutbox();
    render(() => <MailScheduled />);
    fireEvent.click(await screen.findByRole("button", { name: "Scheduled (1)" }));
    expect(await screen.findByText("Plan")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(composing()).not.toBeNull());
    expect(composing()).toMatchObject({
      to: "ana@y.com",
      text: "Monday it is",
      html: "<p><strong>Hi</strong></p>",
      replacing: "q1",
      attachments: [{ name: "a.pdf" }],
    });
  });

  it("sends now, and cancels only after asking", async () => {
    const calls = mockOutbox();
    render(() => <MailScheduled />);
    fireEvent.click(await screen.findByRole("button", { name: "Scheduled (1)" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send now" }));
    await waitFor(() => expect(calls).toContain("send_scheduled_now"));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(calls).not.toContain("unsend_mail");
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls).toContain("unsend_mail"));
  });

  it("opens the list from a trigger of the caller's own, such as a menu entry", async () => {
    mockOutbox();
    render(() => (
      <MailScheduled>
        {(count, open) => (
          <button type="button" onClick={open}>
            {`Waiting ${count()}`}
          </button>
        )}
      </MailScheduled>
    ));
    fireEvent.click(await screen.findByRole("button", { name: "Waiting 1" }));
    expect(await screen.findByText("Plan")).toBeTruthy();
  });
});
