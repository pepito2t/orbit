import { describe, expect, it } from "vitest";
import { bugReportUrl } from "./bug-report";

const params = (url: string) => new URL(url).searchParams;

describe("bugReportUrl", () => {
  it("prefills the bug form with the version, OS and linked counts", () => {
    const url = bugReportUrl({
      version: "0.9.1",
      os: "windows",
      arch: "x86_64",
      linked: { mail: 2, github: 1, telegram: 0 },
    });
    expect(url.startsWith("https://github.com/pepito2t/orbit/issues/new?")).toBe(true);
    const fields = params(url);
    expect(fields.get("template")).toBe("bug.yml");
    expect(fields.get("version")).toBe("0.9.1");
    expect(fields.get("os")).toBe("Windows (x86_64)");
    expect(fields.get("diagnostics")).toBe("Linked services: mail: 2, github: 1");
  });

  it("encodes values and says none when nothing is linked", () => {
    const url = bugReportUrl({
      version: "1.0.0 beta&x=1",
      os: "macos",
      arch: "aarch64",
      linked: {},
    });
    expect(params(url).get("version")).toBe("1.0.0 beta&x=1");
    expect(params(url).get("x")).toBeNull();
    expect(params(url).get("diagnostics")).toBe("Linked services: none");
  });

  it("drops keys that could carry an account name or address", () => {
    const url = bugReportUrl({
      version: "1.0.0",
      os: "linux",
      arch: "x86_64",
      linked: { "jane@example.com": 1, "Jane Doe": 1, "/home/jane": 1, vaults: 1 },
    });
    expect(params(url).get("diagnostics")).toBe("Linked services: vaults: 1");
    expect(decodeURIComponent(url)).not.toMatch(/jane|@/i);
  });

  it("stays short whatever the input", () => {
    const linked = Object.fromEntries(
      Array.from({ length: 2000 }, (_, index) => [`app-${index}`, 1]),
    );
    const url = bugReportUrl({ version: "9".repeat(500), os: "x".repeat(500), arch: "y", linked });
    expect(url.length).toBeLessThan(6000);
  });
});
