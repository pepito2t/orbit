import { describe, expect, it } from "vitest";
import { FR } from "./fr";

const SOURCES = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Every `t("…")` called with a literal, with the file it is in. */
function literalKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  for (const [file, source] of Object.entries(SOURCES)) {
    for (const match of source.matchAll(/\bt\(\s*"((?:[^"\\\n]|\\.)*)"/g)) {
      keys.set(JSON.parse(`"${match[1]}"`) as string, file);
    }
  }
  return keys;
}

describe("French dictionary", () => {
  it("translates every literal text passed to t()", () => {
    const keys = literalKeys();
    expect(keys.size).toBeGreaterThan(500);
    const missing = [...keys]
      .filter(([key]) => !(key in FR))
      .map(([key, file]) => `${file}: ${key}`);
    expect(missing).toEqual([]);
  });
});
