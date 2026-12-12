import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { agentDraft } from "../app/agents";
import { driveRequest } from "../app/drive";
import { activeRoute } from "../app/state";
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

  it("asks Drive live after a pause and opens the file in the Drive view", async () => {
    const asked: string[] = [];
    mockIPC((command, args) => {
      if (command === "list_blocks" || command === "search_blocks") return [];
      if (command === "drive_files") {
        asked.push(String((args as { query: string }).query));
        return {
          files: [
            {
              account_id: "work",
              id: "doc1",
              name: "Roadmap 2027",
              mime_type: "application/vnd.google-apps.document",
              modified_at: null,
              owner: "Camille",
              web_link: null,
              size: null,
              starred: false,
            },
          ],
          problems: [],
        };
      }
      return null;
    });
    let closed = false;
    render(() => (
      <Palette
        open
        onOpenChange={(open) => {
          closed = !open;
        }}
        commands={() => []}
        onOpenBlock={() => {}}
      />
    ));
    const input = await screen.findByRole("combobox");
    fireEvent.input(input, { target: { value: "r" } });
    fireEvent.input(input, { target: { value: "ro" } });
    fireEvent.input(input, { target: { value: "road" } });
    expect(await screen.findByRole("option", { name: /Roadmap 2027/ })).toBeTruthy();
    expect(asked).toEqual(["road"]);

    fireEvent.keyDown(input, { key: "Enter" });
    expect(closed).toBe(true);
    await delay(10);
    expect(driveRequest()).toEqual({ query: "road", key: "work:doc1" });
  });

  it("narrows the results to one group with its chip, and All shows them all again", async () => {
    mockIPC((command) =>
      command === "list_blocks"
        ? [block("d1", "Pricing model"), { ...block("t1", "Finalize pricing"), kind: "task" }]
        : null,
    );
    render(() => (
      <Palette open onOpenChange={() => {}} commands={() => []} onOpenBlock={() => {}} />
    ));
    await screen.findByText("Pricing model");
    const chips = screen.getByRole("group", { name: "Filter results" });

    fireEvent.click(within(chips).getByRole("button", { name: /Tasks/ }));
    expect(screen.queryByText("Pricing model")).toBeNull();
    expect(screen.getByText("Finalize pricing")).toBeTruthy();

    fireEvent.click(within(chips).getByRole("button", { name: /All/ }));
    expect(screen.getByText("Pricing model")).toBeTruthy();
  });

  it("hands the typed text to the agent module", async () => {
    mockIPC(() => []);
    let closed = false;
    render(() => (
      <Palette
        open
        onOpenChange={(open) => {
          closed = !open;
        }}
        commands={() => []}
        onOpenBlock={() => {}}
      />
    ));
    const input = await screen.findByRole("combobox");
    fireEvent.input(input, { target: { value: "pricing changes" } });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(closed).toBe(true);
    await delay(10);
    expect(agentDraft()).toBe("pricing changes");
    expect(activeRoute()).toEqual({ type: "module", module: "agent" });
  });
});
