import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { setLanguage } from "../i18n";
import { relativeTime, timeGroup } from "./time-groups";

afterEach(() => {
  setLanguage("system");
  clearMocks();
});

describe("French interface", () => {
  it("words relative times and day groups in French", () => {
    setLanguage("fr");
    const now = new Date(2026, 11, 7, 20, 0);
    expect(relativeTime(new Date(2026, 11, 7, 19, 59, 30), now)).toBe("à l'instant");
    expect(relativeTime(new Date(2026, 11, 7, 19, 30), now)).toBe("il y a 30 minutes");
    expect(relativeTime(new Date(2026, 11, 6, 20), now)).toBe("hier");
    expect(timeGroup(new Date(2026, 11, 6, 23), now)).toBe("Hier");
    expect(timeGroup(new Date(2026, 11, 3, 10), now)).toBe("La semaine dernière");
    expect(timeGroup(new Date(2026, 10, 26, 10), now)).toBe("Jeudi 26 novembre");
    setLanguage("en");
    expect(relativeTime(new Date(2026, 11, 6, 20), now)).toBe("yesterday");
  });
});
