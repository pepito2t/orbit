import { describe, expect, it } from "vitest";
import { mutedColor, TAG_COLORS } from "./tag-colors";

describe("mutedColor", () => {
  it("draws saturated colours in the muted token of their hue", () => {
    expect(mutedColor("#5b8def")).toBe("var(--kind-mail)");
    expect(mutedColor("#33B679")).toBe("var(--kind-file)");
    expect(mutedColor("#d50000")).toBe("var(--danger)");
    expect(mutedColor("#f6bf26")).toBe("var(--kind-task)");
    expect(mutedColor("#e46fb0")).toBe("var(--kind-person)");
  });

  it("draws greys in the muted text colour", () => {
    expect(mutedColor("#8a8f98")).toBe("var(--text-muted)");
    expect(mutedColor("#616161")).toBe("var(--text-muted)");
  });

  it("passes through anything that is not a hex colour", () => {
    expect(mutedColor("var(--accent)")).toBe("var(--accent)");
    expect(mutedColor("#abc")).toBe("#abc");
  });

  it("keeps the tag presets apart", () => {
    expect(new Set(TAG_COLORS.map(mutedColor)).size).toBe(TAG_COLORS.length);
  });
});
