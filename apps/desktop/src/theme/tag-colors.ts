/** Presets offered when creating a tag; readable on both themes. Tags store the hex value. */
export const TAG_COLORS = [
  "#5b8def",
  "#3fb27f",
  "#e5a50a",
  "#e66b5b",
  "#a77cf0",
  "#e46fb0",
  "#3db5c7",
  "#8a8f98",
] as const;

/** Upper hue bound (degrees, exclusive) of each muted token. */
const MUTED_BY_HUE: readonly (readonly [number, string])[] = [
  [12, "var(--danger)"],
  [25, "var(--kind-forge)"],
  [70, "var(--kind-task)"],
  [160, "var(--kind-file)"],
  [200, "var(--kind-doc)"],
  [240, "var(--kind-mail)"],
  [300, "var(--kind-agent)"],
  [350, "var(--kind-person)"],
];

/**
 * A stored colour (tag, calendar, Google event) drawn in the muted token of its hue, so it follows
 * the theme and never shouts. Anything that is not `#rrggbb` passes through.
 */
export function mutedColor(color: string): string {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!match) return color;
  const [red = 0, green = 0, blue = 0] = match
    .slice(1)
    .map((pair) => Number.parseInt(pair, 16) / 255);
  const max = Math.max(red, green, blue);
  const chroma = max - Math.min(red, green, blue);
  if (chroma < 0.12) return "var(--text-muted)";
  const sector =
    max === red
      ? ((green - blue) / chroma + 6) % 6
      : max === green
        ? (blue - red) / chroma + 2
        : (red - green) / chroma + 4;
  const hue = sector * 60;
  return MUTED_BY_HUE.find(([bound]) => hue < bound)?.[1] ?? "var(--danger)";
}
