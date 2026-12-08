import { listen } from "@tauri-apps/api/event";
import { createEffect, createResource, createSignal, on, onCleanup, onMount } from "solid-js";
import { type BadgeCounts, type BadgeStyle, commands } from "../bindings";
import { agentVersion, panelOpen } from "./agents";
import { dataVersion, ready } from "./blocks";
import { codeVersion } from "./code";
import type { ModuleId } from "./layout";
import { localDate } from "./reminders";
import { notificationsVersion } from "./state";
import { WEB_APPS_UNREAD_EVENT } from "./web-apps";

const REFRESH_MS = 60_000;

export type Badge = { value: number | null; danger: boolean };

/** The rail modules that carry a badge, and their settings key. */
const STYLE_KEYS = {
  mail: "mail",
  calendar: "calendar",
  tasks: "tasks",
  forges: "forges",
  agents: "agent",
} as const satisfies Partial<Record<ModuleId, string>>;

type BadgedModule = keyof typeof STYLE_KEYS;

/** What waits in a module: a count, or `null` for "something, now" (a dot). */
export function waiting(counts: BadgeCounts, module: BadgedModule): Badge | null {
  switch (module) {
    case "mail":
      return counts.mail > 0 ? { value: counts.mail, danger: false } : null;
    case "calendar":
      if (counts.event_soon) return { value: null, danger: false };
      return counts.invitations > 0 ? { value: counts.invitations, danger: false } : null;
    case "tasks": {
      const due = counts.tasks_overdue + counts.tasks_today;
      return due > 0 ? { value: due, danger: counts.tasks_overdue > 0 } : null;
    }
    case "forges":
      return counts.forges > 0 ? { value: counts.forges, danger: false } : null;
    case "agents":
      return counts.agent_waiting ? { value: null, danger: false } : null;
  }
}

/**
 * A badge hides while its module is on screen and comes back only when its count grows past
 * what was seen there; a dot (an event about to start, an agent waiting) always shows.
 */
export function visibleBadge(
  badge: Badge | null,
  seen: number,
  viewing: boolean,
  style: BadgeStyle,
): Badge | null {
  if (!badge || viewing || style === "none") return null;
  if (badge.value !== null && badge.value <= seen) return null;
  return style === "dot" ? { ...badge, value: null } : badge;
}

const isBadged = (module: ModuleId | undefined): module is BadgedModule =>
  module !== undefined && module in STYLE_KEYS;

export interface RailBadges {
  badge: (module: ModuleId) => Badge | null;
  webAppBadge: (id: string) => Badge | null;
  unread: () => number;
  bellDot: () => boolean;
}

/** Badge counts for the rail, refreshed on changes and every minute; also the Dock and tray. */
export function useRailBadges(
  activeModule: () => ModuleId | undefined,
  activeWebApp: () => string | undefined = () => undefined,
): RailBadges {
  const [tick, setTick] = createSignal(0);
  onMount(() => {
    const refresh = () => setTick((value) => value + 1);
    const timer = setInterval(refresh, REFRESH_MS);
    const stopWebApps = listen(WEB_APPS_UNREAD_EVENT, refresh).catch(() => () => {});
    onCleanup(() => {
      clearInterval(timer);
      void stopWebApps.then((stop) => stop());
    });
  });
  const [counts] = createResource(
    () => [notificationsVersion(), dataVersion(), agentVersion(), codeVersion(), tick()],
    () => commands.badgeCounts(localDate(new Date())),
  );
  const [settings] = createResource(notificationsVersion, () => commands.notificationSettings());
  const bellStyle = () => {
    const styles = ready(settings)?.badges;
    return styles?.bell ?? "number";
  };
  const [seen, setSeen] = createSignal<Partial<Record<BadgedModule, number>>>({});

  createEffect(() => {
    const current = ready(counts);
    if (!current) return;
    const active = activeModule();
    setSeen((before) => {
      const next = { ...before };
      for (const module of Object.keys(STYLE_KEYS) as BadgedModule[]) {
        const value = waiting(current, module)?.value ?? 0;
        next[module] = module === active ? value : Math.min(before[module] ?? 0, value);
      }
      return next;
    });
  });

  createEffect(
    on([() => ready(counts)?.unread, () => ready(settings)], ([unread, current]) => {
      if (unread === undefined || !current) return;
      commands
        .setAppBadge(current.dock_badge ? unread : null, current.tray_dot && unread > 0)
        .catch((error: unknown) => console.warn("cannot set the app badge", error));
    }),
  );

  return {
    badge: (module) => {
      const current = ready(counts);
      if (!current || !isBadged(module)) return null;
      const viewing = activeModule() === module || (module === "agents" && panelOpen());
      const styles = ready(settings)?.badges;
      const style = styles?.[STYLE_KEYS[module]] ?? "number";
      return visibleBadge(waiting(current, module), seen()[module] ?? 0, viewing, style);
    },
    // The site's title already clears once read there, so no "seen" count is kept.
    webAppBadge: (id) => {
      const unread = ready(counts)?.web_apps?.find((entry) => entry.id === id);
      if (!unread || activeWebApp() === id) return null;
      return { value: unread.count, danger: false };
    },
    unread: () => (bellStyle() === "none" ? 0 : (ready(counts)?.unread ?? 0)),
    bellDot: () => bellStyle() === "dot",
  };
}
