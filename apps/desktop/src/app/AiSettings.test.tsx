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
