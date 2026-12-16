// Builds the demo app (screenshots/index.html, mocked IPC), shoots every README view in light and
// dark, frames each shot and writes WebP for the README plus a few PNGs for the portfolio.
// Usage: pnpm screenshots [output dir]   (or ORBIT_SCREENS_DIR; default /tmp/orbit-screens)
// ORBIT_SCREENS_ONLY=home,home-drag shoots just those; ORBIT_SCREENS_BROWSER=webkit shoots in
// WebKit, the engine of the macOS app.
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Locator, type Page, webkit } from "playwright";
import { build, preview } from "vite";

type Theme = "light" | "dark";
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Crop {
  name: string;
  /** What to zoom on; the crop grows around it to at least `min` (CSS pixels). */
  target: (page: Page) => Locator;
  min?: { width: number; height: number };
  /** Space kept around the target; 0 for a dialog, whose own edge makes the frame. */
  margin?: number;
  /** Keeps only the top of a tall target. */
  maxHeight?: number;
}
interface Shot {
  name: string;
  /** A second pane beside the first, split in a row. */
  split?: Shot["route"];
  /** Extra CSS, e.g. a wallpaper behind a glass window. */
  style?: string;
  route:
    | { type: "module"; module: string }
    | { type: "block"; id: string }
    | { type: "file"; vault: string; path: string };
  storage?: Record<string, string>;
  /** Keys and clicks after the app is up; resolves once the view shows what the shot is about. */
  prepare: (page: Page) => Promise<void>;
  full?: boolean;
  crops?: Crop[];
  /** Also exported as a 1600px PNG (light only) for the portfolio. */
  portfolio?: string;
  /** A check rather than a README picture: shot only when named in ORBIT_SCREENS_ONLY. */
  onDemand?: boolean;
}

const VIEWPORT = { width: 1440, height: 900 };
const SCALE = 2;
const README_WIDTH = 2400;
const PORTFOLIO_WIDTH = 1600;
const WEBP_QUALITY = 0.82;
// A Tuesday morning: the demo data is laid out around it (standup done, pricing due today).
const FIXED_NOW = "2026-12-08T10:24:00Z";
const TIMEZONE = "Europe/London";
const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const PLAN = "5e1d0c2a-7b3f-4c1e-9a6d-000000000001";
const LAUNCH_CHAT = "5e1d0c2a-7b3f-4c1e-9a6d-000000000028";
const CODE_SESSION = "5e1d0c2a-7b3f-4c1e-9a6d-00000000002a";
const REPO = "/Users/alex/Code/lumen";

const here = path.dirname(fileURLToPath(import.meta.url));
const outRoot = path.resolve(
  process.argv[2] ?? process.env.ORBIT_SCREENS_DIR ?? "/tmp/orbit-screens",
);
const readmeDir = path.join(outRoot, "readme");
const portfolioDir = path.join(outRoot, "portfolio");

const visible = (locator: Locator) =>
  locator.first().waitFor({ state: "visible", timeout: 15_000 });
// Forges opens on the repo's graph; `1` switches to its changes, as a user would.
const openRepo = async (page: Page) => {
  const forges = page.getByRole("region", { name: "Forges" });
  await visible(forges);
  await forges.press("1");
};
const forgesSidebar = (page: Page) => page.getByRole("listbox", { name: "Forges and repos" });
/** The sidebar's title menu switches from a repo's Git to the forge inbox, on To review. */
const openInbox = async (page: Page) => {
  await page.getByTitle("Switch between Forges and Git").click();
  await page.getByRole("menuitem", { name: "Forges inbox" }).click();
  await visible(forgesSidebar(page).getByRole("option", { name: /^To review/, selected: true }));
};
/** Focuses the split, then shows one forge repo's pull requests there. */
const showForgeRepo = async (page: Page, split: number, repo: string) => {
  await page.getByRole("region", { name: `Split ${split}` }).click({ position: { x: 8, y: 200 } });
  if (
    !(await forgesSidebar(page)
      .getByRole("option", { name: /^To review/ })
      .count())
  )
    await openInbox(page);
  await forgesSidebar(page)
    .getByRole("option", { name: new RegExp(`^${repo}(\\s*\\d+)?$`) })
    .click();
};
const openSettings = async (page: Page, section: string) => {
  await page.keyboard.press("Meta+Comma");
  await page.getByRole("tab", { name: section }).click();
};

const openMailRules = async (page: Page) => {
  await visible(page.getByRole("listbox", { name: "Home" }));
  await openSettings(page, "Apps");
  await page.getByRole("button", { name: /^Mail/ }).last().click();
  const rules = page.getByRole("region", { name: "Rules" });
  await rules.scrollIntoViewIfNeeded();
  await visible(rules.getByText("From shop.example.com"));
  return rules;
};

// What the system blur would show through a glass window: a soft, out-of-focus wallpaper.
const BLURRED_WALLPAPER = `html[data-glass] {
  background:
    radial-gradient(60% 70% at 12% 18%, #5b7cfa 0%, transparent 70%),
    radial-gradient(50% 60% at 85% 25%, #e47bb1 0%, transparent 70%),
    radial-gradient(70% 70% at 60% 95%, #f2b056 0%, transparent 70%),
    linear-gradient(135deg, #2b3a67, #6d4c7d);
}`;

