import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyScore } from "./fuzzy";

describe("fuzzyScore", () => {
  it("matches subsequences regardless of case and accents", () => {
    expect(fuzzyScore("tache", "Nouvelle Tâche")).not.toBeNull();
    expect(fuzzyScore("ntc", "Nouvelle tâche")).not.toBeNull();
    expect(fuzzyScore("xyz", "Nouvelle tâche")).toBeNull();
  });

  it("treats an empty query as a match", () => {
    expect(fuzzyScore("  ", "anything")).toBe(0);
  });
});

describe("fuzzyFilter", () => {
  it("ranks word starts and consecutive letters first", () => {
    const items = ["Contenu", "Nouvelle tâche", "Aller aux tâches"];
    expect(fuzzyFilter("nt", items, (item) => item)[0]).toBe("Nouvelle tâche");
    expect(fuzzyFilter("tach", items, (item) => item)).toEqual([
      "Nouvelle tâche",
      "Aller aux tâches",
    ]);
  });
});
