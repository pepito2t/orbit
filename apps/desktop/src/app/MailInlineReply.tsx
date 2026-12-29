import { Popover } from "@kobalte/core/popover";
import Smile from "lucide-solid/icons/face-slightly-smiling";
import Link from "lucide-solid/icons/link";
import Paperclip from "lucide-solid/icons/paperclip";
import ReplyAll from "lucide-solid/icons/reply-all";
import Timer from "lucide-solid/icons/timer";
import {
  createEffect,
  createResource,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { commands, type HandedFile, type MailView } from "../bindings";
import { t } from "../i18n";
import { formatBinding, IS_MAC, isOverlayOpen } from "../keymap/keymap";
import { Spinner } from "../ui/Feedback";
import { iconButton, primaryButton } from "../ui/inputs";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { deliverMail, draftOf, type HeldMail } from "./MailCompose";
import { SendLater } from "./MailSendLater";
import {
  type ComposeInit,
  createAutosave,
  myAddresses,
  openingHtml,
  replyTarget,
  replyTo,
  setComposing,
} from "./mail";
import { mailBody } from "./mail-body";
import { QUICK_REACTIONS } from "./messaging";
import { showToast } from "./state";

const SEND_KEYS = formatBinding("mod+enter", IS_MAC)
  .map((chord) => chord.join(IS_MAC ? "" : "+"))
  .join(" ");

/** The box grows with the text up to this height, then scrolls. */
const MAX_BOX_HEIGHT = 240;

/** The reply boxes on screen, by thread. */
const openBoxes = new Map<string, (all: boolean) => boolean>();

/** Puts the cursor in the thread's reply box; false when none is on screen. */
export const focusInlineReply = (threadId: string, all: boolean): boolean =>
  openBoxes.get(threadId)?.(all) ?? false;

/** Answers the thread from the reading pane; sending goes through the composer's own path. */
export function MailInlineReply(props: { threadId: string; messages: MailView[] }): JSX.Element {
  const [accounts] = createResource(() => commands.mailAccounts());
  const [text, setText] = createSignal("");
  const [all, setAll] = createSignal(false);

  /** What was typed, for which conversation, waiting to be saved as that thread's draft. */
  let typed: { thread: string; text: string; reply: ComposeInit | null } | null = null;
  let writes: Promise<void> = Promise.resolve();
  const saveTyped = (): Promise<void> => {
    const pending = typed;
    typed = null;
    if (!pending) return writes;
    writes = writes
      .then(async () => {
        const { thread, text: value, reply } = pending;
        if (!value.trim()) await commands.discardMailDraft(thread);
        else if (reply?.accountId) {
          const mail = { init: reply, accountId: reply.accountId, to: reply.to, cc: reply.cc };
          const draft = draftOf({
            ...mail,
            bcc: "",
            subject: reply.subject,
            text: value,
            html: null,
            attachments: [],
          });
          await commands.saveMailDraft(thread, draft, JSON.stringify({ text: value }), true, false);
        }
      })
      .catch((failure) => console.error("inline reply draft not saved", failure));
    return writes;
  };
  const autosave = createAutosave(saveTyped, false);
  /** Called on the user's own edits only: a thread switch or a send clears the box without them. */
  const edit = (value: string) => {
    setText(value);
    typed = { thread: props.threadId, text: value, reply: init() };
    autosave.touch();
  };
  const forget = () => {
    setText("");
    typed = { thread: props.threadId, text: "", reply: null };
    void autosave.flush();
  };
  onCleanup(() => void autosave.flush());

  // The box outlives a thread switch: what was typed is kept as that thread's draft, and the
  // next conversation gets its own back.
  createEffect(
    on(
      () => props.threadId,
      (thread) => {
        void autosave.flush();
        setText("");
        setAll(false);
        commands
          .mailDraft(thread)
          .then((state) => {
            const kept = state ? (JSON.parse(state) as { text?: unknown }) : null;
            if (typeof kept?.text === "string" && props.threadId === thread && text() === "") {
              setText(kept.text);
            }
          })
          .catch((failure) => console.error("inline reply draft not read", failure));
      },
    ),
  );
  const [error, setError] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal(false);
  const [held, setHeld] = createSignal<HeldMail | null>(null);
  const [secondsLeft, setSecondsLeft] = createSignal(0);

  createEffect(() => {
    const current = held();
    if (!current) return;
    setSecondsLeft(current.seconds);
    const timer = setInterval(() => {
      const left = secondsLeft() - 1;
      setSecondsLeft(left);
      if (left <= 0) setHeld(null);
    }, 1000);
    onCleanup(() => clearInterval(timer));
  });

  // The reader closes (archived, another thread) while the message waits: the undo moves to a toast.
  onCleanup(() => {
    const current = held();
    if (!current || secondsLeft() <= 0) return;
    showToast(t("Sending…"), "info", {
      actions: [{ label: t("Undo"), run: current.undo }],
      closeAfterMs: secondsLeft() * 1000,
    });
  });

  const answer = (everyone: boolean) => {
    const target = replyTarget(props.messages);
    const mine = ready(accounts);
    return target && mine ? replyTo(target, everyone, myAddresses(mine, props.messages)) : null;
  };
  const init = () => answer(all());
  /** Reply all adds someone: only then is the choice offered. */
  const canReplyAll = () => !!answer(true)?.cc;

  const submit = async (at?: Date) => {
    const reply = init();
    if (!reply || sending() || !text().trim()) return;
    setSending(true);
    setError(null);
    try {
      const outcome = await deliverMail(
        {
          init: reply,
          accountId: reply.accountId ?? "",
          to: reply.to,
          cc: reply.cc,
          bcc: "",
          subject: reply.subject,
          ...mailBody(openingHtml({ ...reply, text: text() }, reply.accountId ?? "")),
          attachments: [],
        },
        at,
        setHeld,
      );
      if (outcome === "done") forget();
    } catch (failure) {
      console.error("inline reply failed", failure);
      setError(errorMessage(failure, t("Couldn't send.")));
    } finally {
      setSending(false);
    }
  };

  const expand = (attachments?: HandedFile[]) => {
    const reply = init();
    if (reply) setComposing({ ...reply, text: text(), attachments });
    forget();
  };

  /** Files go with the reply in the full composer, which holds attachments. */
  const attach = async () => {
    try {
      const files = await commands.pickFiles();
      if (files.length > 0) expand(files);
    } catch (failure) {
      setError(errorMessage(failure, t("Couldn't attach the file.")));
    }
  };

  let box: HTMLTextAreaElement | undefined;
  createEffect(() => {
    text();
    if (!init() || !box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, MAX_BOX_HEIGHT)}px`;
  });
  const takeFocus = (everyone: boolean): boolean => {
    if (!init() || !box) return false;
    setAll(everyone && canReplyAll());
    // An open menu keeps the focus to itself until it has closed.
    const focusBox = () => {
      if (isOverlayOpen()) requestAnimationFrame(focusBox);
      else box?.focus();
    };
    focusBox();
    return true;
  };
  createEffect(() => {
    const thread = props.threadId;
    openBoxes.set(thread, takeFocus);
    onCleanup(() => {
      if (openBoxes.get(thread) === takeFocus) openBoxes.delete(thread);
    });
  });
  const [picking, setPicking] = createSignal(false);
  const insert = (emoji: string) => {
    setPicking(false);
    const start = box?.selectionStart ?? text().length;
    const end = box?.selectionEnd ?? start;
    edit(text().slice(0, start) + emoji + text().slice(end));
    queueMicrotask(() => {
      box?.focus();
      box?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  // The box holds plain text: a bare address, which mail clients make clickable.
  const insertLink = () => {
    const at = box?.selectionEnd ?? text().length;
    const before = text().slice(0, at);
    const url = `${before === "" || /\s$/.test(before) ? "" : " "}https://`;
    edit(before + url + text().slice(at));
    queueMicrotask(() => {
      box?.focus();
      box?.setSelectionRange(at + url.length, at + url.length);
    });
  };

  const undo = () => {
    held()?.undo();
    setHeld(null);
  };

  return (
    <Show when={init()}>
      <div class="flex flex-col gap-2">
        <form
          aria-label={t("Reply")}
          class="flex flex-col gap-2 rounded-card border border-border bg-elev-2 p-3 focus-within:border-accent"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            } else if (event.key === "Escape" && event.target === box && !event.isComposing) {
              event.preventDefault();
              box?.closest("article")?.focus();
            }
          }}
        >
          <textarea
            ref={box}
            aria-label={t("Reply")}
            placeholder={t("Write a reply…")}
            rows={1}
            value={text()}
            onInput={(event) => edit(event.currentTarget.value)}
            class="min-h-6 resize-none bg-transparent text-text outline-none placeholder:text-muted"
          />
          <Show when={error()}>
            <p role="alert" class="text-xs text-danger">
              {error()}
            </p>
          </Show>
          <div class="flex items-center gap-1">
            <button
              type="button"
              aria-label={t("Attach")}
              title={t("Attach")}
              onClick={() => void attach()}
              class={`${iconButton} size-7`}
            >
              <Paperclip size={14} />
            </button>
            <button
              type="button"
              aria-label={t("Insert a link")}
              title={t("Insert a link")}
              onClick={insertLink}
              class={`${iconButton} size-7`}
            >
              <Link size={14} />
            </button>
            <Show when={canReplyAll()}>
              <button
                type="button"
                aria-label={t("Reply all")}
                title={
                  all() ? t("Reply all: {people}", { people: init()?.cc ?? "" }) : t("Reply all")
                }
                aria-pressed={all()}
                onClick={() => setAll(!all())}
                class={`${iconButton} size-7`}
                classList={{ "bg-accent-soft text-accent": all() }}
              >
                <ReplyAll size={14} />
              </button>
            </Show>
            <Popover open={picking()} onOpenChange={setPicking} placement="top" gutter={4}>
              <Popover.Trigger
                aria-label={t("Insert an emoji")}
                title={t("Insert an emoji")}
                class={`${iconButton} size-7`}
              >
                <Smile size={14} />
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content class="z-50 flex gap-0.5 rounded-full border border-border bg-elev-2 p-1 shadow-menu data-[expanded]:animate-pop-in">
                  <For each={QUICK_REACTIONS}>
                    {(emoji) => (
                      <button
                        type="button"
                        aria-label={emoji}
                        onClick={() => insert(emoji)}
                        class="flex size-8 items-center justify-center rounded-full text-lg hover:bg-hover"
                      >
                        {emoji}
                      </button>
                    )}
                  </For>
                </Popover.Content>
              </Popover.Portal>
            </Popover>
            <span class="ml-auto flex items-center gap-1">
              <SendLater
                disabled={sending() || !text().trim()}
                onSchedule={(at) => void submit(at)}
                onPast={() => setError(t("Pick a time in the future."))}
                onOpenComposer={() => expand()}
              />
              <button type="submit" disabled={sending() || !text().trim()} class={primaryButton}>
                <Show
                  when={!sending()}
                  fallback={
                    <>
                      <Spinner /> {t("Sending…")}
                    </>
                  }
                >
                  {t("Send")}
                  <span aria-hidden="true" class="font-mono text-mono opacity-80">
                    {SEND_KEYS}
                  </span>
                </Show>
              </button>
            </span>
          </div>
        </form>
        <Show when={held()}>
          <div
            role="status"
            class="flex h-8 items-center gap-2 rounded-tile bg-accent-soft px-3 text-meta text-text"
          >
            <Timer size={13} class="shrink-0 text-muted" />
            <span>{t("Sending in {seconds} s", { seconds: secondsLeft() })}</span>
            <button
              type="button"
              onClick={undo}
              class="ml-auto font-medium text-accent hover:underline"
            >
              {t("Undo")}
            </button>
          </div>
        </Show>
      </div>
    </Show>
  );
}
