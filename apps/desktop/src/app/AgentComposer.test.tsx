import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AgentComposer, type AgentMessage } from "./AgentComposer";
import { setSettingsOpen, settingsOpen } from "./state";

afterEach(() => clearMocks());

describe("AgentComposer", () => {
  it("leaves the field on Escape so single-key shortcuts work again", () => {
    mockIPC(() => []);
    render(() => <AgentComposer placeholder="…" onSend={async () => true} />);
    const field = screen.getByRole("textbox", { name: "Message to the agent" });
    field.focus();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.activeElement).not.toBe(field);
  });

  it("offers to allow what a suggestion needs, and only then", async () => {
    const config = {
      id: "p1",
      label: "Claude Code",
      kind: "claude_code",
      base_url: "",
      model: "",
      reads_mail: false,
      reads_calendar: false,
      reads_messages: false,
    };
    const saved: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "ai_providers") {
        return [{ config: { ...config, reads_mail: saved.length > 0 }, has_key: false }];
      }
      if (command === "save_ai_provider") {
        saved.push((args as { config: unknown }).config);
        return config;
      }
      return [];
    });
    render(() => (
      <AgentComposer
        placeholder="…"
        chooseProvider
        suggestions={[
          { text: "Summarize my unread mail", needs: "reads_mail" },
          { text: "What's due this week?" },
        ]}
        onSend={async () => true}
      />
    ));
    await screen.findByRole("button", { name: "Claude Code" });
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Summarize my unread mail" }));
    expect(screen.getByText(/Claude Code can't read your mail yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Allow" })).toBeNull());
    expect(saved).toEqual([{ ...config, reads_mail: true }]);
  });

  it("references a block with @, attaches a skill with / and sends both", async () => {
    mockIPC((command) => {
      if (command === "agent_skills") return [{ name: "hebdo", instructions: "Format court." }];
      if (command === "search_blocks") {
        return [
          {
            id: "d1",
            kind: "doc",
            title: "Budget 2027",
            created_at: "",
            updated_at: "",
            archived_at: null,
            done_at: null,
          },
        ];
      }
      return null;
    });
    const sent: AgentMessage[] = [];
    render(() => (
      <AgentComposer
        placeholder="Sur quoi on travaille ?"
        onSend={async (message) => {
          sent.push(message);
          return true;
        }}
      />
    ));
    const field = screen.getByRole("textbox", {
      name: "Message to the agent",
    }) as HTMLTextAreaElement;

    const type = (value: string) => {
      field.value = value;
      field.setSelectionRange(value.length, value.length);
      fireEvent.input(field);
    };
    type("/heb");
    await screen.findByRole("option", { name: /hebdo/ });
    fireEvent.keyDown(field, { key: "Enter" });

    type("Résume @Bud");
    await screen.findByRole("option", { name: /Budget 2027/ });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe("Résume ");

    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(sent).toEqual([
        { text: "Résume", context: ["d1"], files: [], skill: "hebdo", providerId: null },
      ]),
    );
    expect(field.value).toBe("");
  });

  it("references a Drive file from any account with @, sent only as its reference", async () => {
    const drive = (accountId: string, id: string, name: string) => ({
      account_id: accountId,
      id,
      name,
      mime_type: "application/vnd.google-apps.document",
      modified_at: null,
      owner: null,
      web_link: null,
      size: null,
      starred: false,
    });
    const asked: string[] = [];
    mockIPC((command, args) => {
      if (command === "agent_skills" || command === "search_blocks") return [];
      if (command === "drive_files") {
        const { account, query } = args as { account: string | null; query: string };
        asked.push(`${account}:${query}`);
        return {
          files: [drive("work", "doc1", "Q4 plan"), drive("home", "doc9", "Q4 trip")],
          problems: [],
        };
      }
      return null;
    });
    const sent: AgentMessage[] = [];
    render(() => (
      <AgentComposer
        placeholder="…"
        onSend={async (message) => {
          sent.push(message);
          return true;
        }}
      />
    ));
    const field = screen.getByRole("textbox", {
      name: "Message to the agent",
    }) as HTMLTextAreaElement;
    field.value = "Résume @Q4";
    field.setSelectionRange(field.value.length, field.value.length);
    fireEvent.input(field);
    await screen.findByRole("option", { name: /Q4 trip/ });
    expect(asked).toEqual(["null:Q4"]);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Remove Q4 trip" })).toBeTruthy();

    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(sent).toEqual([
        {
          text: "Résume",
          context: ["drive:home:doc9"],
          files: [],
          skill: null,
          providerId: null,
        },
      ]),
    );
  });
});

const CLAUDE_CODE = {
  config: {
    id: "cc",
    label: "Claude Code",
    kind: "claude_code",
    base_url: "",
    model: "",
    reads_mail: false,
    reads_calendar: false,
    reads_messages: false,
  },
  has_key: false,
};

describe("AgentComposer provider row", () => {
  afterEach(() => setSettingsOpen(false));

  it("saves the chosen model on the provider's config", async () => {
    const saved: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "ai_providers") return [CLAUDE_CODE];
      if (command === "agent_skills") return [];
      if (command === "save_ai_provider") {
        saved.push(args);
        return CLAUDE_CODE.config;
      }
      return null;
    });
    render(() => <AgentComposer placeholder="Ask" chooseProvider onSend={async () => true} />);
    fireEvent.change(await screen.findByRole("combobox", { name: "Model" }), {
      target: { value: "opus" },
    });
    await waitFor(() =>
      expect(saved).toEqual([{ config: { ...CLAUDE_CODE.config, model: "opus" }, key: null }]),
    );
  });

  it("opens the AI settings from the + chip", async () => {
    mockIPC((command) => (command === "ai_providers" ? [CLAUDE_CODE] : []));
    render(() => <AgentComposer placeholder="Ask" chooseProvider onSend={async () => true} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add an AI provider" }));
    expect(settingsOpen()).toBe(true);
  });
});
