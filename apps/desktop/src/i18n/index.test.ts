import { afterEach, describe, expect, it } from "vitest";
import { locale, setLanguage, systemLocale, t } from ".";

afterEach(() => setLanguage("system"));

describe("i18n", () => {
  it("follows the computer's language unless the user picks one", () => {
    expect(systemLocale(["fr-CH", "en"])).toBe("fr");
    expect(systemLocale(["de-CH"])).toBe("en");
    setLanguage("en");
    expect(locale()).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });

  it("fills placeholders and falls back to English", () => {
    setLanguage("fr");
    expect(t("No translation for this one")).toBe("No translation for this one");
    expect(t("{count} new messages", { count: 3 })).toBe("3 new messages");
  });
});
