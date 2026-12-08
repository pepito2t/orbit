import { afterEach, describe, expect, it } from "vitest";
import { setLanguage } from "../i18n";
import { errorMessage } from "./errors";

afterEach(() => setLanguage("system"));

describe("errorMessage", () => {
  it("uses the backend's words, explains the other kinds, falls back otherwise", () => {
    expect(errorMessage({ kind: "Invalid", message: "Invalid address" }, "x")).toBe(
      "Invalid address",
    );
    expect(errorMessage({ kind: "NotFound" }, "x")).toContain("Not found");
    expect(errorMessage({ kind: "Conflict" }, "x")).toContain("reload");
    expect(errorMessage({ kind: "Internal" }, "Couldn't send.")).toMatch(
      /^Couldn't send\. Internal error/,
    );
    expect(errorMessage(new Error("Failed to fetch"), "Couldn't send.")).toBe("Couldn't send.");
    const wrapped = new Error("Unknown error", { cause: { kind: "NotFound" } });
    expect(errorMessage(wrapped, "x")).toContain("Not found");
    expect(errorMessage(new Error("Unknown error", { cause: {} }), "Couldn't load.")).toBe(
      "Couldn't load.",
    );
    expect(errorMessage(undefined, "Couldn't send.")).toBe("Couldn't send.");
  });

  it("translates the sentence and keeps a technical detail as sent", () => {
    setLanguage("fr");
    const refused =
      "GitHub refused the sign-in: check the Client ID and that Device Flow is enabled in the OAuth App. (device_flow_disabled)";
    expect(errorMessage({ kind: "Invalid", message: refused }, "x")).toBe(
      "GitHub a refusé la connexion : vérifie le Client ID et que Device Flow est activé dans l'OAuth App. (device_flow_disabled)",
    );
    expect(errorMessage({ kind: "Invalid", message: "Sign-in cancelled." }, "x")).toBe(
      "Connexion annulée.",
    );
  });
});
