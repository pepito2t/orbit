// Builds the four app icons (the brand marks on a macOS-grid tile) as 1024px PNGs, for
// `pnpm tauri icon` (the dark one, the bundle's) and src-tauri/icons/app/ (the others).
// Usage: node brand/make-app-icons.ts <output dir>
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] ?? "/tmp/orbit-app-icons";
mkdirSync(out, { recursive: true });

const VARIANTS = {
  dark: { background: "linear-gradient(160deg,#2a2a33,#0b0b0e)", edge: "rgba(255,255,255,.08)", mark: "mark-dark.svg" },
  light: { background: "linear-gradient(160deg,#ffffff,#e6e7ee)", edge: "rgba(0,0,0,.10)", mark: "mark-light.svg" },
  black: { background: "#000000", edge: "rgba(255,255,255,.10)", mark: "mark-white.svg" },
  white: { background: "#ffffff", edge: "rgba(0,0,0,.10)", mark: "mark-black.svg" },
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
for (const [name, variant] of Object.entries(VARIANTS)) {
  const mark = readFileSync(join(here, variant.mark)).toString("base64");
  // The macOS icon grid: an 824px tile with ~185px corners on a 1024px canvas.
  await page.setContent(`<body style="margin:0;background:transparent">
    <div style="position:absolute;left:100px;top:92px;width:824px;height:824px;border-radius:185px;
      background:${variant.background};box-shadow:0 10px 28px rgba(0,0,0,.28),inset 0 0 0 2px ${variant.edge};
      display:flex;align-items:center;justify-content:center">
      <img src="data:image/svg+xml;base64,${mark}" style="width:600px;height:600px;object-fit:contain">
    </div></body>`);
  await page.screenshot({ path: join(out, `${name}.png`), omitBackground: true });
}
await browser.close();
console.log(`Icons in ${out}`);
