import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeSetting } from "../settings/settings-file";
import { handleDrop } from "./drop";
import { MailCompose } from "./MailCompose";
import { composing, setComposing, UNDO_SEND } from "./mail";
import { tomorrowAt } from "./reminders";
import { toast } from "./state";

afterEach(() => {
  setComposing(null);
  writeSetting(UNDO_SEND, null);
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
      if (command === "queue_mail") {
        sent.push((args as { draft: unknown }).draft);
        return "q1";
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
    writeSetting(UNDO_SEND, 0);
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

  it("holds a sent message for undo, and undo reopens it as it was", async () => {
    const calls: { command: string; args: unknown }[] = [];
    mockIPC((command, args) => {
      calls.push({ command, args });
      if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
      if (command === "queue_mail") return "q1";
      if (command === "unsend_mail") return true;
      return null;
    });
    render(() => <MailCompose />);
    setComposing({ accountId: "acc", to: "ana@y.com", cc: "", subject: "Plan", replyTo: null });
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Message" }), "See you");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(composing()).toBeNull());
    expect(calls.some((call) => call.command === "send_mail")).toBe(false);

    const undo = toast()?.actions?.find((action) => action.label === "Undo");
    if (!undo) throw new Error("no undo");
    undo.run();
    await waitFor(() => expect(composing()).not.toBeNull());
    expect(calls.find((call) => call.command === "unsend_mail")?.args).toEqual({ id: "q1" });
    const text = await screen.findByRole("textbox", { name: "Message" });
    expect((text as HTMLTextAreaElement).value).toBe("See you");
  });

  it("schedules a message for later instead of sending it", async () => {
    const queued: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
      if (command === "queue_mail") queued.push(args);
      return command === "queue_mail" ? "q1" : null;
    });
    render(() => <MailCompose />);
    setComposing({ accountId: "acc", to: "ana@y.com", cc: "", subject: "Plan", replyTo: null });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Send later" }));
    await user.click(await screen.findByRole("menuitem", { name: "Tomorrow, 9:00" }));
    await waitFor(() => expect(composing()).toBeNull());
    expect(queued).toEqual([expect.objectContaining({ sendAt: tomorrowAt(9).toISOString() })]);
  });

  it("sending an edited scheduled message takes the original out first", async () => {
    const calls: string[] = [];
    let original = true;
    mockIPC((command) => {
      calls.push(command);
      if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
      if (command === "unsend_mail") return original;
      return command === "queue_mail" ? "q2" : null;
    });
    render(() => <MailCompose />);
    setComposing({
      accountId: "acc",
      to: "ana@y.com",
      cc: "",
      subject: "Plan",
      replyTo: null,
      replacing: "q1",
    });
    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    await waitFor(() => expect(composing()).toBeNull());
    expect(calls.filter((call) => call.endsWith("_mail"))).toEqual(["unsend_mail", "queue_mail"]);

    original = false;
    calls.length = 0;
    setComposing({
      accountId: "acc",
      to: "ana@y.com",
      cc: "",
      subject: "Plan",
      replyTo: null,
      replacing: "q9",
    });
    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Too late: the message is already sent.",
    );
    expect(calls).not.toContain("queue_mail");
  });

  it("asks before closing over unsent text, and closes at once when nothing changed", async () => {
    mockIPC(() => []);
    render(() => <MailCompose />);
    setComposing({ to: "ana@y.com", cc: "", subject: "Plan", replyTo: null });
    const message = await screen.findByRole("textbox", { name: "Message" });
    const user = userEvent.setup();
    await user.type(message, "Hello");
    await user.keyboard("{Escape}");
    await screen.findByText("Discard this message?");
    expect(composing()).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByText("Discard this message?")).toBeNull());
    expect(composing()).not.toBeNull();
    // The closing dialog unhides the page asynchronously: wait for the textbox to be reachable.
    const kept = await screen.findByRole("textbox", { name: "Message" });
    expect((kept as HTMLTextAreaElement).value).toBe("Hello");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard message" }));
    await waitFor(() => expect(composing()).toBeNull());

    setComposing({ to: "ana@y.com", cc: "", subject: "Plan", replyTo: null });
    await screen.findByRole("textbox", { name: "Message" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(composing()).toBeNull());
    expect(screen.queryByText("Discard this message?")).toBeNull();
  });
});

describe("MailCompose size", () => {
  const handle = (axes: string) => document.querySelector(`[data-resize="${axes}"]`) as HTMLElement;
  const dialog = () => screen.getByRole("dialog");

  beforeEach(() => {
    localStorage.clear();
    HTMLElement.prototype.setPointerCapture = () => {};
    window.innerWidth = 1600;
    window.innerHeight = 1200;
  });

  const open = async () => {
    mockIPC(() => []);
    render(() => <MailCompose />);
    setComposing({ to: "", cc: "", subject: "", replyTo: null });
    await screen.findByRole("textbox", { name: "To" });
  };

  it("resizes from the corner and remembers the size", async () => {
    await open();
    expect(dialog().style.width).toBe("672px");
    fireEvent.pointerDown(handle("both"), { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle("both"), { clientX: 150, clientY: 130, pointerId: 1 });
    fireEvent.pointerUp(handle("both"), { pointerId: 1 });
    expect(dialog().style.width).toBe("772px");
    expect(dialog().style.height).toBe("620px");
    expect(JSON.parse(localStorage.getItem("orbit.size.mail-compose") ?? "")).toEqual({
      width: 772,
      height: 620,
    });
  });

  it("never gets smaller than 480x360", async () => {
    await open();
    fireEvent.pointerDown(handle("both"), { clientX: 500, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(handle("both"), { clientX: 0, clientY: 0, pointerId: 1 });
    expect(dialog().style.width).toBe("480px");
    expect(dialog().style.height).toBe("360px");
  });

  it("maximizes and restores from the button and a double-click on the header", async () => {
    await open();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Maximize" }));
    expect(dialog().style.width).toContain("100vw");
    expect(handle("both")).toBeNull();
    await user.dblClick(screen.getByText("New message"));
    expect(dialog().style.width).toBe("672px");
    expect(screen.getByRole("button", { name: "Maximize" })).toBeTruthy();
  });
});
