import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { Block_Serialize } from "../bindings";
import { groupByKind, Palette } from "./Palette";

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
  it("groups results by kind without reordering inside a kind", () => {
    const task = (id: string): Block_Serialize => ({ ...block(id, id), kind: "task" });
    const ranked = [block("d1", "a"), task("t1"), block("d2", "b"), task("t2")];
    expect(groupByKind(ranked).map((entry) => entry.id)).toEqual(["d1", "d2", "t1", "t2"]);
    const mail = (id: string, kind: "mail" | "mail_thread"): Block_Serialize => ({
      ...block(id, id),
      kind,
    });
    const mixed = [mail("m1", "mail"), block("d1", "a"), mail("m2", "mail_thread")];
    expect(groupByKind(mixed).map((entry) => entry.id)).toEqual(["m1", "m2", "d1"]);
  });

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
      <Palette
        open
        onOpenChange={() => {}}
        commands={() => []}
        onOpenBlock={() => {}}
        onOpenEvent={() => {}}
      />
    ));

    const input = await screen.findByRole("combobox");
    fireEvent.input(input, { target: { value: "p" } });
    fireEvent.input(input, { target: { value: "plan" } });
    await screen.findByText("Plan de lancement");
    await delay(100);

    expect(screen.queryByText("Résultat périmé")).toBeNull();
    expect(screen.getByText("Plan de lancement")).toBeTruthy();
  });

  it("narrows the results to one group with its chip, and All shows them all again", async () => {
    mockIPC((command) =>
      command === "list_blocks"
        ? [block("d1", "Pricing model"), { ...block("t1", "Finalize pricing"), kind: "task" }]
        : null,
    );
    render(() => (
      <Palette
        open
        onOpenChange={() => {}}
        commands={() => []}
        onOpenBlock={() => {}}
        onOpenEvent={() => {}}
      />
    ));
    await screen.findByText("Pricing model");
    const chips = screen.getByRole("group", { name: "Filter results" });

    fireEvent.click(within(chips).getByRole("button", { name: /Tasks/ }));
    expect(screen.queryByText("Pricing model")).toBeNull();
    expect(screen.getByText("Finalize pricing")).toBeTruthy();

    fireEvent.click(within(chips).getByRole("button", { name: /All/ }));
    expect(screen.getByText("Pricing model")).toBeTruthy();
  });

  it("finds calendar events and opens the one picked", async () => {
    mockIPC((command) =>
      command === "search"
        ? [
            {
              target: { type: "event", id: "e1" },
              title: "Launch rehearsal",
              snippet: "",
              highlights: [],
            },
          ]
        : [],
    );
    const opened: string[] = [];
    render(() => (
      <Palette
        open
        onOpenChange={() => {}}
        commands={() => []}
        onOpenBlock={() => {}}
        onOpenEvent={(id) => opened.push(id)}
      />
    ));
    const input = await screen.findByRole("combobox");
    fireEvent.input(input, { target: { value: "launch" } });
    await screen.findByText("Launch rehearsal");
    fireEvent.keyDown(input, { key: "Enter" });
    await delay(20);
    expect(opened).toEqual(["e1"]);
  });
});
