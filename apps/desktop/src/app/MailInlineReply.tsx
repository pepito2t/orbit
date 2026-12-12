import Maximize2 from "lucide-solid/icons/maximize-2";
import Paperclip from "lucide-solid/icons/paperclip";
import Timer from "lucide-solid/icons/timer";
import {
  createEffect,
  createResource,
  createSignal,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { commands, type HandedFile, type MailView } from "../bindings";
import { t } from "../i18n";
import { formatBinding, IS_MAC } from "../keymap/keymap";
import { Spinner } from "../ui/Feedback";
import { iconButton, primaryButton } from "../ui/inputs";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { deliverMail, type HeldMail } from "./MailCompose";
import { SendLater } from "./MailSendLater";
import { replyTarget, replyTo, setComposing } from "./mail";
import { showToast } from "./state";

const SEND_KEYS = formatBinding("mod+enter", IS_MAC)
  .map((chord) => chord.join(IS_MAC ? "" : "+"))
  .join(" ");

/** Answers the thread from the reading pane; sending goes through the composer's own path. */
export function MailInlineReply(props: { threadId: string; messages: MailView[] }): JSX.Element {
  const [accounts] = createResource(() => commands.mailAccounts());
  const [text, setText] = createSignal("");
  // The box outlives a thread switch: what was typed must not go to the next conversation.
  createEffect(
    on(
      () => props.threadId,
      () => setText(""),
      { defer: true },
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

  const init = () => {
    const target = replyTarget(props.messages);
    const mine = ready(accounts);
    return target && mine
      ? replyTo(
          target,
          false,
          mine.map((a) => a.email),
        )
      : null;
  };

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
          subject: reply.subject,
          text: text(),
          attachments: [],
        },
        at,
        setHeld,
      );
      if (outcome === "done") setText("");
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
    setText("");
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

  const undo = () => {
    held()?.undo();
    setHeld(null);
  };

  return (
    <Show when={init()}>
      <div class="flex flex-col gap-2">
        <form
          aria-label={t("Reply")}
          class="flex flex-col gap-2 rounded-card border border-border bg-elev-2 p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
        >
          <textarea
            aria-label={t("Reply")}
            placeholder={t("Write a reply…")}
            rows={1}
            value={text()}
            onInput={(event) => setText(event.currentTarget.value)}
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
              aria-label={t("Open in the composer")}
              title={t("Open in the composer")}
              onClick={() => expand()}
              class={`${iconButton} size-7`}
            >
              <Maximize2 size={14} />
            </button>
            <span class="ml-auto flex items-center gap-1">
              <SendLater
                disabled={sending() || !text().trim()}
                onSchedule={(at) => void submit(at)}
                onPast={() => setError(t("Pick a time in the future."))}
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
