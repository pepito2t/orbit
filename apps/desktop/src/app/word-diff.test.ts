import { describe, expect, it } from "vitest";
import { pairedSegments, wordDiff } from "./word-diff";

const changed = (segments: { text: string; changed: boolean }[] | undefined) =>
  (segments ?? []).filter((segment) => segment.changed).map((segment) => segment.text);

describe("wordDiff", () => {
  it("marks only the words that changed, on both sides", () => {
    const diff = wordDiff(
      "const batch = await this.store.pending(BATCH_SIZE);",
      "const batch = await this.store.pending(this.batchSize);",
    );
    expect(changed(diff?.before)).toEqual(["BATCH_SIZE"]);
    expect(changed(diff?.after)).toEqual(["this.batchSize"]);
    expect(diff?.after.map((segment) => segment.text).join("")).toBe(
      "const batch = await this.store.pending(this.batchSize);",
    );
  });

  it("leaves rewritten lines alone", () => {
    expect(wordDiff("await this.client.push(batch);", "try {")).toBeNull();
    expect(wordDiff("", "")).toBeNull();
  });

  it("gives up on very long lines", () => {
    const long = "a ".repeat(400);
    expect(wordDiff(long, `${long}b`)).toBeNull();
  });
});

describe("pairedSegments", () => {
  it("pairs the n-th removed line with the n-th added one in runs of the same length", () => {
    const segments = pairedSegments([
      { kind: "context", text: "start" },
      { kind: "removed", text: "let count = 1;" },
      { kind: "removed", text: "let name = 'a';" },
      { kind: "added", text: "let count = 2;" },
      { kind: "added", text: "let name = 'b';" },
      { kind: "context", text: "end" },
      { kind: "removed", text: "push(batch);" },
      { kind: "added", text: "try {" },
      { kind: "added", text: "  push(batch);" },
    ]);
    expect([...segments.keys()].sort()).toEqual([1, 2, 3, 4]);
    expect(changed(segments.get(1))).toEqual(["1"]);
    expect(changed(segments.get(3))).toEqual(["2"]);
    expect(changed(segments.get(4))).toEqual(["b"]);
  });

  it("doesn't mark a change of indentation", () => {
    expect(changed(wordDiff("  push(batch);", "    push(batch);")?.after)).toEqual([]);
  });
});
