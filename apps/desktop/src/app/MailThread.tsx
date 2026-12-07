import Archive from "lucide-solid/icons/archive";
import Paperclip from "lucide-solid/icons/paperclip";
import Reply from "lucide-solid/icons/reply";
import ReplyAll from "lucide-solid/icons/reply-all";
import SquareCheck from "lucide-solid/icons/square-check";
import Star from "lucide-solid/icons/star";
import Trash from "lucide-solid/icons/trash";
import { createEffect, createResource, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { commands, type MailView } from "../bindings";
import { isEditable } from "../keymap/keymap";
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { Shortcut } from "../ui/Shortcut";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { back } from "./layout";
import { personName, replyTo, setComposing } from "./mail";
import { openBlock, pushUndo, showToast, updateLayout } from "./state";
import { relativeTime } from "./time-groups";

/** Keys of an open conversation; listed in the help screen. */
export const THREAD_KEYS = [
  { keys: ["r"], title: "Répondre" },
  { keys: ["shift+r"], title: "Répondre à tous" },
  { keys: ["e"], title: "Archiver la conversation" },
  { keys: ["s"], title: "Étoile" },
  { keys: ["#"], title: "Corbeille" },
  { keys: ["t"], title: "Transformer en tâche" },
];

const action =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text";

/**
 * A mail conversation, in its block page or Mail's reading pane. Opening it marks it read.
 * `onGone` runs once it leaves the box (archived, trashed); without it, trashing goes back.
 */
export function MailThread(props: {
  id: string;
  archived: boolean;
  onGone?: () => void;
}): JSX.Element {
  const [messages] = createResource(
    () => ({ id: props.id, version: dataVersion() }),
    ({ id }) => commands.mailThread(id),
  );
  const [accounts] = createResource(() => commands.mailAccounts());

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

  const myAddresses = () => (ready(accounts) ?? []).map((account) => account.email);
  const last = (): MailView | undefined => ready(messages)?.at(-1);

  const reply = (all: boolean) => {
    const message = [...(ready(messages) ?? [])].reverse().find((m) => !m.outgoing) ?? last();
    if (message) setComposing(replyTo(message, all, myAddresses()));
  };

  const archive = async () => {
    const archived = !props.archived;
    try {
      await commands.archiveMailThread(props.id, archived);
      notifyDataChanged();
      pushUndo({
        label: archived ? "Conversation archivée" : "Conversation remise dans la boîte",
        undo: () => commands.archiveMailThread(props.id, !archived).then(notifyDataChanged),
      });
      props.onGone?.();
    } catch (failure) {
      console.error("archive_mail_thread failed", failure);
      showToast("L'archivage a échoué.", "error");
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
      showToast("Impossible de changer l'étoile.", "error");
    }
  };

  const trash = async () => {
    try {
      await commands.trashMailThread(props.id);
      notifyDataChanged();
      pushUndo({
        label: "Conversation mise à la corbeille",
        undo: () => commands.untrashMailThread(props.id).then(notifyDataChanged),
      });
      if (props.onGone) props.onGone();
      else updateLayout(back);
    } catch (failure) {
      console.error("trash_mail_thread failed", failure);
      showToast("Impossible de supprimer.", "error");
    }
  };

  const toTask = async () => {
    try {
      const task = await commands.mailToTask(props.id);
      notifyDataChanged();
      openBlock(task.id, true);
    } catch (failure) {
      console.error("mail_to_task failed", failure);
      showToast("Impossible de créer la tâche.", "error");
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (isEditable(event.target)) return;
    // "#" is typed with ⌥ on Swiss and French Mac keyboards: let it through.
    if (event.metaKey || event.ctrlKey || (event.altKey && event.key !== "#")) return;
    const run: Record<string, () => void> = {
      r: () => reply(false),
      R: () => reply(true),
      e: () => void archive(),
      s: () => void toggleStar(),
      "#": () => void trash(),
      t: () => void toTask(),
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
    <section ref={section} aria-label="Conversation" class="flex flex-col gap-4">
      <div class="flex flex-wrap gap-2">
        <button type="button" class={action} onClick={() => reply(false)}>
          <Reply size={13} /> Répondre <Shortcut keys="r" />
        </button>
        <button type="button" class={action} onClick={() => reply(true)}>
          <ReplyAll size={13} /> À tous <Shortcut keys="shift+r" />
        </button>
        <button type="button" class={action} onClick={() => void archive()}>
          <Archive size={13} /> {props.archived ? "Remettre dans la boîte" : "Archiver"}{" "}
          <Shortcut keys="e" />
        </button>
        <button type="button" class={action} onClick={() => void toTask()}>
          <SquareCheck size={13} /> Tâche <Shortcut keys="t" />
        </button>
        <button type="button" class={action} onClick={() => void toggleStar()}>
          <Star size={13} classList={{ "fill-current text-[#e5a50a]": starred() }} />
          {starred() ? "Retirer l'étoile" : "Étoile"} <Shortcut keys="s" />
        </button>
        <button type="button" class={action} onClick={() => void trash()}>
          <Trash size={13} /> Corbeille <Shortcut keys="#" />
        </button>
      </div>
      <Show when={labels().length > 0}>
        <ul aria-label="Libellés" class="flex flex-wrap gap-1.5">
          <For each={labels()}>
            {(label) => (
              <li class="rounded border border-border px-1.5 py-0.5 text-xs text-muted">{label}</li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={messages.error}>
        <ErrorState
          message={errorMessage(messages.error, "Impossible de lire cette conversation.")}
          onRetry={notifyDataChanged}
        />
      </Show>
      <Show when={messages.state === "pending"}>
        <SkeletonText label="Conversation" lines={6} />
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
          {props.message.outgoing ? "Moi" : personName(props.message.from)}
        </span>
        <span class="truncate text-xs text-muted">à {recipients()}</span>
        <time
          class="ml-auto shrink-0 text-xs text-muted"
          datetime={props.message.sent_at}
          title={new Date(props.message.sent_at).toLocaleString()}
        >
          {relativeTime(new Date(props.message.sent_at))}
        </time>
      </header>
      <Show
        when={!props.message.truncated}
        fallback={
          <p class="text-muted">
            Message trop volumineux pour être téléchargé ici : ouvre-le dans ton client mail.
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
