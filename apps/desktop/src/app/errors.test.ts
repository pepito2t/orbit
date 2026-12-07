import { describe, expect, it } from "vitest";
import { errorMessage } from "./errors";

describe("errorMessage", () => {
  it("uses the backend's words, explains the other kinds, falls back otherwise", () => {
    expect(errorMessage({ kind: "Invalid", message: "Adresse invalide" }, "x")).toBe(
      "Adresse invalide",
    );
    expect(errorMessage({ kind: "NotFound" }, "x")).toContain("Introuvable");
    expect(errorMessage({ kind: "Conflict" }, "x")).toContain("recharge");
    expect(errorMessage({ kind: "Internal" }, "Envoi impossible.")).toMatch(
      /^Envoi impossible\. Erreur interne/,
    );
    expect(errorMessage(new Error("Failed to fetch"), "x")).toBe("Failed to fetch");
    expect(errorMessage(undefined, "Envoi impossible.")).toBe("Envoi impossible.");
  });
});
