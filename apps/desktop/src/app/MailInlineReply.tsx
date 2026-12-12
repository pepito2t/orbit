import Maximize2 from "lucide-solid/icons/maximize-2";
import Send from "lucide-solid/icons/send";
import { createEffect, createResource, createSignal, type JSX, on, Show } from "solid-js";
import { commands, type MailView } from "../bindings";
import { t } from "../i18n";
import { Spinner } from "../ui/Feedback";
import { ghostButton, primaryButton } from "../ui/inputs";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { deliverMail } from "./MailCompose";
import { SendLater } from "./MailSendLater";
import { replyTarget, replyTo, setComposing } from "./mail";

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
      );
      if (outcome === "done") setText("");
    } catch (failure) {
      console.error("inline reply failed", failure);
      setError(errorMessage(failure, t("Couldn't send.")));
    } finally {
      setSending(false);
    }
  };

  const expand = () => {
    const reply = init();
    if (reply) setComposing({ ...reply, text: text() });
    setText("");
  };

  return (
    <Show when={init()}>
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
          rows={3}
          value={text()}
          onInput={(event) => setText(event.currentTarget.value)}
          class="min-h-16 resize-y bg-transparent text-text outline-none placeholder:text-muted"
        />
        <Show when={error()}>
          <p role="alert" class="text-xs text-danger">
            {error()}
          </p>
        </Show>
        <div class="flex items-center justify-end gap-3 text-xs text-muted">
          <button
            type="button"
            title={t("Open in the composer")}
            onClick={expand}
            class={`${ghostButton} mr-auto`}
          >
            <Maximize2 size={13} /> {t("Expand")}
          </button>
          <SendLater
            disabled={sending() || !text().trim()}
            onSchedule={(at) => void submit(at)}
            onPast={() => setError(t("Pick a time in the future."))}
          />
          <button type="submit" disabled={sending() || !text().trim()} class={primaryButton}>
            {sending() ? (
              <>
                <Spinner /> {t("Sending…")}
              </>
            ) : (
              <span class="flex items-center gap-1.5">
                <Send size={13} /> {t("Send")}
              </span>
            )}
          </button>
        </div>
      </form>
    </Show>
  );
}
