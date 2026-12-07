import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatView } from "../bindings";
import { AgentChat } from "./AgentChat";
import { describeCall, handleAgentEvent } from "./agents";
import { composing, setComposing } from "./mail";

afterEach(() => {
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
    { role: "user", text: "Résume la semaine", tool: null, input: null, error: false },
    {
      role: "assistant",
      text: "<img src=x onerror=alert(1)> Deux tâches :",
      tool: null,
      input: null,
      error: false,
    },
  ],
  pending: [
    {
      id: "t2",
      name: "create_task",
      input: '{\n  "title": "Valider le budget"\n}',
      target: null,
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
    const card = await screen.findByRole("alertdialog", { name: "Action à confirmer" });
    expect(card.textContent).toContain("Créer la tâche « Valider le budget »");
    // Model text is text: no element is created from it.
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(/Deux tâches/).textContent).toContain("<img");

    fireEvent.keyDown(card, { key: "y" });
    await waitFor(() => expect(answers).toEqual([{ chatId: "c1", callId: "t2", approve: true }]));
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
      "Préparer un mail à a@x.com, b@x.com",
    );
    expect(describeCall("create_doc", "not json")).toBe("Créer le doc");
  });

  it("names the block a change targets", () => {
    expect(describeCall("update_task", '{"id":"x"}', "Valider le budget")).toBe(
      "Modifier la tâche « Valider le budget »",
    );
    expect(describeCall("append_to_doc", '{"id":"x"}', "Plan")).toBe("Ajouter du texte à « Plan »");
    expect(describeCall("update_task", '{"id":"x"}', null)).toBe("Modifier une tâche");
  });
});
