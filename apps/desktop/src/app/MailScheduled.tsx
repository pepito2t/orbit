import { listen } from "@tauri-apps/api/event";
import CalendarClock from "lucide-solid/icons/calendar-clock";
import { createResource, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { commands, type ScheduledMail_Serialize as ScheduledMail } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { iconButton, smallButton } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { OUTBOX_EVENT, setComposing } from "./mail";
import { formatWhen } from "./reminders";
import { showError, showToast } from "./state";

/**
 * The Mail header's "Scheduled" button, shown while messages wait to be sent, and its list.
 * `children` replaces the button, for instance with a menu entry.
 */
export function MailScheduled(props: {
  children?: (count: () => number, open: () => void) => JSX.Element;
}): JSX.Element {
  const [outboxVersion, setOutboxVersion] = createSignal(0);
  const [scheduled, { refetch }] = createResource(
    () => [dataVersion(), outboxVersion()],
    () => commands.scheduledMail(),
  );
  const [open, setOpen] = createSignal(false);
  const [deleting, setDeleting] = createSignal<string | null>(null);
  const items = () => ready(scheduled) ?? [];

  onMount(() => {
    const stop = listen(OUTBOX_EVENT, () => setOutboxVersion((value) => value + 1));
    onCleanup(() => {
      stop
        .then((unlisten) => unlisten())
        .catch((error: unknown) => console.warn("outbox listener not removed", error));
    });
  });

  const edit = async (mail: ScheduledMail) => {
    try {
      const files = await commands.scheduledMailFiles(mail.id);
      setOpen(false);
      setComposing({
        accountId: mail.draft.account_id,
        to: mail.draft.to,
        cc: mail.draft.cc,
        bcc: mail.draft.bcc,
        subject: mail.draft.subject,
        text: mail.draft.text,
        html: mail.draft.html ?? undefined,
        replyTo: mail.draft.reply_to ?? null,
        fromDraft: mail.draft.from_draft ?? undefined,
        attachments: files,
        replacing: mail.id,
      });
    } catch (failure) {
      showError(failure, t("Couldn't open this message."));
    }
  };

  const sendNow = async (mail: ScheduledMail) => {
    try {
      const moved = await commands.sendScheduledNow(mail.id);
      showToast(moved ? t("Sending…") : t("Too late: the message is already sent."));
      void refetch();
    } catch (failure) {
      showError(failure, t("Couldn't send."));
    }
  };

  const remove = async (mail: ScheduledMail) => {
    setDeleting(null);
    try {
      if (!(await commands.unsendMail(mail.id))) {
        showToast(t("Too late: the message is already sent."));
      }
      notifyDataChanged();
    } catch (failure) {
      showError(failure, t("Couldn't delete."));
    }
  };

  return (
    <>
      <Show
        when={props.children}
        fallback={
          <Show when={items().length > 0}>
            <button
              type="button"
              aria-label={t("Scheduled ({count})", { count: items().length })}
              title={t("Scheduled ({count})", { count: items().length })}
              onClick={() => setOpen(true)}
              class={`shrink-0 ${iconButton} h-6 gap-1 px-1.5 text-xs`}
            >
              <CalendarClock size={13} /> {items().length}
            </button>
          </Show>
        }
      >
        {(render) =>
          render()(
            () => items().length,
            () => setOpen(true),
          )
        }
      </Show>
      <Dialog
        open={open()}
        onOpenChange={(next) => {
          setOpen(next);
          setDeleting(null);
        }}
        title={t("Scheduled messages")}
        class="flex max-w-lg flex-col gap-2 p-3"
      >
        <ul class="flex flex-col gap-1">
          <For each={items()}>
            {(mail) => (
              <li class="flex items-center gap-3 rounded-tile border border-border bg-elev-2 px-3 py-2">
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate">{mail.draft.subject || t("(no subject)")}</span>
                  <span class="truncate text-xs text-muted">
                    {formatWhen(mail.send_at)} · {mail.draft.to || mail.draft.cc}
                  </span>
                  <Show when={mail.error}>
                    {(error) => <span class="text-xs text-danger">{t(error())}</span>}
                  </Show>
                </div>
                <Show
                  when={deleting() === mail.id}
                  fallback={
                    <>
                      <button type="button" class={smallButton} onClick={() => void edit(mail)}>
                        {t("Edit")}
                      </button>
                      <button type="button" class={smallButton} onClick={() => void sendNow(mail)}>
                        {t("Send now")}
                      </button>
                      <button
                        type="button"
                        class={smallButton}
                        onClick={() => setDeleting(mail.id)}
                      >
                        {t("Cancel")}
                      </button>
                    </>
                  }
                >
                  <span class="text-xs text-muted">{t("Delete this message?")}</span>
                  <button type="button" class={smallButton} onClick={() => setDeleting(null)}>
                    {t("Keep")}
                  </button>
                  <button
                    type="button"
                    autofocus
                    onClick={() => void remove(mail)}
                    class="h-7 rounded-key bg-danger px-2 text-xs text-accent-contrast hover:opacity-90"
                  >
                    {t("Delete")}
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Dialog>
    </>
  );
}
