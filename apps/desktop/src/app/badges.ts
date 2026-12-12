import { createEffect, createResource, createSignal, onCleanup, onMount } from "solid-js";
import { type BadgeCounts, type BadgeStyle, commands } from "../bindings";
import { agentVersion, panelOpen } from "./agents";
import { dataVersion, ready } from "./blocks";
import { localDay } from "./calendar";
import { codeVersion } from "./code";
import type { ModuleId } from "./layout";
import { notificationsVersion } from "./state";

const REFRESH_MS = 60_000;

export type Badge = { value: number | null; danger: boolean };

/** What carries a badge (the rail modules, and the title bar's Agent button), and its settings key. */
const STYLE_KEYS = {
  mail: "mail",
  calendar: "calendar",
  tasks: "tasks",
  forges: "forges",
  agents: "agent",
} as const satisfies Partial<Record<ModuleId | "agents", string>>;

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

export type TrayAttention = "meeting" | "mail" | "telegram" | "other";

/** What colors the menu bar icon's core: a meeting, then mail, then Telegram, then the rest. */
export function trayAttention(
  badges: Record<string, Badge | null | undefined>,
): TrayAttention | null {
  if (badges.calendar && badges.calendar.value === null) return "meeting";
  if (badges.mail) return "mail";
  if (badges.telegram) return "telegram";
  return Object.values(badges).some(Boolean) ? "other" : null;
}

const isBadged = (module: ModuleId | "agents" | undefined): module is BadgedModule =>
  module !== undefined && module in STYLE_KEYS;

export interface RailBadges {
  badge: (module: ModuleId | "agents") => Badge | null;
}

/** Badge counts for the rail, refreshed on changes and every minute. */
export function useRailBadges(activeModule: () => ModuleId | undefined): RailBadges {
  const [tick, setTick] = createSignal(0);
  onMount(() => {
    const timer = setInterval(() => setTick((value) => value + 1), REFRESH_MS);
    onCleanup(() => clearInterval(timer));
  });
  const [counts] = createResource(
    () => [notificationsVersion(), dataVersion(), agentVersion(), codeVersion(), tick()],
    () => commands.badgeCounts(localDay(new Date())),
  );
  const [settings] = createResource(notificationsVersion, () => commands.notificationSettings());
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

  return {
    badge: (module) => {
      const current = ready(counts);
      if (!current || !isBadged(module)) return null;
      const viewing = activeModule() === module || (module === "agents" && panelOpen());
      const styles = ready(settings)?.badges;
      const style = styles?.[STYLE_KEYS[module]] ?? "number";
      return visibleBadge(waiting(current, module), seen()[module] ?? 0, viewing, style);
    },
  };
}
