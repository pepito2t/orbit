import { afterEach, describe, expect, it, vi } from "vitest";
import { addDraft, draftsOf, dropSentDrafts, removeDraft } from "./review";

const draft = (body: string) => ({
  path: "src/a.ts",
  old_path: null,
  start: null,
  end: { kind: "added" as const, old_line: 0, new_line: 1 },
  body,
});

afterEach(() => localStorage.clear());

describe("review drafts", () => {
  it("drops the drafts that were sent, by id, even if one was deleted during the send", () => {
    for (const body of ["first", "second", "third"]) addDraft("pull", draft(body));
    const sending = draftsOf("pull");
    removeDraft("pull", sending[0]?.id ?? "");
    dropSentDrafts(
      "pull",
      sending.slice(0, 2).map((sent) => sent.id),
    );
    expect(draftsOf("pull").map((left) => left.body)).toEqual(["third"]);
  });

  it("starts empty when the stored drafts are not an object", async () => {
    for (const stored of ["null", "[]", '"text"']) {
      localStorage.setItem("orbit.review.drafts", stored);
      vi.resetModules();
      const fresh = await import("./review");
      expect(fresh.draftsOf("pull")).toEqual([]);
      fresh.addDraft("pull", draft("new"));
      expect(fresh.draftsOf("pull")).toHaveLength(1);
    }
  });
});
