import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderPendingDocs } from "./renderer";

afterEach(() => clearMocks());

const ID = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const PLAN = {
  id: ID,
  snapshot: null,
  base_snapshot: null,
  markdown: "# Plan",
  stale: false,
  file_edit: null,
  file_frontiers: null,
  file_version: null,
  version: 7,
};

describe("doc renderer loop", () => {
  it("renders what the store lists, saves it, and stops when nothing is left", async () => {
    const asked: unknown[] = [];
    const saved: Record<string, unknown>[] = [];
    mockIPC((command, payload) => {
      if (command === "docs_to_render") {
        asked.push((payload as { skip: string[] }).skip);
        return asked.length === 1 ? [PLAN] : [];
      }
      if (command === "save_render") saved.push(payload as Record<string, unknown>);
      return null;
    });
    await renderPendingDocs();
    expect(asked).toEqual([[], [ID]]);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ version: 7, writeFile: true });
    expect(String(saved[0]?.markdown).trimEnd()).toBe("# Plan");
  });

  it("takes a doc again when it was saved meanwhile", async () => {
    let listed = 0;
    let saves = 0;
    mockIPC((command) => {
      if (command === "docs_to_render") {
        listed += 1;
        // Listed in the first run, then again in the run the conflict asks for.
        return listed === 1 || listed === 3 ? [PLAN] : [];
      }
      if (command === "save_render") {
        saves += 1;
        if (saves === 1) throw { kind: "Conflict" };
      }
      return null;
    });
    await renderPendingDocs();
    await vi.waitFor(() => expect(saves).toBe(2));
  });
});
