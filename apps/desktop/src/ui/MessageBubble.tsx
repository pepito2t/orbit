import { type JSX, Show } from "solid-js";

/**
 * A chat message. Theirs on paper with an edge, mine in the accent; the last of a run gets the
 * sharp tail corner and the time in mono underneath.
 */
export function MessageBubble(props: {
  mine: boolean;
  /** First and last of a run of messages from the same sender. */
  first?: boolean;
  last?: boolean;
  time?: string;
  /** Tooltip, e.g. the full date. */
  title?: string;
  /** Outlined in the accent, e.g. the message a quote jumped to. */
  highlighted?: boolean;
  /** Under the bubble, before the time: reactions and the like. */
  below?: JSX.Element;
  /** Beside the time: a sent message's delivery ticks. */
  status?: JSX.Element;
  /** The time and status at the bubble's bottom right, inside it, rather than underneath. */
  timeInside?: boolean;
  children: JSX.Element;
}): JSX.Element {
  const first = () => props.first ?? true;
  const last = () => props.last ?? true;
  return (
    <div class="flex min-w-0 max-w-full flex-col" classList={{ "items-end": props.mine }}>
      <div
        title={props.title}
        data-mine={props.mine ? "" : undefined}
        class="flex max-w-full flex-col gap-1 rounded-card px-3 py-2 text-body"
        classList={{
          "bg-accent text-accent-contrast": props.mine,
          "border border-border-strong bg-bubble text-text": !props.mine,
          "rounded-tr-dot": props.mine && !first(),
          "rounded-br-dot": props.mine && last(),
          "rounded-br-key": props.mine && !last(),
          "rounded-tl-dot": !props.mine && !first(),
          "rounded-bl-dot": !props.mine && last(),
          "rounded-bl-key": !props.mine && !last(),
          "ring-2 ring-accent ring-offset-2 ring-offset-bg": props.highlighted,
        }}
      >
        {props.children}
        <Show when={props.timeInside && last() && props.time}>
          <span
            class="-mt-0.5 flex items-center gap-1 self-end"
            classList={{ "text-muted": !props.mine, "opacity-80": props.mine }}
          >
            <time class="font-mono text-mono">{props.time}</time>
            {props.status}
          </span>
        </Show>
      </div>
      {props.below}
      <Show when={!props.timeInside && last() && props.time}>
        <span class="mt-0.5 flex items-center gap-1 px-1">
          <time class="font-mono text-mono text-muted">{props.time}</time>
          {props.status}
        </span>
      </Show>
    </div>
  );
}
