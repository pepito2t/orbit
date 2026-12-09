import { type SimpleIcon, siDiscord } from "simple-icons";
import { createSignal } from "solid-js";
import { commands, type WebApp } from "../bindings";
import { t } from "../i18n";
import { navigate } from "./layout";
import { showError, updateLayout } from "./state";

/** Rust says a web app's page title changed what its badge shows. */
export const WEB_APPS_UNREAD_EVENT = "web-apps-unread";
/** Rust saved a change to a web app, like its icon arriving after it was added. */
export const WEB_APPS_CHANGED_EVENT = "web-apps-changed";

export interface WebAppPreset {
  name: string;
  url: string;
  color: string;
  icon?: SimpleIcon;
}

export const WEB_APP_PRESETS: WebAppPreset[] = [
  { name: "Slack", url: "https://app.slack.com/client", color: "#4a154b" },
  { name: "Discord", url: "https://discord.com/app", color: "#5865f2", icon: siDiscord },
];

const [webApps, setWebApps] = createSignal<WebApp[]>([]);
const [unreadVersion, setUnreadVersion] = createSignal(0);
export const webAppsUnreadVersion = unreadVersion;
export const bumpWebAppsUnread = (): void => {
  setUnreadVersion((value) => value + 1);
};

export { webApps };

export async function loadWebApps(): Promise<void> {
  try {
    setWebApps(await commands.webApps());
  } catch (error) {
    console.warn("cannot load the web apps", error);
  }
}

export function webAppById(id: string): WebApp | undefined {
  return webApps().find((app) => app.id === id);
}

/** The preset a web app was made from, for its brand colour and logo. */
export function presetOf(app: WebApp): WebAppPreset | undefined {
  return WEB_APP_PRESETS.find((preset) => hostOf(preset.url) === hostOf(app.url));
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function openWebApp(id: string): void {
  updateLayout((current) => navigate(current, { type: "web", id }));
}

/** Moves a web app one place up (-1) or down (1). */
export function reorder(apps: WebApp[], id: string, step: -1 | 1): WebApp[] {
  const from = apps.findIndex((app) => app.id === id);
  const to = from + step;
  if (from === -1 || to < 0 || to >= apps.length) return apps;
  const next = [...apps];
  [next[from], next[to]] = [next[to] as WebApp, next[from] as WebApp];
  return next;
}

export async function moveWebApp(id: string, step: -1 | 1): Promise<void> {
  const next = reorder(webApps(), id, step);
  setWebApps(next);
  try {
    await commands.setWebAppOrder(next.map((app) => app.id));
  } catch (error) {
    showError(error, t("Couldn't reorder your web apps."));
    await loadWebApps();
  }
}
