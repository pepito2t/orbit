// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast";

type Palette = Record<string, string>;

function parsePalettes(css: string): Record<"dark" | "light", Palette> {
  const palettes: Record<"dark" | "light", Palette> = { dark: {}, light: {} };
  for (const [, selector = "", body = ""] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const palette = selector.includes("light") ? palettes.light : palettes.dark;
    for (const [, name = "", value = ""] of body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)) {
      palette[name] = value;
    }
  }
  return palettes;
}

const KINDS = [
  "kind-doc",
  "kind-task",
  "kind-mail",
  "kind-agent",
  "kind-file",
  "kind-person",
  "kind-forge",
];

const AA_PAIRS: [foreground: string, background: string][] = [
  ["text", "bg"],
  ["text", "bg-elev-2"],
  ["text", "bg-selected"],
  ["text-muted", "bg"],
  ["text-muted", "bg-elev-1"],
  ["text-muted", "bg-elev-2"],
  ["accent", "bg"],
  ["accent", "bg-elev-2"],
  ["accent", "accent-soft"],
  ["accent-contrast", "accent"],
  ["danger", "bg"],
  ["success", "bg"],
  // Avatar initials on their kind tint.
  ...KINDS.map((kind): [string, string] => ["bg-elev-2", kind]),
];

/** Non-text marks at 3:1: the toggle's off track on the page, its thumb on either track. */
const CONTROL_PAIRS: [foreground: string, background: string][] = [
  ["text-muted", "bg-elev-1"],
  ["bg-elev-2", "text-muted"],
  ["bg-elev-2", "accent"],
];

const ICON_PAIRS: [foreground: string, background: string][] = [...KINDS, "warning"].flatMap(
  (kind): [string, string][] => [
    [kind, "bg"],
    [kind, "bg-elev-1"],
    [kind, "bg-elev-2"],
  ],
);

function expectContrast(palette: Palette, pairs: [string, string][], minimum: number): void {
  for (const [foreground, background] of pairs) {
    const fg = palette[foreground];
    const bg = palette[background];
    expect(fg, `--${foreground}`).toBeDefined();
    expect(bg, `--${background}`).toBeDefined();
    expect(
      contrastRatio(fg ?? "", bg ?? ""),
      `${foreground} on ${background}`,
    ).toBeGreaterThanOrEqual(minimum);
  }
}

/** Each theme's surfaces and each accent, over Orbit's base palette, in dark and light. */
function presetPalettes(
  base: Record<"dark" | "light", Palette>,
  css: string,
): { name: string; palette: Palette }[] {
  const blocks = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, selector = "", body = ""]) => ({
    light: selector.includes('data-theme="light"'),
    palette: selector.match(/data-palette="(\w+)"/)?.[1],
    accent: selector.match(/data-accent="(\w+)"/)?.[1],
    tokens: Object.fromEntries(
      [...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map(([, name = "", value = ""]) => [
        name,
        value,
      ]),
    ),
  }));
  const palettes = ["orbit", ...new Set(blocks.flatMap((block) => block.palette ?? []))];
  const accents = [...new Set(["slate", ...blocks.flatMap((block) => block.accent ?? [])])];
  return (["dark", "light"] as const).flatMap((mode) =>
    palettes.flatMap((palette) =>
      accents.map((accent) => {
        const pick = (key: "palette" | "accent", value: string) =>
          blocks.find((block) => block[key] === value && block.light === (mode === "light"))
            ?.tokens ?? {};
        return {
          name: `${palette} + ${accent} (${mode})`,
          palette: { ...base[mode], ...pick("palette", palette), ...pick("accent", accent) },
        };
      }),
    ),
  );
}

describe("theme tokens", () => {
  const palettes = parsePalettes(readFileSync(new URL("./tokens.css", import.meta.url), "utf8"));

  it.each(["dark", "light"] as const)("%s theme meets WCAG AA for text pairs", (name) => {
    expectContrast(palettes[name], AA_PAIRS, 4.5);
  });

  it.each(["dark", "light"] as const)("%s theme icon colors reach 3:1", (name) => {
    expectContrast(palettes[name], ICON_PAIRS, 3);
  });

  const presets = presetPalettes(
    palettes,
    readFileSync(new URL("./presets.css", import.meta.url), "utf8"),
  );

  it("covers 6 themes × 8 accents × 2 modes", () => {
    expect(presets).toHaveLength(2 * 6 * 8);
  });

  it.each(presets)("$name meets WCAG AA", ({ palette }) => {
    expectContrast(palette, AA_PAIRS, 4.5);
    expectContrast(palette, ICON_PAIRS, 3);
    expectContrast(palette, CONTROL_PAIRS, 3);
  });

  it.each(presets.filter(({ name }) => name.endsWith("(dark)")))(
    "$name keeps the time readable on a received bubble",
    ({ palette }) => {
      expectContrast(palette, [["text-muted", "bg-selected"]], 4.5);
    },
  );

  it("both themes define the same tokens", () => {
    expect(Object.keys(palettes.light).sort()).toEqual(Object.keys(palettes.dark).sort());
  });
});
