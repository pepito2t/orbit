import { fireEvent, render, screen } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { Block_Serialize } from "../bindings";
import { Palette } from "./Palette";

const block = (id: string, title: string): Block_Serialize => ({
  id,
  kind: "doc",
  title,
  created_at: "2026-12-07T10:00:00Z",
  updated_at: "2026-12-07T10:00:00Z",
  archived_at: null,
  done_at: null,
});

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => clearMocks());

describe("Palette", () => {
  it("keeps the results of the latest query when an older search answers last", async () => {
    mockIPC(async (command, args) => {
      if (command === "list_blocks") return [];
      const query = String((args as { query: string }).query);
      if (query === "p") {
        await delay(60);
        return [block("stale", "Résultat périmé")];
      }
      return [block("fresh", "Plan de lancement")];
    });
    render(() => (
      <Palette open onOpenChange={() => {}} commands={() => []} onOpenBlock={() => {}} />
    ));

    const input = await screen.findByRole("combobox");
    fireEvent.input(input, { target: { value: "p" } });
    fireEvent.input(input, { target: { value: "plan" } });
    await screen.findByText("Plan de lancement");
    await delay(100);

    expect(screen.queryByText("Résultat périmé")).toBeNull();
    expect(screen.getByText("Plan de lancement")).toBeTruthy();
  });
});
