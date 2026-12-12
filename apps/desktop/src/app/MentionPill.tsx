import { HoverCard } from "@kobalte/core/hover-card";
import { For, type JSX, Match, Show, Switch } from "solid-js";
import type { MentionAttrs } from "../editor/mention";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { BlockIcon, displayTitle, KIND_META } from "./blocks";
import { openBlock } from "./state";
import { summaryOf } from "./summaries";
import { TagPill } from "./tags";
import { formatDue, StatusIcon, statusMeta } from "./tasks";

const pillClass =
  "inline-flex h-5 max-w-72 cursor-pointer items-center gap-1 rounded-full border px-1.5 align-middle text-[0.9em] leading-none";

/** A live @mention: title, type and task status stay current while the target changes. */
export function MentionPill(props: { attrs: MentionAttrs }): JSX.Element {
  const summary = () => (props.attrs.id ? summaryOf(props.attrs.id) : null);

  return (
    <Show
      when={summary()}
      fallback={
        <span
          class={`${pillClass} border-dashed border-border text-muted`}
          title={summary() === null ? t("Target not found") : undefined}
        >
          {props.attrs.label}
        </span>
      }
    >
      {(current) => (
        <HoverCard openDelay={350} closeDelay={100} placement="top-start" gutter={6}>
          <HoverCard.Trigger
            as="span"
            role="link"
            tabIndex={-1}
            onClick={(event: MouseEvent) => openBlock(current().block.id, event.shiftKey)}
            class={`${pillClass} border-transparent ${
              current().block.kind === "person"
                ? "bg-accent-soft text-accent hover:bg-selected"
                : "bg-hover text-text hover:bg-selected"
            }`}
          >
            <Switch fallback={<BlockIcon kind={current().block.kind} size={12} />}>
              <Match when={current().block.kind === "task"}>
                <StatusIcon
                  status={current().status}
                  size={12}
                  colorClass={KIND_META.task.colorClass}
                />
              </Match>
              <Match when={current().block.kind === "person"}>
                <Avatar name={displayTitle(current().block)} size={14} />
              </Match>
            </Switch>
            <span class="truncate">{displayTitle(current().block)}</span>
          </HoverCard.Trigger>
          <HoverCard.Portal>
            <HoverCard.Content class="z-50 w-72 rounded-tile border border-border bg-elev-2 p-3 shadow-menu data-[expanded]:animate-pop-in">
              <div class="mb-1 flex items-center gap-1.5 text-meta text-muted">
                <BlockIcon kind={current().block.kind} size={12} />
                {t(KIND_META[current().block.kind].label)}
              </div>
              <p class="font-medium">{displayTitle(current().block)}</p>
              <Show when={current().block.kind === "task"}>
                <p class="mt-2 flex items-center gap-1.5 text-meta">
                  <StatusIcon status={current().status} size={13} />
                  {statusMeta(current().status).label}
                  <Show when={current().due}>
                    {(due) => (
                      <span class="text-muted">
                        {t("· due {date}", { date: formatDue(due()).label })}
                      </span>
                    )}
                  </Show>
                </p>
              </Show>
              <Show when={current().tags.length > 0}>
                <p class="mt-2 flex flex-wrap gap-1">
                  <For each={current().tags}>{(tag) => <TagPill tag={tag} />}</For>
                </p>
              </Show>
            </HoverCard.Content>
          </HoverCard.Portal>
        </HoverCard>
      )}
    </Show>
  );
}
