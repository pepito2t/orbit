import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { AgentPanel } from "./AgentPanel";
import { setAgentFiles, setOnScreen, setPanelChat } from "./agents";
import { setCodeKind, setPanelCode, setPanelMode } from "./code";
import { handleDrop } from "./drop";
import { toast } from "./state";

afterEach(() => {
  clearMocks();
  setOnScreen(null);
  setPanelChat(null);
  setPanelMode("chat");
  setCodeKind("agent");
  setPanelCode(null);
  setAgentFiles([]);
  Reflect.deleteProperty(document, "elementFromPoint");
});

const PROVIDER = {
  config: {
    id: "p1",
    label: "Claude",
    kind: "anthropic",
    base_url: "https://api.anthropic.com",
    model: "m",
    reads_mail: false,
    reads_calendar: false,
    reads_messages: false,
  },
  has_key: true,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const chat = (id: string, title: string, daysAgo: number) => ({
  id,
  kind: "agent_chat",
  title,
  created_at: "",
  updated_at: new Date(Date.now() - daysAgo * DAY_MS).toISOString(),
  archived_at: null,
  done_at: null,
});

const BUDGET = {
  id: "old",
  title: "Budget review",
  provider: "Claude",
  model: "m",
  running: false,
  orchestrator: null,
  entries: [
    { role: "user", text: "Review the budget", tool: null, input: null, error: false, at: 0 },
  ],
  pending: [],
};

function dropOn(element: Element, paths: string[]) {
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => element });
  handleDrop(paths, 10, 10);
}

