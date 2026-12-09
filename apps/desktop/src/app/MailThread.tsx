import Archive from "lucide-solid/icons/archive";
import Paperclip from "lucide-solid/icons/paperclip";
import Reply from "lucide-solid/icons/reply";
import ReplyAll from "lucide-solid/icons/reply-all";
import SquareCheck from "lucide-solid/icons/square-check";
import Star from "lucide-solid/icons/star";
import Trash from "lucide-solid/icons/trash";
import { createEffect, createResource, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { commands, type MailView } from "../bindings";
import { intlLocale, t } from "../i18n";
import { formatBinding, isEditable } from "../keymap/keymap";
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { iconButton } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { back } from "./layout";
import { personName, replyTo, setComposing } from "./mail";
import { openBlock, pushUndo, showToast, updateLayout } from "./state";
import { relativeTime } from "./time-groups";

/** Keys of an open conversation; listed in the help screen. */
export const THREAD_KEYS = [
  {
    keys: ["r"],
    get title() {
      return t("Reply");
    },
  },
  {
    keys: ["shift+r"],
    get title() {
      return t("Reply all");
    },
  },
  {
    keys: ["e"],
    get title() {
      return t("Archive thread");
    },
  },
  {
    keys: ["s"],
    get title() {
      return t("Star");
    },
  },
  {
    keys: ["#"],
    get title() {
      return t("Trash (or ⌫)");
    },
  },
  {
    keys: ["t"],
    get title() {
      return t("Turn into a task");
    },
  },
];

/** Replies to the thread's last received message, or its last one. */
export async function replyToThread(id: string, all: boolean): Promise<void> {
  try {
    const [messages, accounts] = await Promise.all([
      commands.mailThread(id),
      commands.mailAccounts(),
    ]);
    const message = [...messages].reverse().find((m) => !m.outgoing) ?? messages.at(-1);
    const myAddresses = accounts.map((account) => account.email);
    if (message) setComposing(replyTo(message, all, myAddresses));
  } catch (failure) {
    console.error("replying to a mail thread failed", failure);
    showToast(t("Couldn't read this thread."), "error");
  }
}

export async function threadToTask(id: string): Promise<void> {
  try {
    const task = await commands.mailToTask(id);
    notifyDataChanged();
    openBlock(task.id, true);
  } catch (failure) {
    console.error("mail_to_task failed", failure);
    showToast(t("Couldn't create the task."), "error");
  }
}

function ToolbarButton(props: {
  label: string;
  keys: string;
  onClick: () => void;
  children: JSX.Element;
}): JSX.Element {
  return (
    <button
      type="button"
      class={`${iconButton} size-7`}
      aria-label={props.label}
      title={`${props.label} · ${formatBinding(props.keys)[0]?.join("")}`}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/**
 * A mail conversation, in its block page or Mail's reading pane. Opening it marks it read.
 * `onGone` runs once it leaves the box (archived, trashed); without it, trashing goes back.
 * `trashed`: already in the trash, so it can't be trashed again.
 * `onArchive` / `onTrash` replace the default actions (Mail's list knows the folder it shows).
 */
export function MailThread(props: {
  id: string;
  archived: boolean;
  trashed?: boolean;
  onGone?: () => void;
  onArchive?: () => void;
  onTrash?: () => void;
}): JSX.Element {
  const [messages] = createResource(
    () => ({ id: props.id, version: dataVersion() }),
    ({ id }) => commands.mailThread(id),
  );

  let opened: string | null = null;
  createEffect(() => {
    if (messages.state === "ready" && opened !== props.id) {
      opened = props.id;
      commands
        .openMailThread(props.id)
        .then(notifyDataChanged)
        .catch((error: unknown) => console.warn("open_mail_thread failed", error));
    }
  });

  const reply = (all: boolean) => void replyToThread(props.id, all);

  const archive = async () => {
    if (props.onArchive) {
      props.onArchive();
      return;
    }
    const archived = !props.archived;
    try {
      await commands.archiveMailThread(props.id, archived);
      notifyDataChanged();
      pushUndo({
        label: archived ? t("Thread archived") : t("Thread moved back to the inbox"),
        undo: () => commands.archiveMailThread(props.id, !archived).then(notifyDataChanged),
      });
      props.onGone?.();
    } catch (failure) {
      console.error("archive_mail_thread failed", failure);
      showToast(t("Couldn't archive."), "error");
    }
  };

  const starred = () => (ready(messages) ?? []).some((message) => message.starred);
  const labels = () => [...new Set((ready(messages) ?? []).flatMap((message) => message.labels))];

  const toggleStar = async () => {
    try {
      await commands.starMailThread(props.id, !starred());
      notifyDataChanged();
    } catch (failure) {
      console.error("star_mail_thread failed", failure);
      showToast(t("Couldn't change the star."), "error");
    }
  };

  const trash = async () => {
    if (props.onTrash) {
      props.onTrash();
      return;
    }
    try {
      await commands.trashMailThread(props.id);
      notifyDataChanged();
      pushUndo({
        label: t("Thread moved to trash"),
        undo: () => commands.untrashMailThread(props.id).then(notifyDataChanged),
      });
      if (props.onGone) props.onGone();
      else updateLayout(back);
    } catch (failure) {
      console.error("trash_mail_thread failed", failure);
      showToast(t("Couldn't delete."), "error");
    }
  };

  const toTask = () => threadToTask(props.id);

  const onKeyDown = (event: KeyboardEvent) => {
    if (isEditable(event.target)) return;
    // "#" is typed with ⌥ on Swiss and French Mac keyboards: let it through.
    if (event.metaKey || event.ctrlKey || (event.altKey && event.key !== "#")) return;
    const run: Record<string, () => void> = {
      r: () => reply(false),
      R: () => reply(true),
      s: () => void toggleStar(),
      t: () => void toTask(),
      e: () => void archive(),
      ...(props.trashed ? {} : { "#": () => void trash(), Backspace: () => void trash() }),
    };
    const handler = run[event.key];
    if (handler) {
      event.preventDefault();
      handler();
    }
  };

  // Focus starts on the page title, outside this section: listen on the whole page.
  let section: HTMLElement | undefined;
  onMount(() => {
    const page = section?.closest("article") ?? section;
    page?.addEventListener("keydown", onKeyDown);
    onCleanup(() => page?.removeEventListener("keydown", onKeyDown));
  });

  return (
    <section ref={section} aria-label={t("Thread")} class="flex flex-col gap-4">
      <div role="toolbar" aria-label={t("Actions")} class="flex items-center gap-1 self-end">
        <ToolbarButton label={t("Reply")} keys="r" onClick={() => reply(false)}>
          <Reply size={15} />
        </ToolbarButton>
        <ToolbarButton label={t("Reply all")} keys="shift+r" onClick={() => reply(true)}>
          <ReplyAll size={15} />
        </ToolbarButton>
        <span aria-hidden="true" class="mx-1 h-4 w-px bg-border" />
        <ToolbarButton
          label={props.archived ? t("Move back to inbox") : t("Archive")}
          keys="e"
          onClick={() => void archive()}
        >
          <Archive size={15} />
        </ToolbarButton>
        <Show when={!props.trashed}>
          <ToolbarButton label={t("Trash")} keys="#" onClick={() => void trash()}>
            <Trash size={15} />
          </ToolbarButton>
        </Show>
        <span aria-hidden="true" class="mx-1 h-4 w-px bg-border" />
        <ToolbarButton label={t("Task")} keys="t" onClick={() => void toTask()}>
          <SquareCheck size={15} />
        </ToolbarButton>
        <ToolbarButton
          label={starred() ? t("Remove star") : t("Star")}
          keys="s"
          onClick={() => void toggleStar()}
        >
          <Star size={15} classList={{ "fill-current text-[#e5a50a]": starred() }} />
        </ToolbarButton>
      </div>
      <Show when={labels().length > 0}>
        <ul aria-label={t("Labels")} class="flex flex-wrap gap-1.5">
          <For each={labels()}>
            {(label) => (
              <li class="rounded-full bg-elev-2 px-2 py-0.5 text-xs text-muted">{label}</li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={messages.error}>
        <ErrorState
          message={errorMessage(messages.error, t("Couldn't read this thread."))}
          onRetry={notifyDataChanged}
        />
      </Show>
      <Show when={messages.state === "pending"}>
        <SkeletonText label={t("Thread")} lines={6} />
      </Show>
      <For each={ready(messages)}>{(message) => <MailMessage message={message} />}</For>
    </section>
  );
}

function MailMessage(props: { message: MailView }): JSX.Element {
  const recipients = () =>
    [...props.message.to, ...props.message.cc].map(personName).join(", ") || "—";
  return (
    <article
      class="flex flex-col gap-3 rounded-lg border border-border p-4"
      classList={{ "bg-elev-1": props.message.outgoing }}
    >
      <header class="flex items-baseline gap-2">
        <span class="font-medium" title={props.message.from.address}>
          {props.message.outgoing ? t("Me") : personName(props.message.from)}
        </span>
        <Show when={props.message.draft}>
          <span class="shrink-0 rounded border border-border px-1 text-[0.625rem] text-muted">
            {t("Draft")}
          </span>
        </Show>
        <span class="truncate text-xs text-muted">
          {t("to {recipients}", { recipients: recipients() })}
        </span>
        <time
          class="ml-auto shrink-0 text-xs text-muted"
          datetime={props.message.sent_at}
          title={new Date(props.message.sent_at).toLocaleString(intlLocale())}
        >
          {relativeTime(new Date(props.message.sent_at))}
        </time>
      </header>
      <Show
        when={!props.message.truncated}
        fallback={
          <p class="text-muted">
            {t("Message too large to download here: open it in your mail client.")}
          </p>
        }
      >
        <div class="whitespace-pre-wrap break-words leading-relaxed">{props.message.body}</div>
      </Show>
      <Show when={props.message.attachments.length > 0}>
        <ul class="flex flex-wrap gap-2 text-xs text-muted">
          <For each={props.message.attachments}>
            {(name) => (
              <li class="flex items-center gap-1 rounded border border-border px-1.5 py-0.5">
                <Paperclip size={11} /> {name}
              </li>
            )}
          </For>
        </ul>
      </Show>
    </article>
  );
}
