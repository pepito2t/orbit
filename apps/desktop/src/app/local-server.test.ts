import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { ProviderConfig } from "../bindings";
import { checkLocalServer } from "./local-server";

afterEach(() => clearMocks());

const config: ProviderConfig = {
  id: "",
  label: "LM Studio (local)",
  kind: "open_ai",
  base_url: "http://localhost:1234/v1",
  model: "",
  reads_mail: false,
  reads_calendar: false,
  reads_messages: false,
};

describe("checkLocalServer", () => {
  it("reports the models of a running server", async () => {
    mockIPC((command) => (command === "ai_models" ? ["qwen", "llama"] : null));
    expect(await checkLocalServer(config)).toEqual({ running: true, models: ["qwen", "llama"] });
  });

  it("reports a server that doesn't answer as not running", async () => {
    mockIPC(() => {
      throw "connection refused";
    });
    expect(await checkLocalServer(config)).toEqual({ running: false });
  });
});