describe("AgentPanel", () => {
  it("sends what is on screen with the message, unless the user removes it", async () => {
    const sent: { context: string[] }[] = [];
    mockIPC((command, args) => {
      if (command === "list_blocks") return [];
      if (command === "agent_skills") return [];
      if (command === "ai_providers") {
        return [
          {
            config: {
              id: "p1",
              label: "Claude",
              kind: "anthropic",
              base_url: "https://api.anthropic.com",
              model: "m",
              reads_mail: false,
              reads_calendar: false,
              reads_messages: false,
            },
            has_key: true,
          },
        ];
      }
      if (command === "start_agent_chat") {
        sent.push(args as { context: string[] });
        return "c1";
      }
      if (command === "agent_chat") {
        return {
          id: "c1",
          title: "t",
          provider: "Claude",
          model: "m",
          entries: [],
          running: false,
          pending: [],
        };
      }
      return null;
    });
    setOnScreen({ id: "doc-1", title: "Plan de lancement", kind: "doc" });
    render(() => <AgentPanel onClose={() => {}} />);
    expect(await screen.findByText("Plan de lancement")).toBeTruthy();

    await screen.findByRole("button", { name: "Claude" });
    const field = await screen.findByRole("textbox", { name: "Message to the agent" });
    fireEvent.input(field, { target: { value: "Résume ce doc" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(sent[0]?.context).toEqual(["doc-1"]));

    setPanelChat(null);
    fireEvent.click(await screen.findByRole("button", { name: "Don't send what's on screen" }));
    expect(screen.queryByText("Plan de lancement")).toBeNull();
  });

  it("in Code mode, never sends what is on screen and starts a session with the chosen options", async () => {
    const started: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "list_blocks") return [];
      if (command === "git_repos") return [{ path: "/Users/me/Code/orbit", name: "orbit" }];
      if (command === "code_agents") {
        return [
          { agent: "claude", path: "/opt/homebrew/bin/claude", custom: null },
          { agent: "codex", path: null, custom: null },
          { agent: "opencode", path: "/opt/homebrew/bin/opencode", custom: null },
        ];
      }
      if (command === "start_code_session") {
        started.push(args);
        return "s1";
      }
      return null;
    });
    setOnScreen({ id: "mail-1", title: "Salaire de Camille", kind: "mail_thread" });
    render(() => <AgentPanel onClose={() => {}} />);
    expect(await screen.findByText("Salaire de Camille")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Code" }));
    await waitFor(() => expect(screen.queryByText("Salaire de Camille")).toBeNull());
    const agent = await screen.findByRole("combobox", { name: "Coding agent" });
    const names = [...agent.querySelectorAll("option")].map((option) => option.textContent);
    expect(names).toEqual(["Claude Code", "opencode"]);

    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Permissions" }), {
      target: { value: "auto" },
    });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "A malicious repository could make the agent read your Orbit data",
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "In a separate copy (its own branch)" }));
    const field = screen.getByRole("textbox", { name: "Message to the coding agent" });
    fireEvent.input(field, { target: { value: "Corrige le parseur" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(started).toEqual([
        {
          repo: "/Users/me/Code/orbit",
          agent: "claude",
          mode: "auto",
          worktree: true,
          prompt: "Corrige le parseur",
        },
      ]),
    );
  });

  it("adds files dropped in Chat mode as chips and sends their paths, hints in Code mode", async () => {
    const sent: { files: string[] }[] = [];
    mockIPC((command, args) => {
      if (command === "list_blocks" || command === "agent_skills") return [];
      if (command === "git_repos" || command === "code_agents") return [];
      if (command === "ai_providers") return [PROVIDER];
      if (command === "dropped_files")
        return (args as { paths: string[] }).paths.map((path) => ({
          path,
          name: path.split("/").pop(),
          size: 120,
        }));
      if (command === "start_agent_chat") {
        sent.push(args as { files: string[] });
        return "c1";
      }
      return null;
    });
    render(() => <AgentPanel onClose={() => {}} />);
    const panel = await screen.findByRole("complementary", { name: "Agent" });
    dropOn(panel, ["/src/main.rs", "/src/lib.rs"]);
    await screen.findByText("main.rs");
    fireEvent.click(screen.getByRole("button", { name: "Remove lib.rs" }));
    await waitFor(() => expect(screen.queryByText("lib.rs")).toBeNull());

    await screen.findByRole("button", { name: "Claude" });
    const field = await screen.findByRole("textbox", { name: "Message to the agent" });
    fireEvent.input(field, { target: { value: "Explique ce fichier" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(sent[0]?.files).toEqual(["/src/main.rs"]));
    await waitFor(() => expect(screen.queryByText("main.rs")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Code" }));
    dropOn(panel, ["/src/main.rs"]);
    expect(toast()?.message).toContain("Coding agents read your repository");
  });

  it("lists every conversation by date, opens one, renames one and starts a new one", async () => {
    const renamed: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "list_blocks") {
        return [chat("new", "Launch plan", 0), chat("old", "Budget review", 30)];
      }
      if (command === "agent_chat") return BUDGET;
      if (command === "rename_block") renamed.push(args);
      if (command === "agent_skills" || command === "ai_providers") return [];
      return null;
    });
    render(() => <AgentPanel onClose={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { expanded: false }));
    const list = await screen.findByRole("listbox", { name: "Conversations" });
    await screen.findByText("Budget review");
    expect(list.textContent).toMatch(/Today.*Launch plan.*Older.*Budget review/);

    fireEvent.click(screen.getByText("Budget review"));
    expect(await screen.findByText("Review the budget")).toBeTruthy();
    expect(screen.queryByRole("listbox", { name: "Conversations" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Budget review/, expanded: false }));
    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseRight]", target: await screen.findByText("Launch plan") });
    await user.click(await screen.findByRole("menuitem", { name: "Rename…" }));
    const title = await screen.findByRole("textbox", { name: "Title" });
    fireEvent.input(title, { target: { value: "Launch week" } });
    fireEvent.keyDown(title, { key: "Enter" });
    await waitFor(() => expect(renamed).toEqual([{ id: "new", title: "Launch week" }]));

    fireEvent.click(screen.getAllByRole("button", { name: /New conversation/ })[0] as HTMLElement);
    expect(await screen.findByText("Summarize my unread mail")).toBeTruthy();
  });
});
