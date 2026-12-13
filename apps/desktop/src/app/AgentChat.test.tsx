import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatView } from "../bindings";
import { setLanguage } from "../i18n";
import { AgentChat, duration } from "./AgentChat";
import { callChanges, describeCall, handleAgentEvent } from "./agents";
import { composing, setComposing } from "./mail";

afterEach(() => {
  setLanguage("system");
  clearMocks();
  setComposing(null);
});

const view: ChatView = {
  id: "c1",
  title: "Mails de Camille",
  provider: "Anthropic",
  model: "claude-opus-5-5",
  running: true,
  entries: [
    { role: "user", text: "Résume la semaine", tool: null, input: null, error: false, at: 0 },
    {
      role: "assistant",
      text: "<img src=x onerror=alert(1)> Deux tâches :",
      tool: null,
      input: null,
      error: false,
      at: 1,
    },
  ],
  pending: [
    {
      id: "t2",
      name: "create_task",
      input: '{\n  "title": "Valider le budget"\n}',
      target: null,
      before: null,
    },
  ],
};

describe("AgentChat", () => {
  it("asks before a write and answers with the call id only", async () => {
    const answers: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "agent_chat") return view;
      if (command === "agent_skills") return [];
      if (command === "answer_agent_call") answers.push(args);
      return null;
    });
    render(() => <AgentChat id="c1" />);
    const card = await screen.findByRole("alertdialog", { name: "Action to confirm" });
    expect(card.textContent).toContain("Create task “Valider le budget”");
    // Model text is text: no element is created from it.
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(/Deux tâches/).textContent).toContain("<img");

    fireEvent.keyDown(card, { key: "y" });
    await waitFor(() => expect(answers).toEqual([{ chatId: "c1", callId: "t2", approve: true }]));
  });

  it("shows what a write sets, and Adjust refuses it and hands over the composer", async () => {
    const answers: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "agent_chat") return view;
      if (command === "agent_skills") return [];
      if (command === "answer_agent_call") answers.push(args);
      return null;
    });
    render(() => <AgentChat id="c1" />);
    const changes = await screen.findByRole("list", { name: "Changes" });
    expect(changes.textContent).toContain("Title: Valider le budget");

    fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
    await waitFor(() => expect(answers).toEqual([{ chatId: "c1", callId: "t2", approve: false }]));
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Message to the agent" }),
    );
  });

  it("switches the chat to its provider's fast model, and hides Fast where there is none", async () => {
    const switched: unknown[] = [];
    let fast: boolean | null = false;
    mockIPC((command, args) => {
      if (command === "agent_chat") return { ...view, fast };
      if (command === "agent_skills") return [];
      if (command === "set_agent_chat_fast") switched.push(args);
      return null;
    });
    const { unmount } = render(() => <AgentChat id="c1" />);
    const chip = await screen.findByRole("button", { name: "Fast" });
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(chip);
    await waitFor(() => expect(switched).toEqual([{ id: "c1", fast: true }]));
    unmount();

    fast = null;
    render(() => <AgentChat id="c1" />);
    await screen.findByRole("list", { name: "Changes" });
    expect(screen.queryByRole("button", { name: "Fast" })).toBeNull();
  });

  it("sums up a run of tool calls in one card naming what they read", async () => {
    const tool = (name: string, text: string) => ({
      role: "tool",
      text,
      tool: name,
      input: "{}",
      error: false,
      at: 1,
    });
    mockIPC((command) => {
      if (command === "agent_chat")
        return {
          ...view,
          pending: [],
          entries: [
            view.entries[0],
            tool("list_tasks", '[{"title":"Not a document read"}]'),
            tool("mcp__orbit__read_block", '{"id":"a","kind":"doc","title":"Plan","markdown":"…'),
            tool("read_block", '{"id":"b","title":"Deck \\"v2\\""}'),
            view.entries[1],
          ],
        };
      if (command === "agent_skills") return [];
      return null;
    });
    render(() => <AgentChat id="c1" />);
    const card = await screen.findByText("Listed the tasks · Read 2 documents");
    expect(card.closest("summary")?.textContent).toContain('Plan · Deck "v2"');
  });

  it("says how long a step took, shortest form first", () => {
    expect(duration(1_200)).toBe("1.2s");
    expect(duration(14_400)).toBe("14s");
    expect(duration(59_700)).toBe("1m 0s");
    expect(duration(125_000)).toBe("2m 5s");
  });

  it("speaks French when the language is switched", async () => {
    mockIPC((command) =>
      command === "agent_chat" ? view : command === "agent_skills" ? [] : null,
    );
    setLanguage("fr");
    render(() => <AgentChat id="c1" />);
    const card = await screen.findByRole("alertdialog", { name: "Action à confirmer" });
    expect(card.textContent).toContain("Créer la tâche « Valider le budget »");
    expect(describeCall("create_doc", "{}")).toBe("Créer un doc");
    setLanguage("en");
    expect(describeCall("create_doc", "{}")).toBe("Create doc");
  });

  it("opens an agent's draft in the composer, marked, never sent", () => {
    handleAgentEvent({
      chat_id: "c1",
      kind: "draft",
      text: null,
      call: null,
      draft: { to: "camille@x.com", cc: "", subject: "Budget", body: "Bonjour" },
    });
    expect(composing()).toMatchObject({
      to: "camille@x.com",
      text: "Bonjour",
      byAgent: true,
      replyTo: null,
    });
  });

  it("describes a draft by its recipients", () => {
    expect(describeCall("draft_email", '{"to":["a@x.com","b@x.com"]}')).toBe(
      "Draft an email to a@x.com, b@x.com",
    );
    expect(describeCall("create_doc", "not json")).toBe("Create doc");
  });

  it("shows a replaced field as its old line then its new one, an added field as new only", () => {
    const input = JSON.stringify({ id: "x", status: "done", priority: "high", due: "2026-12-20" });
    const before = JSON.stringify({ title: "Budget", status: "todo", priority: null, due: null });
    expect(callChanges(input, before)).toEqual([
      { removed: true, text: "Status: todo" },
      { removed: false, text: "Status: done" },
      { removed: false, text: "Priority: high" },
      { removed: false, text: "Due: 2026-12-20" },
    ]);
    expect(callChanges(JSON.stringify({ status: "todo" }), before)).toEqual([
      { removed: false, text: "Status: todo" },
    ]);
  });

  it("names the block a change targets", () => {
    expect(describeCall("update_task", '{"id":"x"}', "Valider le budget")).toBe(
      "Update task “Valider le budget”",
    );
    expect(describeCall("append_to_doc", '{"id":"x"}', "Plan")).toBe("Add text to “Plan”");
    expect(describeCall("update_task", '{"id":"x"}', null)).toBe("Update a task");
  });

  it("answers again or branches from an answer once the agent is done", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      if (command === "agent_chat")
        return { ...view, running: false, pending: [], orchestrator: null };
      if (command === "agent_skills") return [];
      if (command === "regenerate_agent_message" || command === "branch_agent_chat") {
        calls.push([command, args]);
        return command === "branch_agent_chat" ? "c2" : null;
      }
      return null;
    });
    let opened: string | null = null;
    render(() => <AgentChat id="c1" onOpenChat={(id) => (opened = id)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Regenerate" }));
    fireEvent.click(screen.getByRole("button", { name: "Branch from here" }));
    await waitFor(() => expect(opened).toBe("c2"));
    expect(calls).toEqual([
      ["regenerate_agent_message", expect.objectContaining({ chatId: "c1" })],
      ["branch_agent_chat", { chatId: "c1", at: 1 }],
    ]);
  });
});
