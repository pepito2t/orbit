import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { ServiceStorage } from "../bindings";
import { MoveDataCard, StorageCard } from "./DataSettings";

afterEach(() => clearMocks());

describe("Settings › Data", () => {
  it("lists what each service keeps and clears one cache", async () => {
    let usage: ServiceStorage[] = [
      { service: "mail", data_bytes: 4 * 1024 * 1024, cache_bytes: 0 },
      { service: "telegram", data_bytes: 0, cache_bytes: 3 * 1024 * 1024 },
      { service: "agent", data_bytes: 0, cache_bytes: 0 },
    ];
    const cleared: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "storage_usage") return usage;
      if (command === "clear_cache") {
        cleared.push((args as { service: string }).service);
        usage = usage.map((entry) => ({ ...entry, cache_bytes: 0 }));
      }
      return null;
    });
    render(() => <StorageCard />);

    expect(await screen.findByText("Mail")).toBeTruthy();
    expect(screen.queryByText("Agent")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear the Telegram cache" }));
    await waitFor(() => expect(cleared).toEqual(["telegram"]));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Clear the Telegram cache" })).toBeNull(),
    );
  });

  it("asks before importing settings", async () => {
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      return command === "import_settings" ? true : null;
    });
    render(() => <MoveDataCard />);

    fireEvent.click(screen.getByRole("button", { name: "Import…" }));
    expect(calls).not.toContain("import_settings");
    fireEvent.click(await screen.findByRole("button", { name: "Choose a file…" }));
    await waitFor(() => expect(calls).toContain("import_settings"));
  });
});