const SHOTS: Shot[] = [
  {
    name: "home",
    route: { type: "module", module: "home" },
    portfolio: "home",
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }).getByText("Lumen 2.0 launch plan"));
      await visible(page.getByRole("region", { name: "Drive" }).getByText("Lumen roadmap 2027"));
    },
    crops: [{ name: "feed", target: (page) => page.locator("main"), margin: 0, maxHeight: 560 }],
  },
  {
    // Home in a narrow pane: the cards stack in one column, in reading order.
    name: "home-narrow",
    route: { type: "module", module: "home" },
    split: { type: "module", module: "tasks" },
    full: false,
    prepare: async (page) => {
      await visible(page.getByRole("region", { name: "Today" }).getByText("Pricing workshop"));
      await visible(page.getByText("Onboarding emails"));
    },
    crops: [
      {
        name: "pane",
        target: (page) => page.locator('[data-pane-index="0"]'),
        margin: 0,
      },
    ],
  },
  {
    // An existing user's Home: the old grid with every card kept, now in the designed columns.
    name: "home-custom",
    route: { type: "module", module: "home" },
    onDemand: true,
    storage: {
      "orbit.home.layout": JSON.stringify({
        version: 2,
        cards: ["today", "mail", "tasks", "forges", "activity", "drive", "agents", "notes"].map(
          (id) => ({ id, x: 0, y: 0, w: 2, h: 4, hidden: false }),
        ),
      }),
    },
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }).getByText("Lumen 2.0 launch plan"));
      await visible(page.getByRole("region", { name: "Agents" }).getByText("New conversation"));
    },
  },
  {
    name: "doc",
    route: { type: "block", id: PLAN },
    portfolio: "doc-with-backlinks",
    prepare: async (page) => {
      await visible(
        page.getByRole("region", { name: "References" }).getByText("Weekly sync — notes"),
      );
      await visible(page.locator(".ProseMirror").getByText("Finalize pricing tiers"));
    },
    crops: [{ name: "editor", target: (page) => page.locator("main"), margin: 0 }],
  },
  {
    name: "doc-formats",
    route: { type: "block", id: "5e1d0c2a-7b3f-4c1e-9a6d-000000000005" },
    onDemand: true,
    prepare: async (page) => {
      const highlighted = page.locator(".ProseMirror mark");
      await visible(highlighted);
      // Selecting a word shows the selection bubble over it.
      await highlighted.dblclick();
      await visible(page.getByRole("toolbar", { name: "Selection formatting" }));
    },
    crops: [{ name: "editor", target: (page) => page.locator("main"), margin: 0 }],
  },
  {
    // The Notes sidebar's folder tree, its right-click menu open on a folder.
    name: "notes-tree",
    route: { type: "module", module: "docs" },
    onDemand: true,
    storage: { "orbit.notes.open-folders": JSON.stringify(["vault-notes/Projects"]) },
    prepare: async (page) => {
      const projects = page.getByRole("button", { name: "Projects", exact: true });
      await visible(projects);
      await projects.click({ button: "right" });
      await visible(page.getByRole("menuitem", { name: "New folder" }));
    },
    crops: [
      {
        name: "sidebar",
        target: (page) => page.locator("[data-sidebar]"),
        min: { width: 560, height: 560 },
      },
    ],
  },
  {
    // More boards and notes than the window is high: the sidebar scrolls, its parts never overlap.
    name: "notes-short-window",
    route: { type: "module", module: "tasks" },
    onDemand: true,
    storage: { "orbit.notes.open-folders": JSON.stringify(["vault-notes/Projects"]) },
    prepare: async (page) => {
      await page.setViewportSize({ width: VIEWPORT.width, height: 420 });
      await visible(page.getByRole("button", { name: "Projects", exact: true }));
      const parts = page.getByRole("navigation", { name: "Notes" }).locator("> section");
      const overlaps = await parts.evaluateAll((sections) =>
        sections.some((section) => section.scrollHeight > section.clientHeight + 1),
      );
      if (overlaps) throw new Error("the parts of the Notes sidebar overlap");
    },
    crops: [],
  },
  {
    name: "notes-files",
    route: { type: "module", module: "docs" },
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("button", { name: "Reading list" }));
    },
    crops: [
      {
        name: "tree",
        target: (page) => page.getByRole("button", { name: "Reading list" }),
        min: { width: 320, height: 420 },
      },
    ],
  },
  {
    name: "notes-sheet",
    route: { type: "module", module: "docs" },
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("button", { name: "Budget" }).click();
      await visible(page.getByRole("grid", { name: "Sheet" }));
      await page.locator("[data-cell='6:3']").click();
    },
  },
  {
    name: "base",
    route: { type: "file", vault: "vault-notes", path: "Reading list.base" },
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("grid").getByText("Shape Up"));
    },
    crops: [{ name: "table", target: (page) => page.locator("main"), margin: 0, maxHeight: 520 }],
  },
  {
    name: "base-cards",
    route: { type: "file", vault: "vault-notes", path: "Reading list.base" },
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("button", { name: "By status" }).click();
      await visible(page.getByRole("heading", { name: /^Reading/ }));
    },
    crops: [{ name: "cards", target: (page) => page.locator("main"), margin: 0, maxHeight: 520 }],
  },
  {
    // A ```base block in a note, drawn as the base it describes.
    name: "note-inline-base",
    route: { type: "block", id: "5e1d0c2a-7b3f-4c1e-9a6d-000000000007" },
    onDemand: true,
    prepare: async (page) => {
      await visible(page.locator(".orbit-code-widget").getByRole("grid").getByText("Shape Up"));
    },
    crops: [{ name: "editor", target: (page) => page.locator("main"), margin: 0 }],
  },
  {
    name: "doc-live-preview",
    route: { type: "block", id: "5e1d0c2a-7b3f-4c1e-9a6d-000000000005" },
    onDemand: true,
    prepare: async (page) => {
      // The cursor inside the highlight shows its `==` again.
      await page.locator(".ProseMirror mark").click();
      await visible(page.locator(".orbit-md-syntax").first());
    },
    crops: [{ name: "editor", target: (page) => page.locator("main"), margin: 0 }],
  },
  {
    name: "tasks",
    route: { type: "module", module: "tasks" },
    storage: { "orbit.tasks.board": "tb1" },
    prepare: async (page) => {
      await visible(page.getByText("Onboarding emails"));
    },
    crops: [{ name: "board", target: (page) => page.locator("main"), margin: 0, maxHeight: 560 }],
  },
  {
    name: "tasks-board-picker",
    route: { type: "module", module: "tasks" },
    onDemand: true,
    storage: { "orbit.tasks.board": "tb1" },
    prepare: async (page) => {
      await visible(page.getByText("Onboarding emails"));
      await page.getByRole("button", { name: "Board", exact: true }).click();
      await visible(page.getByRole("menu").getByText("Northwind Studio"));
    },
  },
  {
    name: "tasks-trello-card",
    route: { type: "module", module: "tasks" },
    onDemand: true,
    storage: { "orbit.tasks.board": "tb1" },
    prepare: async (page) => {
      await page.getByRole("option", { name: /Onboarding emails/ }).dblclick();
      await visible(page.getByRole("dialog").getByText("Copy for day 3", { exact: false }));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "mail",
    route: { type: "module", module: "mail" },
    storage: { "orbit.mail.place": JSON.stringify({ account: null, mailbox: "inbox" }) },
    prepare: async (page) => {
      await visible(page.getByRole("listbox").getByText("Re: Launch date for Lumen 2.0"));
      await page.keyboard.press("Enter");
      await visible(page.getByText("The final tier names"));
    },
    crops: [
      {
        name: "reader",
        target: (page) => page.locator("[data-sidebar]").locator(".."),
        margin: 0,
        maxHeight: 700,
      },
    ],
  },
  {
    name: "mail-split",
    route: { type: "module", module: "mail" },
    split: { type: "module", module: "mail" },
    onDemand: true,
    storage: { "orbit.mail.place": JSON.stringify({ account: "acct-mail", mailbox: "inbox" }) },
    prepare: async (page) => {
      const pickers = page.getByTitle("Show another account");
      await visible(pickers);
      await pickers.nth(1).click();
      await page.getByRole("menuitem", { name: /alex\.morgan@icloud\.com/ }).click();
      await visible(page.getByText("Dinner on Saturday?"));
      await page.getByRole("listbox", { name: "Inbox" }).first().focus();
      // Off both panes: a hovered pane shows its close handle over the header.
      await page.mouse.move(150, 600);
    },
  },
  {
    name: "mail-thread",
    route: { type: "module", module: "mail" },
    onDemand: true,
    storage: { "orbit.mail.place": JSON.stringify({ account: null, mailbox: "inbox" }) },
    prepare: async (page) => {
      await page.getByRole("listbox").getByText("Contract renewal for Q1").click();
      await visible(page.frameLocator("iframe").getByText("The renewal is ready to sign"));
      await page.getByRole("button", { name: /I scanned the current one/ }).click();
      await page.getByRole("button", { name: /20 seats is fine/ }).click();
      await page.getByRole("button", { name: "Show quoted text" }).first().click();
      await page
        .getByRole("button", { name: /^to me/ })
        .first()
        .click();
      await page.mouse.move(150, 600);
    },
  },
  {
    name: "mail-image",
    route: { type: "module", module: "mail" },
    onDemand: true,
    storage: { "orbit.mail.place": JSON.stringify({ account: null, mailbox: "inbox" }) },
    prepare: async (page) => {
      await page.getByRole("listbox").getByText("Contract renewal for Q1").click();
      await page.getByRole("button", { name: /I scanned the current one/ }).click();
      await page.getByRole("button", { name: "Preview contract-page-2.png" }).click();
      await visible(page.getByRole("img", { name: "contract-page-2.png" }));
    },
  },
  {
    name: "mail-html",
    route: { type: "module", module: "mail" },
    onDemand: true,
    prepare: async (page) => {
      // The list is virtualized: search brings the digest into view.
      await page.getByRole("button", { name: "Search mail" }).click();
      await page.getByRole("searchbox", { name: "Search mail" }).fill("analytics");
      await page
        .getByRole("listbox", { name: "Search results" })
        .getByText("Analytics Weekly")
        .click();
      await visible(page.getByText("Load images"));
      await visible(
        page.frameLocator("iframe").getByText("Active workspaces grew for the fourth week"),
      );
    },
  },
  {
    name: "mail-compose",
    route: { type: "module", module: "mail" },
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("button", { name: "Search mail" }).click();
      await page.getByRole("searchbox", { name: "Search mail" }).fill("analytics");
      await page
        .getByRole("listbox", { name: "Search results" })
        .getByText("Analytics Weekly")
        .click();
      await visible(page.getByText("Load images"));
      await page.getByRole("button", { name: "Reply", exact: true }).first().click();
      const message = page.getByRole("textbox", { name: "Message" });
      await visible(message);
      const toggle = (name: string) => page.getByRole("button", { name, exact: true }).click();
      await toggle("Bold");
      await page.keyboard.type("Great week!");
      await toggle("Bold");
      await page.keyboard.type(" Two things to look at:");
      await page.keyboard.press("Enter");
      await page.keyboard.type("- the ");
      await toggle("Inline code");
      await page.keyboard.type("export");
      await toggle("Inline code");
      await page.keyboard.type(" numbers");
      await page.keyboard.press("Enter");
      await page.keyboard.type("seats per workspace");
      await visible(
        page
          .getByRole("dialog")
          .frameLocator("iframe")
          .getByText("Active workspaces grew for the fourth week"),
      );
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "mail-invite",
    route: { type: "module", module: "mail" },
    onDemand: true,
    storage: { "orbit.mail.place": JSON.stringify({ account: null, mailbox: "inbox" }) },
    prepare: async (page) => {
      await page
        .getByRole("listbox", { name: "Inbox" })
        .getByText("Design review: onboarding flow")
        .click();
      await visible(page.getByRole("button", { name: "Decline" }));
    },
  },
  {
    name: "mail-search",
    route: { type: "module", module: "mail" },
    onDemand: true,
    storage: { "orbit.mail.place": JSON.stringify({ account: null, mailbox: "inbox" }) },
    prepare: async (page) => {
      await page.getByRole("button", { name: "Search mail" }).click();
      await page.getByRole("searchbox", { name: "Search mail" }).fill("launch ");
      const results = page.getByRole("listbox", { name: "Search results" });
      await visible(results.getByText("Re: Launch date for Lumen 2.0"));
      await page.getByRole("button", { name: "Search the server" }).click();
      await visible(page.getByText("Nothing more on the server."));
      await page.getByRole("button", { name: "Search filters" }).click();
      await page.getByRole("menuitem", { name: "In folder" }).click();
      await visible(page.getByRole("menuitem", { name: "Trash" }));
    },
  },
  {
    name: "mail-select",
    route: { type: "module", module: "mail" },
    onDemand: true,
    storage: { "orbit.mail.place": JSON.stringify({ account: null, mailbox: "inbox" }) },
    prepare: async (page) => {
      const list = page.getByRole("listbox", { name: "Inbox" });
      await visible(list.getByText("Re: Launch date for Lumen 2.0"));
      // A row's box shows on hover; once one is ticked, every row shows its box.
      await list.getByRole("option").nth(0).hover();
      await list.getByRole("checkbox", { name: "Select" }).click();
      await list.getByRole("checkbox", { name: "Select" }).nth(2).click();
      await list.getByRole("option").nth(4).hover();
      await visible(page.getByRole("toolbar", { name: "Selected threads" }));
    },
  },
  {
    name: "calendar",
    route: { type: "module", module: "calendar" },
    storage: { "orbit.calendar.view": "week" },
    prepare: async (page) => {
      await page.getByTitle("Launch rehearsal").click();
      await visible(page.getByText("Walk through the launch checklist"));
    },
    // The main area with the Calendar sidebar beside it.
    crops: [
      {
        name: "week",
        target: (page) => page.locator("main").locator(".."),
        margin: 0,
        maxHeight: 660,
      },
    ],
  },
  {
    name: "drive",
    route: { type: "module", module: "drive" },
    prepare: async (page) => {
      const files = page.getByRole("listbox", { name: "Drive files" });
      await visible(files.getByRole("option", { name: /Pricing model/ }));
      await visible(page.getByRole("listbox", { name: "Drive folders" }).getByText("Brand assets"));
      await page.getByRole("listbox", { name: "Drive places" }).getByText("My Drive").click();
      await visible(files.getByRole("option", { name: /Dune palette/ }));
      await files.getByRole("option", { name: /Studio contract/ }).click();
      await page.mouse.move(0, 0);
      await visible(page.getByText("Drop files here", { exact: false }));
    },
  },
  {
    name: "drive-list",
    route: { type: "module", module: "drive" },
    storage: { "orbit.drive.layout": "list" },
    onDemand: true,
    prepare: async (page) => {
      const files = page.getByRole("listbox", { name: "Drive files" });
      await visible(files.getByText("Pricing model"));
      await files.getByText("Lumen roadmap 2027").click();
      await visible(
        page
          .getByRole("complementary", { name: "Preview" })
          .getByText("Q1: offline sync", { exact: false }),
      );
    },
  },
  {
    name: "forges",
    route: { type: "module", module: "forges" },
    storage: { "orbit.git.repo": REPO },
    prepare: async (page) => {
      await openInbox(page);
      await page
        .getByRole("listbox", { name: "Pull requests & issues" })
        .getByText("Retry queued writes with jittered backoff")
        .click();
      await visible(page.getByText("Ship it once CI is green."));
    },
  },
  {
    name: "forges-review",
    route: { type: "module", module: "forges" },
    storage: { "orbit.git.repo": REPO },
    prepare: async (page) => {
      await openInbox(page);
      await page
        .getByRole("listbox", { name: "Pull requests & issues" })
        .getByText("Retry queued writes with jittered backoff")
        .click();
      await visible(page.getByRole("tab", { name: "Conversation", selected: true }));
      await visible(page.getByText("Ship it once CI is green."));
      await visible(
        page.getByRole("button", { name: /checks passed|Checks running|Checks failed/ }),
      );
    },
  },
  {
    name: "forges-split",
    route: { type: "module", module: "forges" },
    split: { type: "module", module: "forges" },
    storage: { "orbit.git.repo": REPO },
    onDemand: true,
    prepare: async (page) => {
      await showForgeRepo(page, 1, "lumen-app/lumen");
      await showForgeRepo(page, 2, "lumen-app/design-tokens");
      await visible(page.getByRole("heading", { name: "lumen-app/design-tokens" }));
    },
  },
  {
    name: "forges-ssh",
    route: { type: "module", module: "forges" },
    storage: { "orbit.git.repo": "ssh://dev@devbox/srv/orbit-dayz" },
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByText("Over SSH"));
      await visible(
        page.getByRole("region", { name: "Recent commits" }).getByRole("button").first(),
      );
    },
  },
  {
    name: "git-items",
    route: { type: "module", module: "forges" },
    storage: { "orbit.git.repo": REPO },
    onDemand: true,
    prepare: async (page) => {
      await openRepo(page);
      await page
        .getByRole("listbox", { name: "Forges and repos" })
        .getByText("Pull requests & issues")
        .click();
      await visible(page.getByRole("button", { name: /^Issues/ }));
      await visible(page.getByText("Retry queued writes with jittered backoff"));
    },
  },
  {
    name: "git",
    route: { type: "module", module: "forges" },
    storage: { "orbit.git.repo": REPO },
    portfolio: "git",
    prepare: async (page) => {
      await openRepo(page);
      await visible(page.getByText("isRetryable"));
    },
    crops: [
      {
        name: "diff",
        target: (page) => page.getByRole("region", { name: "Diff" }),
        margin: 0,
        maxHeight: 480,
      },
    ],
  },
  {
    name: "git-history",
    route: { type: "module", module: "forges" },
    storage: { "orbit.git.repo": REPO },
    prepare: async (page) => {
      await openRepo(page);
      await visible(page.getByText("isRetryable"));
      await page.getByRole("region", { name: "Forges" }).press("2");
      await visible(page.getByText("Merge pull request #212"));
    },
  },
  {
    name: "git-history-merge",
    onDemand: true,
    route: { type: "module", module: "forges" },
    storage: { "orbit.git.repo": REPO },
    prepare: async (page) => {
      await openRepo(page);
      await visible(page.getByText("isRetryable"));
      await page.getByRole("region", { name: "Forges" }).press("2");
      await page.getByText("Merge pull request #212").dblclick();
      await visible(page.getByRole("button", { name: "Close the diff" }));
    },
  },
  {
    name: "agent",
    route: { type: "block", id: PLAN },
    storage: { "orbit.agent.panel": "open", "orbit.agent.panelChat": LAUNCH_CHAT },
    portfolio: "agent-panel",
    prepare: async (page) => {
      await visible(page.getByRole("alertdialog", { name: "Action to confirm" }));
    },
    crops: [
      {
        name: "confirm",
        target: (page) => page.getByRole("complementary", { name: "Agent" }),
        margin: 0,
        maxHeight: 760,
      },
    ],
  },
  {
    name: "agent-allow-mail",
    route: { type: "module", module: "agent" },
    storage: { "orbit.agent.provider": "ollama" },
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("button", { name: "Summarize my unread mail" }).first().click();
      await visible(page.getByRole("button", { name: "Allow" }).first());
    },
  },
  {
    name: "agent-history",
    route: { type: "block", id: PLAN },
    storage: { "orbit.agent.panel": "open", "orbit.agent.panelChat": LAUNCH_CHAT },
    onDemand: true,
    prepare: async (page) => {
      const panel = page.getByRole("complementary", { name: "Agent" });
      await panel.getByRole("button", { name: "Plan the launch week", expanded: false }).click();
      await visible(
        panel.getByRole("listbox", { name: "Conversations" }).getByText("Release notes"),
      );
    },
  },
  {
    name: "code-session",
    route: { type: "module", module: "forges" },
    storage: {
      "orbit.agent.panel": "open",
      "orbit.agent.mode": "code",
      "orbit.agent.codeKind": "agent",
      "orbit.agent.codeSession": CODE_SESSION,
    },
    prepare: async (page) => {
      await visible(
        page.getByRole("region", { name: "Code session" }).getByText("src/sync/rename.ts").first(),
      );
      await visible(page.getByRole("alertdialog", { name: "Action to confirm" }));
    },
    crops: [
      {
        name: "panel",
        target: (page) => page.getByRole("complementary", { name: "Agent" }),
        margin: 0,
        maxHeight: 760,
      },
    ],
  },
  {
    name: "palette",
    route: { type: "module", module: "home" },
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }).getByText("Lumen 2.0 launch plan"));
      await page.keyboard.press("Meta+KeyK");
      await visible(page.getByRole("dialog").getByText("Plan the launch week"));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "agent-module",
    route: { type: "module", module: "agent" },
    onDemand: true,
    prepare: async (page) => {
      await page
        .getByRole("listbox", { name: "Conversations" })
        .getByText("Plan the launch week")
        .click();
      await visible(page.getByRole("region", { name: "Conversation" }));
    },
  },
  {
    name: "agent-module-code",
    route: { type: "module", module: "agent" },
    onDemand: true,
    prepare: async (page) => {
      await page
        .getByRole("listbox", { name: "Conversations" })
        .getByText("Fix the sync conflict on rename")
        .click();
      await visible(page.getByRole("region", { name: "Code session" }).getByText("Edited files"));
    },
  },
  {
    name: "agent-module-typing",
    route: { type: "module", module: "agent" },
    onDemand: true,
    prepare: async (page) => {
      await page
        .getByRole("listbox", { name: "Conversations" })
        .getByText("Plan the launch week")
        .click();
      await page
        .getByRole("textbox", { name: "Message to the agent" })
        .fill("Also add a task for the FAQ.\nKeep it under the launch project.\nDue Thursday.");
    },
  },
  {
    name: "palette-filters",
    route: { type: "module", module: "home" },
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }).getByText("Lumen 2.0 launch plan"));
      await page.keyboard.press("Meta+KeyK");
      await page.getByRole("combobox").fill("pric");
      await visible(page.getByRole("group", { name: "Filter results" }));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-apps",
    route: { type: "module", module: "home" },
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Apps");
      await visible(page.getByRole("button", { name: /^GitHub.*accounts?/ }));
      await page.getByRole("button", { name: /^GitHub/ }).click();
      await visible(page.getByRole("region", { name: "GitHub" }));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-mail-rules",
    route: { type: "module", module: "home" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await openMailRules(page);
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-mail-rule",
    route: { type: "module", module: "home" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      const rules = await openMailRules(page);
      await rules.getByRole("button", { name: "More actions" }).first().click();
      await page.getByRole("menuitem", { name: "Edit" }).click();
      await visible(page.getByRole("dialog", { name: "Edit the rule" }));
    },
    crops: [
      {
        name: "dialog",
        target: (page) => page.getByRole("dialog", { name: "Edit the rule" }),
        margin: 24,
      },
    ],
  },
  {
    name: "settings-forge-cli",
    route: { type: "module", module: "home" },
    storage: { "orbit.demo.forge-cli": "offer" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Apps");
      await page.getByRole("button", { name: /^GitHub/ }).click();
      await visible(page.getByRole("button", { name: /Use GitHub CLI \(gh\)/ }));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "telegram",
    route: { type: "module", module: "telegram" },
    storage: { "orbit.demo.whatsapp": "linked" },
    full: false,
    prepare: async (page) => {
      await page.getByRole("listbox", { name: "Chats" }).getByText("Maya Chen").click();
      await visible(
        page.getByRole("region", { name: "Maya Chen" }).getByText("Whiteboard from yesterday"),
      );
    },
    // The chat list in the sidebar, the open chat beside it.
    crops: [{ name: "chat", target: (page) => page.locator("main").locator(".."), margin: 0 }],
  },
  {
    name: "telegram-no-sidebar",
    route: { type: "module", module: "telegram" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("listbox", { name: "Chats" }).getByText("Maya Chen").click();
      await page.getByRole("button", { name: "Hide the sidebar" }).click();
      await visible(page.getByRole("button", { name: "Show the sidebar" }));
    },
    crops: [{ name: "chat", target: (page) => page.locator("main").locator(".."), margin: 0 }],
  },
  {
    name: "telegram-search",
    route: { type: "module", module: "telegram" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("listbox", { name: "Chats" }).getByText("Maya Chen").click();
      const chat = page.getByRole("region", { name: "Maya Chen" });
      await chat.getByRole("button", { name: "Search in this chat" }).click();
      await chat.getByRole("searchbox", { name: "Search in this chat" }).fill("deck");
      await visible(chat.getByRole("list", { name: "Search results" }));
    },
    crops: [{ name: "chat", target: (page) => page.locator("main").locator(".."), margin: 0 }],
  },
  {
    name: "whatsapp",
    route: { type: "module", module: "whatsapp" },
    storage: { "orbit.demo.whatsapp": "linked" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("listbox", { name: "Chats" }).getByText("Climbing Saturday").click();
      await visible(
        page.getByRole("region", { name: "Climbing Saturday" }).getByText("See you there!"),
      );
    },
    crops: [{ name: "chat", target: (page) => page.locator("main").locator(".."), margin: 0 }],
  },
  {
    name: "whatsapp-archived",
    route: { type: "module", module: "whatsapp" },
    storage: { "orbit.demo.whatsapp": "linked" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("button", { name: /Archived/ }).click();
      await page.getByRole("listbox", { name: "Chats" }).getByText("Summer trip 2025").click();
      await visible(page.getByRole("region", { name: "Summer trip 2025" }));
    },
    crops: [{ name: "chat", target: (page) => page.locator("main").locator(".."), margin: 0 }],
  },
  {
    name: "messages",
    route: { type: "module", module: "whatsapp" },
    storage: { "orbit.demo.whatsapp": "linked" },
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("listbox", { name: "Chats" }).getByText("Climbing Saturday").click();
      await visible(page.getByRole("group", { name: "Messaging app" }));
    },
  },
  {
    name: "messages-telegram",
    route: { type: "module", module: "whatsapp" },
    storage: { "orbit.demo.whatsapp": "linked" },
    onDemand: true,
    prepare: async (page) => {
      await page
        .getByRole("group", { name: "Messaging app" })
        .getByRole("button", { name: /^Telegram/ })
        .click();
      await page.getByRole("listbox", { name: "Chats" }).getByText("Maya Chen").click();
      await visible(
        page.getByRole("region", { name: "Maya Chen" }).getByText("Whiteboard from yesterday"),
      );
    },
  },
  {
    name: "whatsapp-composer",
    route: { type: "module", module: "whatsapp" },
    storage: { "orbit.demo.whatsapp": "linked" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("listbox", { name: "Chats" }).getByText("Climbing Saturday").click();
      const chat = page.getByRole("region", { name: "Climbing Saturday" });
      await chat.getByText("See you there!").hover();
      await chat.getByRole("button", { name: "Reply" }).last().click();
      await chat
        .getByRole("textbox", { name: "Message" })
        .fill(
          "Perfect, I'll bring the quickdraws.\nAnd the guidebook.\nSee you at 8:15 at the station.",
        );
      await visible(chat.getByText("Replying to Lea"));
    },
    crops: [{ name: "chat", target: (page) => page.locator("main").locator(".."), margin: 0 }],
  },
  {
    name: "whatsapp-new-chat",
    route: { type: "module", module: "whatsapp" },
    storage: { "orbit.demo.whatsapp": "linked" },
    onDemand: true,
    prepare: async (page) => {
      await page.getByRole("button", { name: "New chat" }).click();
      await page.getByLabel("Phone number").fill("+41 79 000 00 03");
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "telegram-sign-in",
    route: { type: "module", module: "home" },
    storage: { "orbit.demo.telegram": "signed-out" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Apps");
      await page.getByRole("button", { name: /^Telegram/ }).click();
      await visible(page.getByLabel("Your phone number"));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "telegram-code",
    route: { type: "module", module: "home" },
    storage: { "orbit.demo.telegram": "signed-out" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Apps");
      await page.getByRole("button", { name: /^Telegram/ }).click();
      await page.getByLabel("Your phone number").fill("+41 79 555 01 01");
      await page.getByRole("button", { name: "Send code" }).click();
      await visible(page.getByLabel(/Telegram just sent a/));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "telegram-password",
    route: { type: "module", module: "home" },
    storage: { "orbit.demo.telegram": "signed-out" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Apps");
      await page.getByRole("button", { name: /^Telegram/ }).click();
      await page.getByLabel("Your phone number").fill("+41 79 555 01 01");
      await page.getByRole("button", { name: "Send code" }).click();
      await page.getByLabel(/Telegram just sent a/).fill("31337");
      await page.getByRole("button", { name: "Sign in" }).click();
      await visible(page.getByText("Hint: first bike"));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-about",
    route: { type: "module", module: "home" },
    storage: { "orbit.demo.update": "current" },
    full: false,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "About");
      await visible(page.getByRole("button", { name: "Contributors" }));
      await visible(page.getByRole("button", { name: "Check for updates" }));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "layout-airy",
    route: { type: "module", module: "home" },
    split: { type: "module", module: "tasks" },
    storage: { "orbit.appearance.layout": "airy" },
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }).getByText("Lumen 2.0 launch plan"));
      await visible(page.getByText("Onboarding emails"));
    },
  },
  {
    name: "theme-dune",
    route: { type: "block", id: PLAN },
    split: { type: "module", module: "tasks" },
    storage: {
      "orbit.appearance.preset": "dune",
      "orbit.appearance.accent": "amber",
      "orbit.appearance.layout": "airy",
      "orbit.agent.panel": "open",
      "orbit.agent.panelChat": LAUNCH_CHAT,
    },
    prepare: async (page) => {
      await visible(page.locator(".ProseMirror").getByText("Finalize pricing tiers"));
      await visible(page.getByRole("alertdialog", { name: "Action to confirm" }));
    },
  },
  {
    name: "glass",
    route: { type: "module", module: "mail" },
    storage: {
      "orbit.appearance.glass": "on",
      "orbit.appearance.preset": "harbor",
      "orbit.appearance.accent": "blue",
    },
    style: BLURRED_WALLPAPER,
    prepare: async (page) => {
      await visible(page.getByRole("listbox").getByText("Re: Launch date for Lumen 2.0"));
    },
  },
  {
    name: "settings-appearance",
    route: { type: "module", module: "home" },
    full: false,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Appearance");
      await visible(page.getByText("Accent color"));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "rail",
    route: { type: "module", module: "home" },
    full: false,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }).getByText("Lumen 2.0 launch plan"));
    },
    crops: [
      {
        name: "badges",
        target: (page) => page.getByRole("navigation", { name: "Modules" }),
        margin: 12,
        maxHeight: 420,
      },
    ],
  },
  {
    name: "settings-notifications",
    route: { type: "module", module: "home" },
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Notifications");
      await visible(page.getByText("Quiet hours").first());
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "weekly-digest",
    route: { type: "module", module: "home" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await page.keyboard.press("Meta+KeyK");
      await page.keyboard.type("Weekly digest");
      await page.keyboard.press("Enter");
      await visible(page.getByRole("region", { name: "This week" }));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-account",
    route: { type: "module", module: "home" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Orbit account");
      await visible(page.getByText("Sync between devices").first());
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-shortcuts",
    route: { type: "module", module: "home" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Shortcuts");
      await visible(page.getByText(/Shortcuts show up/).first());
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-telegram",
    route: { type: "module", module: "home" },
    full: false,
    onDemand: true,
    storage: { "orbit.demo.telegram": "signed-out" },
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Apps");
      await page.getByRole("button", { name: /^Telegram/ }).click();
      const panel = page.getByRole("region", { name: "Telegram" });
      await panel.getByLabel(/phone number/).fill("+33 6 12 34 56 78");
      await panel.getByRole("button", { name: "Send code" }).click();
      await panel.getByLabel(/Telegram just sent a/).fill("12345");
      await panel.getByRole("button", { name: "Sign in", exact: true }).click();
      await visible(page.getByText("The code expired: ask for a new one."));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-trello",
    route: { type: "module", module: "home" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Apps");
      await page.getByRole("button", { name: /^Trello/ }).click();
      const panel = page.getByRole("region", { name: "Trello" });
      await visible(panel.getByText("@alex_northwind"));
      await visible(panel.getByRole("combobox", { name: "Board for new cards" }));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-vault",
    route: { type: "module", module: "home" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Apps");
      await page.getByRole("button", { name: /^Markdown vaults/ }).click();
      await visible(page.getByRole("region", { name: "Markdown vaults" }));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-vault-ssh",
    route: { type: "module", module: "home" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Apps");
      await page.getByRole("button", { name: /^Markdown vaults/ }).click();
      await page.getByRole("button", { name: "Add remote folder…" }).click();
      await page.getByLabel("Host").fill("dev@lumen-server");
      await page.getByLabel("Port").fill("2222");
      await page.getByLabel("Folder path").fill("/srv/orbit-dayz");
      await page.getByRole("button", { name: "Test", exact: true }).click();
      await visible(page.getByText(/Key accepted/));
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  {
    name: "settings-data",
    route: { type: "module", module: "home" },
    full: false,
    onDemand: true,
    prepare: async (page) => {
      await visible(page.getByRole("listbox", { name: "Home" }));
      await openSettings(page, "Data");
      await visible(page.getByText(/Database/).first());
    },
    crops: [{ name: "dialog", target: (page) => page.getByRole("dialog"), margin: 0 }],
  },
  ...(["", "-done"] as const).map(
    (step): Shot => ({
      name: `settings-apple-notes${step}`,
      route: { type: "module", module: "home" },
      full: false,
      onDemand: true,
      prepare: async (page) => {
        await visible(page.getByRole("listbox", { name: "Home" }));
        await openSettings(page, "Data");
        await page.getByRole("button", { name: "Import from Apple Notes" }).click();
        const start = page.getByRole("button", { name: "Import", exact: true });
        await visible(start);
        if (step) {
          await start.click();
          await visible(page.getByText(/Notes imported/));
        }
      },
      crops: [{ name: "dialog", target: (page) => page.getByRole("dialog").last(), margin: 0 }],
    }),
  ),
  {
    name: "update",
    // The board's empty column bottoms make a quiet backdrop for the toast.
    route: { type: "module", module: "tasks" },
    storage: { "orbit.demo.update": "available" },
    full: false,
    prepare: async (page) => {
      await visible(page.getByText("Onboarding emails"));
      await visible(page.getByRole("status").filter({ hasText: "is available" }));
    },
    crops: [
      {
        name: "toast",
        target: (page) => page.getByRole("status").filter({ hasText: "is available" }),
        margin: 12,
      },
    ],
  },
];

function layoutFor(route: Shot["route"], split?: Shot["route"]): string {
  const pane = { id: "pane-demo", history: [route], index: 0 };
  if (!split) {
    return JSON.stringify({
      panes: [pane],
      focused: 0,
      maximized: false,
      tree: { type: "pane", id: pane.id },
    });
  }
  const second = { id: "pane-demo-2", history: [split], index: 0 };
  return JSON.stringify({
    panes: [pane, second],
    focused: 0,
    maximized: false,
    tree: {
      type: "split",
      id: "split-demo",
      direction: "row",
      children: [
        { type: "pane", id: pane.id },
        { type: "pane", id: second.id },
      ],
    },
  });
}

/** The target's box grown to `min` around its center, kept inside the window. */
function cropRect(box: Rect, crop: Crop): Rect {
  const margin = crop.margin ?? 24;
  const min = crop.min ?? { width: 0, height: 0 };
  const width = Math.min(VIEWPORT.width, Math.max(box.width + 2 * margin, min.width));
  const full = Math.min(VIEWPORT.height, Math.max(box.height + 2 * margin, min.height));
  if (crop.maxHeight !== undefined && full > crop.maxHeight) {
    return {
      ...cropRect(box, { ...crop, maxHeight: undefined }),
      y: Math.round(box.y),
      height: crop.maxHeight,
    };
  }
  const height = full;
  const clamp = (value: number, size: number, limit: number) =>
    Math.max(0, Math.min(limit - size, value));
  return {
    x: Math.round(clamp(box.x + box.width / 2 - width / 2, width, VIEWPORT.width)),
    y: Math.round(clamp(box.y + box.height / 2 - height / 2, height, VIEWPORT.height)),
    width: Math.round(width),
    height: Math.round(height),
  };
}

interface FrameOptions {
  png: string;
  theme: Theme;
  width: number;
  /** Full window: the macOS traffic lights go in the gap the title bar leaves for them. */
  window: boolean;
  type: "image/webp" | "image/png";
  quality: number;
}

/** Runs in the browser: rounded window, border, soft shadow, gradient backdrop, encoded. */
async function frameInPage(options: FrameOptions): Promise<string> {
  const image = new Image();
  image.src = `data:image/png;base64,${options.png}`;
  await image.decode();
  const pad = Math.round(options.width * (options.window ? 0.05 : 0.06));
  const scale = (options.width - 2 * pad) / image.naturalWidth;
  const shotWidth = image.naturalWidth * scale;
  const shotHeight = image.naturalHeight * scale;
  const canvas = document.createElement("canvas");
  canvas.width = options.width;
  canvas.height = Math.round(shotHeight + 2 * pad);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas");
  const dark = options.theme === "dark";

  const backdrop = context.createLinearGradient(0, 0, canvas.width, canvas.height);
  backdrop.addColorStop(0, dark ? "#232a3d" : "#f4f6fb");
  backdrop.addColorStop(1, dark ? "#0b0d13" : "#dde3ee");
  context.fillStyle = backdrop;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const glow = context.createRadialGradient(
    canvas.width * 0.2,
    0,
    0,
    canvas.width * 0.2,
    0,
    canvas.width * 0.7,
  );
  glow.addColorStop(0, dark ? "rgba(91,141,239,0.22)" : "rgba(91,141,239,0.16)");
  glow.addColorStop(1, "rgba(91,141,239,0)");
  context.fillStyle = glow;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const unit = scale * 2;
  const radius = 11 * unit;
  const shape = new Path2D();
  shape.roundRect(pad, pad, shotWidth, shotHeight, radius);
  context.save();
  context.shadowColor = dark ? "rgba(0,0,0,0.55)" : "rgba(30,41,59,0.22)";
  context.shadowBlur = 40 * unit;
  context.shadowOffsetY = 14 * unit;
  context.fillStyle = dark ? "#000" : "#fff";
  context.fill(shape);
  context.restore();

  context.save();
  context.clip(shape);
  context.imageSmoothingQuality = "high";
  context.drawImage(image, pad, pad, shotWidth, shotHeight);
  context.restore();

  if (options.window) {
    const lights = ["#ff5f57", "#febc2e", "#28c840"];
    lights.forEach((color, index) => {
      context.beginPath();
      context.arc(pad + (20 + index * 20) * unit, pad + 20 * unit, 6 * unit, 0, Math.PI * 2);
      context.fillStyle = color;
      context.fill();
      context.lineWidth = 0.5 * unit;
      context.strokeStyle = "rgba(0,0,0,0.18)";
      context.stroke();
    });
  }

  context.lineWidth = Math.max(1, unit);
  context.strokeStyle = dark ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.12)";
  context.stroke(shape);

  const url = canvas.toDataURL(options.type, options.quality);
  if (!url.startsWith(`data:${options.type}`)) throw new Error(`${options.type} not supported`);
  return url.slice(url.indexOf(",") + 1);
}

async function frame(
  framer: Page,
  png: Buffer,
  options: Omit<FrameOptions, "png">,
  file: string,
): Promise<void> {
  const encoded = await framer.evaluate(frameInPage, { ...options, png: png.toString("base64") });
  await writeFile(file, Buffer.from(encoded, "base64"));
  console.log(`  ${path.relative(outRoot, file)}`);
}

async function shoot(browser: Browser, url: string, shot: Shot, theme: Theme, framer: Page) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: SCALE,
    userAgent: MAC_CHROME,
    locale: "en-US",
    timezoneId: TIMEZONE,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  const storage: Record<string, string> = {
    "orbit.theme": theme,
    "orbit.language": "en",
    "orbit.layout": layoutFor(shot.route, shot.split),
    "orbit.agent.panel": "closed",
    ...shot.storage,
  };
  await context.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
  }, storage);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("console", (message) => {
    const text = message.text();
    // A mail's frame reports the web images and init scripts it blocks: that is the point.
    if (message.location().url === "about:srcdoc") return;
    if (text.startsWith("[demo]") || message.type() === "error") problems.push(text);
  });
  await page.clock.setFixedTime(new Date(FIXED_NOW));
  await page.goto(`${url}screenshots/index.html`);
  await page.evaluate(() => document.fonts.ready);
  if (shot.style) await page.addStyleTag({ content: shot.style });
  await shot.prepare(page);
  // Let pop-in transitions and late resources settle before the picture.
  await page.waitForTimeout(400);
  if (problems.length > 0) {
    throw new Error(`${shot.name} (${theme}):\n  ${problems.join("\n  ")}`);
  }

  const options = { animations: "disabled", caret: "hide" } as const;
  if (shot.full !== false) {
    const png = await page.screenshot(options);
    const base = `${shot.name}-${theme}`;
    await frame(
      framer,
      png,
      { theme, width: README_WIDTH, window: true, type: "image/webp", quality: WEBP_QUALITY },
      path.join(readmeDir, `${base}.webp`),
    );
    if (shot.portfolio && theme === "light") {
      await frame(
        framer,
        png,
        { theme, width: PORTFOLIO_WIDTH, window: true, type: "image/png", quality: 1 },
        path.join(portfolioDir, `${shot.portfolio}.png`),
      );
    }
  }
  for (const crop of shot.crops ?? []) {
    const box = await crop.target(page).first().boundingBox();
    if (!box) throw new Error(`${shot.name}/${crop.name}: target not on screen`);
    const clip = cropRect(box, crop);
    const png = await page.screenshot({ ...options, clip });
    const width = Math.min(README_WIDTH, Math.round(clip.width * SCALE * 1.12));
    await frame(
      framer,
      png,
      { theme, width, window: false, type: "image/webp", quality: WEBP_QUALITY },
      path.join(readmeDir, `${shot.name}-${crop.name}-${theme}.webp`),
    );
  }
  await context.close();
}

async function main(): Promise<void> {
  const configFile = path.join(here, "vite.config.ts");
  await build({ configFile, logLevel: "warn" });
  const server = await preview({ configFile, preview: { port: 4173, strictPort: false } });
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error("vite preview has no local URL");

  const only = process.env.ORBIT_SCREENS_ONLY?.split(",");
  if (!only) {
    await rm(readmeDir, { recursive: true, force: true });
    await rm(portfolioDir, { recursive: true, force: true });
  }
  await mkdir(readmeDir, { recursive: true });
  await mkdir(portfolioDir, { recursive: true });

  // The framing stays in Chromium, which encodes WebP.
  const browser = await chromium.launch();
  const shooter = process.env.ORBIT_SCREENS_BROWSER === "webkit" ? await webkit.launch() : browser;
  try {
    const framer = await browser.newPage();
    const wanted = (shot: Shot) => (only ? only.includes(shot.name) : !shot.onDemand);
    for (const shot of SHOTS.filter(wanted)) {
      for (const theme of ["light", "dark"] as const) {
        console.log(`${shot.name} (${theme})`);
        await shoot(shooter, url, shot, theme, framer);
      }
    }
  } finally {
    if (shooter !== browser) await shooter.close();
    await browser.close();
    await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
  }
  console.log(`Done: ${readmeDir} and ${portfolioDir}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
