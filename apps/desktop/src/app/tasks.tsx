import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import CircleDotDashed from "lucide-solid/icons/circle-dot-dashed";
import CircleX from "lucide-solid/icons/circle-x";
import Minus from "lucide-solid/icons/minus";
import SignalHigh from "lucide-solid/icons/signal-high";
import SignalLow from "lucide-solid/icons/signal-low";
import SignalMedium from "lucide-solid/icons/signal-medium";
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point";
import { type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { BlockKind, Priority, TaskStatus } from "../bindings";
import { BlockIcon } from "./blocks";
import { summaryOf } from "./summaries";

type Icon = (props: { size?: number; class?: string }) => JSX.Element;

export const STATUSES: { value: TaskStatus; label: string; icon: Icon; colorClass: string }[] = [
  { value: "todo", label: "To do", icon: CircleDashed, colorClass: "text-muted" },
  {
    value: "in_progress",
    label: "In progress",
    icon: CircleDotDashed,
    colorClass: "text-kind-mail",
  },
  { value: "done", label: "Done", icon: CircleCheck, colorClass: "text-kind-task" },
  { value: "cancelled", label: "Cancelled", icon: CircleX, colorClass: "text-muted" },
];

export const PRIORITIES: { value: Priority; label: string; icon: Icon; colorClass: string }[] = [
  { value: "urgent", label: "Urgent", icon: TriangleAlert, colorClass: "text-danger" },
  { value: "high", label: "High", icon: SignalHigh, colorClass: "text-text" },
  { value: "medium", label: "Medium", icon: SignalMedium, colorClass: "text-text" },
  { value: "low", label: "Low", icon: SignalLow, colorClass: "text-muted" },
];

export const statusMeta = (status: TaskStatus | null | undefined) =>
  STATUSES.find((entry) => entry.value === status) ?? (STATUSES[0] as (typeof STATUSES)[number]);

export const priorityMeta = (priority: Priority | null | undefined) =>
  PRIORITIES.find((entry) => entry.value === priority);

export function StatusIcon(props: {
  status: TaskStatus | null | undefined;
  size?: number;
}): JSX.Element {
  const meta = () => statusMeta(props.status);
  return (
    <Dynamic
      component={meta().icon}
      size={props.size ?? 15}
      class={`shrink-0 ${meta().colorClass}`}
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
      aria-label={meta()?.label ?? "No priority"}
    />
  );
}

/** "2026-12-08" → "8 Dec", and whether it is already past. */
export function formatDue(due: string, today = new Date()): { label: string; overdue: boolean } {
  const [year = 0, month = 1, day = 1] = due.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return {
    label: date.toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
    overdue: date < startOfToday,
  };
}
