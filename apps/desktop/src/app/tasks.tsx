import Circle from "lucide-solid/icons/circle";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import CircleDot from "lucide-solid/icons/circle-dot";
import CircleX from "lucide-solid/icons/circle-x";
import Minus from "lucide-solid/icons/minus";
import SignalHigh from "lucide-solid/icons/signal-high";
import SignalLow from "lucide-solid/icons/signal-low";
import SignalMedium from "lucide-solid/icons/signal-medium";
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point";
import { type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { BlockKind, Priority, TaskStatus } from "../bindings";
import { intlLocale, t } from "../i18n";
import { BlockIcon } from "./blocks";
import { summaryOf } from "./summaries";

type Icon = (props: { size?: number; class?: string }) => JSX.Element;

export const STATUSES: { value: TaskStatus; label: string; icon: Icon; colorClass: string }[] = [
  {
    value: "todo",
    get label() {
      return t("To do");
    },
    icon: Circle,
    colorClass: "text-muted",
  },
  {
    value: "in_progress",
    get label() {
      return t("In progress");
    },
    icon: CircleDot,
    colorClass: "text-warning",
  },
  {
    value: "done",
    get label() {
      return t("Done");
    },
    icon: CircleCheck,
    colorClass: "text-success",
  },
  {
    value: "cancelled",
    get label() {
      return t("Cancelled");
    },
    icon: CircleX,
    colorClass: "text-muted",
  },
];

export const PRIORITIES: { value: Priority; label: string; icon: Icon; colorClass: string }[] = [
  {
    value: "urgent",
    get label() {
      return t("Urgent");
    },
    icon: TriangleAlert,
    colorClass: "text-danger",
  },
  {
    value: "high",
    get label() {
      return t("High");
    },
    icon: SignalHigh,
    colorClass: "text-text",
  },
  {
    value: "medium",
    get label() {
      return t("Medium");
    },
    icon: SignalMedium,
    colorClass: "text-text",
  },
  {
    value: "low",
    get label() {
      return t("Low");
    },
    icon: SignalLow,
    colorClass: "text-muted",
  },
];

export const statusMeta = (status: TaskStatus | null | undefined) =>
  STATUSES.find((entry) => entry.value === status) ?? (STATUSES[0] as (typeof STATUSES)[number]);

export const priorityMeta = (priority: Priority | null | undefined) =>
  PRIORITIES.find((entry) => entry.value === priority);

export function StatusIcon(props: {
  status: TaskStatus | null | undefined;
  size?: number;
  /** Replaces the status colour, e.g. the task tint on a mention chip. */
  colorClass?: string;
  /** To do drawn dashed, as the task list and board show it. */
  dashed?: boolean;
}): JSX.Element {
  const meta = () => statusMeta(props.status);
  return (
    <Dynamic
      component={props.dashed && meta().value === "todo" ? CircleDashed : meta().icon}
      size={props.size ?? 15}
      class={`shrink-0 ${props.colorClass ?? meta().colorClass}`}
      aria-label={meta().label}
    />
  );
}

/** A block's icon in a row: a task shows its status, so a task still to do never looks done. */
export function RowIcon(props: { id: string; kind: BlockKind; size?: number }): JSX.Element {
  return (
    <Show when={props.kind === "task"} fallback={<BlockIcon kind={props.kind} size={props.size} />}>
      <StatusIcon status={summaryOf(props.id)?.status} size={props.size} />
    </Show>
  );
}

export function PriorityIcon(props: {
  priority: Priority | null | undefined;
  size?: number;
}): JSX.Element {
  const meta = () => priorityMeta(props.priority);
  return (
    <Dynamic
      component={meta()?.icon ?? Minus}
      size={props.size ?? 15}
      class={`shrink-0 ${meta()?.colorClass ?? "text-muted"}`}
      aria-label={meta()?.label ?? t("No priority")}
    />
  );
}

/** "2026-12-08" → "8 Dec", and whether it is already past. */
export function formatDue(due: string, today = new Date()): { label: string; overdue: boolean } {
  const [year = 0, month = 1, day = 1] = due.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return {
    label: date.toLocaleDateString(intlLocale(), { day: "numeric", month: "short" }),
    overdue: date < startOfToday,
  };
}
