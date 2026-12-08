import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { renderPendingDocs } from "./renderer";

afterEach(() => clearMocks());

describe("doc renderer loop", () => {
  it("renders what the store lists, saves it, and stops when nothing is left", async () => {
    const asked: unknown[] = [];
    const saved: Record<string, unknown>[] = [];
    mockIPC((command, payload) => {
      if (command === "docs_to_render") {
        asked.push((payload as { skip: string[] }).skip);
        return asked.length === 1
          ? [
              {
                id: "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
                snapshot: null,
                base_snapshot: null,
                markdown: "# Plan",
                stale: false,
                file_edit: null,
                file_frontiers: null,
                version: 7,
              },
            ]
          : [];
      }
      if (command === "save_render") saved.push(payload as Record<string, unknown>);
      return null;
    });
    await renderPendingDocs();
    expect(asked).toEqual([[], ["0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"]]);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ version: 7, writeFile: true });
    expect(String(saved[0]?.markdown).trimEnd()).toBe("# Plan");
  });
});
