import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { handleDrop } from "./drop";
import { MailCompose } from "./MailCompose";
import { setComposing } from "./mail";

afterEach(() => {
  setComposing(null);
  clearMocks();
});

describe("MailCompose", () => {
  it("labels each header field and tabs through them in order", async () => {
    mockIPC(() => []);
    render(() => <MailCompose />);
    setComposing({ to: "", cc: "", subject: "", replyTo: null });
    const to = await screen.findByRole("textbox", { name: "To" });
    await waitFor(() => expect(document.activeElement).toBe(to));
    expect(screen.getByText("To")).toBeTruthy();

    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Cc" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Subject" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
  });

  it("attaches dropped and picked files as chips and sends their paths", async () => {
    const sent: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
      if (command === "dropped_files")
        return (args as { paths: string[] }).paths.map((path) => ({
          path,
          name: path.split("/").pop(),
          size: 2048,
        }));
      if (command === "pick_files") return [{ path: "/tmp/b.txt", name: "b.txt", size: 10 }];
      if (command === "send_mail") {
        sent.push((args as { draft: unknown }).draft);
        return null;
      }
      return null;
    });
    render(() => <MailCompose />);
    setComposing({ to: "camille@example.com", cc: "", subject: "Budget", replyTo: null });
    const form = (await screen.findByRole("textbox", { name: "To" })).closest("form");
    if (!form) throw new Error("no form");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => form,
    });
    handleDrop(["/tmp/a.pdf"], 10, 10);
    Reflect.deleteProperty(document, "elementFromPoint");
    await screen.findByText("a.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    await screen.findByText("b.txt");

    fireEvent.click(screen.getByRole("button", { name: "Remove b.txt" }));
    await waitFor(() => expect(screen.queryByText("b.txt")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ attachments: ["/tmp/a.pdf"] });
  });

  it("sends from a server draft so it leaves the drafts once sent", async () => {
    const sent: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
      if (command === "send_mail") sent.push((args as { draft: unknown }).draft);
      return null;
    });
    render(() => <MailCompose />);
    setComposing({
      accountId: "acc",
      to: "ana@y.com",
      cc: "",
      subject: "Plan",
      replyTo: null,
      fromDraft: "d1",
    });
    await screen.findByRole("textbox", { name: "To" });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ from_draft: "d1", reply_to: null });
  });
});
