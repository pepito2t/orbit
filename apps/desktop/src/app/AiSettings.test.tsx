import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AiSettings } from "./AiSettings";

afterEach(() => clearMocks());

describe("AiSettings local servers", () => {
  it("shows a running LM Studio with its first model selected", async () => {
    mockIPC((command) => {
      if (command === "ai_providers") return [];
      if (command === "agent_skills") return [];
      if (command === "ai_models") return ["qwen", "llama"];
      return null;
    });
    render(() => <AiSettings preset="lmstudio" />);
    expect(await screen.findByText("Running · 2 models")).toBeTruthy();
    expect((screen.getByLabelText("Model") as HTMLInputElement).value).toBe("qwen");
  });

  it("shows one hint and retries when the server is off", async () => {
    let running = false;
    mockIPC((command) => {
      if (command === "ai_providers" || command === "agent_skills") return [];
      if (command === "ai_models") {
        if (!running) throw "connection refused";
        return ["gemma"];
      }
      return null;
    });
    render(() => <AiSettings preset="lmstudio" />);
    expect(await screen.findByText("Open LM Studio and turn on its local server")).toBeTruthy();
    running = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText("Running · 1 models")).toBeTruthy());
  });
});

describe("AiSettings detected assistants", () => {
  const claudeCode = {
    id: "claude-code",
    label: "Claude Code",
    kind: "claude_code",
    base_url: "",
    model: "",
    reads_mail: false,
    reads_calendar: false,
    reads_messages: false,
  };

  it("offers the installed Claude Code first and keeps API keys under Advanced", async () => {
    const saved: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "ai_providers") return saved.map((config) => ({ config, has_key: false }));
      if (command === "agent_skills") return [];
      if (command === "code_agents")
        return [{ agent: "claude", path: "/opt/homebrew/bin/claude", custom: null }];
      if (command === "ai_models") throw "connection refused";
      if (command === "save_ai_provider") {
        const { config, key } = args as { config: typeof claudeCode; key: string | null };
        expect(key).toBeNull();
        saved.push(config);
        return config;
      }
      return null;
    });
    render(() => <AiSettings />);
    const detected = await screen.findByText("Detected · uses your Claude account");
    const advanced = screen.getByText("Advanced: providers with an API key");
    expect(
      detected.compareDocumentPosition(advanced) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const keyProvider = screen.getByRole("button", { name: /Claude \(Anthropic\)/ });
    const disclosure = keyProvider.closest("details");
    expect(disclosure).not.toBeNull();
    expect(disclosure?.open).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Use Claude Code" }));
    await waitFor(() => expect(screen.getByText("Uses your Claude account")).toBeTruthy());
    expect(saved).toEqual([{ ...claudeCode, id: "" }]);
    expect(screen.queryByText("Detected · uses your Claude account")).toBeNull();
    expect(screen.queryByText(/no key/)).toBeNull();
  });

  it("lists a running local server as a one-click choice", async () => {
    mockIPC((command, args) => {
      if (command === "ai_providers" || command === "agent_skills") return [];
      if (command === "code_agents") return [{ agent: "claude", path: null, custom: null }];
      if (command === "ai_models") {
        const { config } = args as { config: { base_url: string } };
        if (config.base_url.includes("11434")) return ["llama3"];
        throw "connection refused";
      }
      return null;
    });
    render(() => <AiSettings />);
    expect(await screen.findByText("Running on this computer · 1 models")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use Ollama (local)" })).toBeTruthy();
    expect(screen.queryByText("Detected · uses your Claude account")).toBeNull();
  });
});
