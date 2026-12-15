import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeSetting } from "../settings/settings-file";
import { handleDrop } from "./drop";
import { MailCompose, reopenDraft } from "./MailCompose";
// Loaded on demand by the composer: loading it here first keeps the tests from waiting for it.
import "./MailEditor";
import { composing, SAVE_DELAY_MS, setComposing, setSignature, UNDO_SEND } from "./mail";
import { mailBody, textToHtml } from "./mail-body";
import { tomorrowAt } from "./reminders";
import { toast } from "./state";

/** The message editor, once loaded, and the text it would send. */
async function messageEditor() {
  const box = await screen.findByRole("textbox", { name: "Message" });
  const { editor } = box as unknown as { editor: Editor };
  return { box, editor, text: () => mailBody(editor.getHTML()).text };
}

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
    const to = await screen.findByRole("combobox", { name: "To" });
    await waitFor(() => expect(document.activeElement).toBe(to));
    await messageEditor();
    expect(screen.getByText("To")).toBeTruthy();

    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Cc" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Bcc" }));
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
    const form = (await screen.findByRole("combobox", { name: "To" })).closest("form");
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

  it("sends Bcc recipients apart once the Bcc row is opened", async () => {
    const sent: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
      if (command !== "queue_mail") return null;
      sent.push((args as { draft: unknown }).draft);
      return "q1";
    });
    render(() => <MailCompose />);
    setComposing({ accountId: "acc", to: "ana@y.com", cc: "", subject: "Plan", replyTo: null });
    await screen.findByRole("combobox", { name: "To" });
    expect(screen.queryByRole("combobox", { name: "Bcc" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Bcc" }));
    const bcc = await screen.findByRole("combobox", { name: "Bcc" });
    fireEvent.input(bcc, { target: { value: "boss@y.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ to: "ana@y.com", bcc: "boss@y.com" });
  });

  it("downloads a forwarded message's files as removable chips before sending", async () => {
    const asked: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
      if (command === "forward_mail_files") {
        asked.push(args);
        return [{ path: "/tmp/fwd/a.pdf", name: "a.pdf", size: 3 }];
      }
      return null;
    });
    render(() => <MailCompose />);
    setComposing({
      accountId: "acc",
      to: "",
      cc: "",
      subject: "Fwd: Plan",
      replyTo: null,
      quote: textToHtml("\nForwarded"),
      forwarding: "m1",
    });
    await screen.findByText("a.pdf");
    expect(asked).toEqual([{ message: "m1" }]);
    expect(screen.getByRole("dialog", { name: "Forward" })).toBeTruthy();
    expect((await messageEditor()).text()).toBe("\n\nForwarded");
    fireEvent.click(screen.getByRole("button", { name: "Remove a.pdf" }));
    await waitFor(() => expect(screen.queryByText("a.pdf")).toBeNull());
  });

  it("switches the signature with the From account until the user writes", async () => {
    setSignature("a", "Work sig");
    setSignature("b", "Home sig");
    mockIPC((command) =>
      command === "mail_accounts"
        ? [
            { id: "a", email: "a@orbit.test" },
            { id: "b", email: "b@orbit.test" },
          ]
        : null,
    );
    render(() => <MailCompose />);
    setComposing({ accountId: "a", to: "", cc: "", subject: "", replyTo: null, signed: true });
    const { editor, text } = await messageEditor();
    expect(text()).toBe("\n\n-- \nWork sig");
    const from = (await screen.findByRole("combobox", { name: "From" })) as HTMLSelectElement;
    fireEvent.change(from, { target: { value: "b" } });
    await waitFor(() => expect(text()).toBe("\n\n-- \nHome sig"));
    editor.commands.insertContentAt(1, "Hi");
    fireEvent.change(from, { target: { value: "a" } });
    expect(text()).toBe("Hi\n\n-- \nHome sig");
    setSignature("a", "");
    setSignature("b", "");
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
    await screen.findByRole("combobox", { name: "To" });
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
    const { editor } = await messageEditor();
    editor.commands.insertContent("See <strong>you</strong>");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(composing()).toBeNull());
    expect(calls.some((call) => call.command === "send_mail")).toBe(false);
    expect(calls.find((call) => call.command === "queue_mail")?.args).toMatchObject({
      draft: { text: "See you", html: expect.stringContaining("See <strong>you</strong>") },
    });

    const undo = toast()?.actions?.find((action) => action.label === "Undo");
    if (!undo) throw new Error("no undo");
    undo.run();
    await waitFor(() => expect(composing()).not.toBeNull());
    expect(calls.find((call) => call.command === "unsend_mail")?.args).toEqual({ id: "q1" });
    expect((await messageEditor()).editor.getHTML()).toBe("<p>See <strong>you</strong></p>");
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

  it("keeps what was written as a draft when closed, saved and pushed to the server", async () => {
    const saves: { id: string; draft: { text: string }; inline: boolean; push: boolean }[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
      if (command === "save_mail_draft") saves.push(args as (typeof saves)[number]);
      return null;
    });
    render(() => <MailCompose />);
    setComposing({ accountId: "acc", to: "ana@y.com", cc: "", subject: "Plan", replyTo: null });
    const { editor } = await messageEditor();
    const user = userEvent.setup();
    editor.commands.insertContent("Hello");
    // Saved on its own once typing pauses.
    await screen.findByText("Saved", undefined, { timeout: 8000 });
    expect(saves.at(-1)).toMatchObject({ draft: { text: "Hello" }, inline: false, push: false });

    await user.keyboard("{Escape}");
    await waitFor(() => expect(composing()).toBeNull());
    expect(screen.queryByText("Discard this message?")).toBeNull();
    expect(saves.at(-1)).toMatchObject({ draft: { text: "Hello" }, push: true });
    expect(new Set(saves.map((save) => save.id)).size).toBe(1);
  }, 15_000);

  it("throws a saved draft away only through Discard draft", async () => {
    const calls: { command: string; args: unknown }[] = [];
    mockIPC((command, args) => {
      calls.push({ command, args });
      return command === "mail_accounts" ? [{ id: "acc", email: "me@orbit.test" }] : null;
    });
    render(() => <MailCompose />);
    setComposing({
      accountId: "acc",
      to: "ana@y.com",
      cc: "",
      subject: "Plan",
      replyTo: null,
      text: "Saved before",
      restored: true,
      draftId: "local1",
    });
    await screen.findByText("Saved");
    fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
    await screen.findByText("Discard this message?");
    const confirm = await screen.findAllByRole("button", { name: "Discard draft" });
    fireEvent.click(confirm.at(-1) as HTMLElement);
    await waitFor(() => expect(composing()).toBeNull());
    await waitFor(() =>
      expect(calls.find((call) => call.command === "discard_mail_draft")?.args).toEqual({
        id: "local1",
      }),
    );
    expect(calls.some((call) => call.command === "save_mail_draft")).toBe(false);
  });

  it("closes at once, saving nothing, when nothing changed", async () => {
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      return null;
    });
    render(() => <MailCompose />);
    setComposing({ to: "ana@y.com", cc: "", subject: "Plan", replyTo: null });
    await screen.findByRole("textbox", { name: "Message" });
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(composing()).toBeNull());
    expect(calls).not.toContain("save_mail_draft");
  });

  it("reopens a draft saved before formatting existed, unsent and unsaved again", async () => {
    const saves: unknown[] = [];
    mockIPC((command) => {
      if (command === "save_mail_draft") saves.push(command);
      return command === "mail_accounts" ? [{ id: "acc", email: "me@orbit.test" }] : null;
    });
    const init = { to: "", cc: "", subject: "", replyTo: null, signed: true, quote: "\n\nOld" };
    const state = { init, accountId: "acc", to: "ana@y.com", cc: "", bcc: "", subject: "Plan" };
    const text = "Hi <all>\n\n-- \nMe\n\nOn Monday, Ana wrote:\n> Salut";
    const draft = reopenDraft(JSON.stringify({ ...state, text, attachments: [] }), "local1");
    render(() => <MailCompose />);
    setComposing(draft);
    expect((await messageEditor()).text()).toBe(text);
    expect(screen.getByRole("status").textContent).toBe("Saved");
    await new Promise((resolve) => setTimeout(resolve, SAVE_DELAY_MS + 200));
    expect(saves).toEqual([]);
  });

  it("keeps what is changed in a reopened draft", async () => {
    mockIPC(() => []);
    render(() => <MailCompose />);
    setComposing({ to: "", cc: "", subject: "Plan", replyTo: null, restored: true, draftId: "d" });
    const { editor, text } = await messageEditor();
    editor.commands.insertContent("Hello");
    const subject = screen.getByRole("textbox", { name: "Subject" }) as HTMLInputElement;
    fireEvent.input(subject, { target: { value: "New plan" } });
    expect(subject.value).toBe("New plan");
    expect(text()).toBe("Hello");
  });

  it("announces only the formatting it can't keep", async () => {
    mockIPC(() => []);
    render(() => <MailCompose />);
    const init = { to: "", cc: "", subject: "", replyTo: null, html: "<p><b>Hi</b></p>" };
    setComposing({ ...init, formattingDropped: true });
    expect((await messageEditor()).editor.getHTML()).toBe("<p><strong>Hi</strong></p>");
    expect(screen.getByRole("note").textContent).toContain("can't be kept");
    setComposing(init);
    await waitFor(() => expect(screen.queryByRole("note")).toBeNull());
  });

  it("turns typed and suggested recipients into chips", async () => {
    const sent: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [{ id: "acc", email: "me@orbit.test" }];
      if (command === "mail_contacts") return [{ name: "Priya Shah", address: "priya@x.com" }];
      if (command !== "queue_mail") return null;
      sent.push((args as { draft: unknown }).draft);
      return "q1";
    });
    render(() => <MailCompose />);
    setComposing({ accountId: "acc", to: "", cc: "", subject: "Plan", replyTo: null });
    const to = await screen.findByRole("combobox", { name: "To" });
    const user = userEvent.setup();
    await user.type(to, "pri");
    await user.keyboard("{Enter}");
    await user.type(to, "ana@y.com,");
    expect(screen.getByText("Priya Shah")).toBeTruthy();
    expect(screen.getByText("ana@y.com")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ to: "Priya Shah <priya@x.com>, ana@y.com" });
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
    await screen.findByRole("combobox", { name: "To" });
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
