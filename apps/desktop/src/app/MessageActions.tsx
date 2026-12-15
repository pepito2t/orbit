import { Popover } from "@kobalte/core/popover";
import Download from "lucide-solid/icons/download";
import HeartPlus from "lucide-solid/icons/heart-plus";
import Reply from "lucide-solid/icons/reply";
import X from "lucide-solid/icons/x";
import { createSignal, For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { iconButton } from "../ui/inputs";
import { QUICK_REACTIONS, type ThreadQuote, type ThreadReaction } from "./messaging";
import { mediaLabel } from "./telegram";

/** The buttons beside a bubble, shown on hover: reply, react from a few common emoji, download. */
export function MessageActions(props: {
  onReply: () => void;
  onReact: (emoji: string) => void;
  /** For a message whose media can be saved. */
  onDownload?: () => Promise<void>;
}): JSX.Element {
  const [picking, setPicking] = createSignal(false);
  const [downloading, setDownloading] = createSignal(false);
  const download = async () => {
    setDownloading(true);
    await props.onDownload?.();
    setDownloading(false);
  };
  return (
    <div
      class="flex shrink-0 items-center self-center opacity-0 group-hover:opacity-100 focus-within:opacity-100"
      classList={{ "opacity-100": picking() || downloading() }}
    >
      <button
        type="button"
        aria-label={t("Reply")}
        title={t("Reply")}
        onClick={() => props.onReply()}
        class={`${iconButton} size-7`}
      >
        <Reply size={14} />
      </button>
      <Popover open={picking()} onOpenChange={setPicking} placement="top" gutter={4}>
        <Popover.Trigger aria-label={t("React")} title={t("React")} class={`${iconButton} size-7`}>
          <HeartPlus size={14} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content class="z-50 flex gap-0.5 rounded-full border border-border bg-elev-2 p-1 shadow-menu data-[expanded]:animate-pop-in">
            <For each={QUICK_REACTIONS}>
              {(emoji) => (
                <button
                  type="button"
                  aria-label={t("React with {emoji}", { emoji })}
                  title={t("React with {emoji}", { emoji })}
                  onClick={() => {
                    setPicking(false);
                    props.onReact(emoji);
                  }}
                  class="flex size-8 items-center justify-center rounded-full text-lg hover:bg-hover"
                >
                  {emoji}
                </button>
              )}
            </For>
          </Popover.Content>
        </Popover.Portal>
      </Popover>
      <Show when={props.onDownload}>
        <button
          type="button"
          aria-label={t("Download")}
          title={t("Download")}
          aria-busy={downloading()}
          disabled={downloading()}
          onClick={() => void download()}
          class={`${iconButton} size-7`}
        >
          <Download size={14} />
        </button>
      </Show>
    </div>
  );
}

/** The reactions under a bubble; a click on one adds it, or takes the user's own back. */
export function ReactionRow(props: {
  reactions: readonly ThreadReaction[];
  onToggle: (emoji: string) => void;
}): JSX.Element {
  return (
    <div class="-mt-1 flex flex-wrap gap-1 px-1">
      <For each={props.reactions}>
        {(reaction) => (
          <button
            type="button"
            aria-pressed={reaction.mine}
            title={t("React with {emoji}", { emoji: reaction.emoji })}
            onClick={() => props.onToggle(reaction.emoji)}
            class="flex h-5.5 items-center gap-1 rounded-full border px-1.5 text-meta"
            classList={{
              "border-accent bg-accent-soft text-text": reaction.mine,
              "border-border bg-elev-2 text-muted hover:bg-hover hover:text-text": !reaction.mine,
            }}
          >
            <span>{reaction.emoji}</span>
            <Show when={reaction.count > 1}>
              <span class="font-mono text-mono">{reaction.count}</span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}

const quoteText = (quote: ThreadQuote) =>
  quote.text.trim() || (quote.media ? mediaLabel(quote.media) : "");

/**
 * The answered message, "Lea: text" on one line; a click shows it when it is loaded. Accent
 * inside the bubble, or a neutral strip above it.
 */
export function QuoteCard(props: {
  quote: ThreadQuote;
  author: string | null;
  neutral?: boolean;
  onShow?: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      disabled={!props.onShow}
      onClick={() => props.onShow?.()}
      class="min-w-0 truncate rounded-key px-2 py-1 text-left text-meta"
      classList={{
        "border-l-2 border-accent bg-accent-soft text-accent": !props.neutral,
        "bg-hover text-muted": props.neutral,
      }}
    >
      <Show when={props.author}>{(author) => `${author()}: `}</Show>
      {quoteText(props.quote)}
    </button>
  );
}

/** Above the composer's field while replying: who is answered, and a way to cancel. */
export function ReplyLabel(props: {
  quote: ThreadQuote;
  author: string | null;
  onCancel: () => void;
}): JSX.Element {
  return (
    <>
      <span title={quoteText(props.quote)} class="truncate text-meta text-accent">
        {t("Replying to {name}", { name: props.author ?? t("a message") })}
      </span>
      <button
        type="button"
        aria-label={t("Cancel the reply")}
        title={t("Cancel the reply")}
        onClick={() => props.onCancel()}
        class={`${iconButton} size-6 shrink-0`}
      >
        <X size={13} />
      </button>
    </>
  );
}
