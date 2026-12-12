import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { listen } from "@tauri-apps/api/event";
import Clock from "lucide-solid/icons/clock";
import Maximize2 from "lucide-solid/icons/maximize-2";
import Minimize2 from "lucide-solid/icons/minimize-2";
import Paperclip from "lucide-solid/icons/paperclip";
import Send from "lucide-solid/icons/send";
import X from "lucide-solid/icons/x";
import {
  createEffect,
  createResource,
  createSignal,
  For,
  type JSX,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { commands, type HandedFile } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { createDialogSize, DialogResizeHandles } from "../ui/dialog-size";
import { Spinner } from "../ui/Feedback";
import { menuContent, menuItem, NO_TEXT_ASSIST } from "../ui/inputs";
import { notifyDataChanged, ready } from "./blocks";
import { dropHover, dropZone, fileSize } from "./drop";
import { errorMessage } from "./errors";
import { type ComposeInit, composing, OUTBOX_EVENT, setComposing, undoSendSeconds } from "./mail";
import { formatWhen, nextMondayAt, tomorrowAt } from "./reminders";
import { dismissToast, openBlock, showError, showToast } from "./state";

interface OutboxEvent {
  id: string;
  error: string | null;
}

/** What the composer held when a message was queued, to reopen it as it was. */
interface Held {
  init: ComposeInit;
  accountId: string;
  to: string;
  cc: string;
  subject: string;
  text: string;
  attachments: HandedFile[];
}

/** Messages this window queued and has not seen go yet. */
const held = new Map<string, Held>();
/** Scheduled messages taken out of the outbox by an edit being sent. */
const replaced = new Set<string>();

const SIZE_RANGE = { width: 672, height: 560, minWidth: 480, minHeight: 360 };

const headerRow = "flex h-9 items-center gap-3 border-b border-border focus-within:border-accent";
const headerLabel = "w-10 shrink-0 text-xs text-muted";
const headerInput = "h-full min-w-0 flex-1 bg-transparent text-text outline-none";

/** New mail or reply. `⌘↵` sends; the conversation opens once it is sent. */
export function MailCompose(): JSX.Element {
  const [accounts] = createResource(
    () => composing() !== null,
    async (open) => (open ? commands.mailAccounts() : []),
  );
  const [accountId, setAccountId] = createSignal("");
  const [to, setTo] = createSignal("");
  const [cc, setCc] = createSignal("");
  const [subject, setSubject] = createSignal("");
  const [text, setText] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal(false);
  const [attachments, setAttachments] = createSignal<HandedFile[]>([]);
  const [askingDiscard, setAskingDiscard] = createSignal(false);

  const attach = async (pending: Promise<HandedFile[]>) => {
    try {
      const added = await pending;
      setAttachments((current) => [
        ...current,
        ...added.filter((file) => !current.some((entry) => entry.path === file.path)),
      ]);
    } catch (failure) {
      setError(errorMessage(failure, t("Couldn't attach the file.")));
    }
  };

  createEffect(() => {
    const init = composing();
    if (!init) return;
    setTo(init.to);
    setCc(init.cc);
    setSubject(init.subject);
    setText(init.text ?? "");
    setError(null);
    setAttachments(init.attachments ?? []);
    setAccountId(init.accountId ?? "");
  });
  createEffect(() => {
    const first = ready(accounts)?.[0];
    if (!accountId() && first) setAccountId(first.id);
  });

  const close = () => {
    setAskingDiscard(false);
    setComposing(null);
  };

  const edited = () => {
    const init = composing();
    if (!init) return false;
    return (
      to() !== init.to ||
      cc() !== init.cc ||
      subject() !== init.subject ||
      text() !== (init.text ?? "") ||
      attachments().length > 0 ||
      // Its scheduled original is gone: closing would lose the message.
      (init.replacing !== undefined && replaced.has(init.replacing))
    );
  };

  const restore = (kept: Held) => {
    setComposing(kept.init);
    setAccountId(kept.accountId);
    setTo(kept.to);
    setCc(kept.cc);
    setSubject(kept.subject);
    setText(kept.text);
    setAttachments(kept.attachments);
  };

  /** Undo send, or editing a message that could not go: it leaves the outbox and reopens. */
  const takeBack = async (id: string) => {
    dismissToast();
    const kept = held.get(id);
    if (!kept) return;
    if (composing()) {
      showToast(t("Finish the message you are writing first."));
      return;
    }
    try {
      if (!(await commands.unsendMail(id))) {
        showToast(t("Too late: the message is already sent."));
        return;
      }
      held.delete(id);
      restore(kept);
    } catch (failure) {
      showError(failure, t("Couldn't undo."));
    }
  };

  onMount(() => {
    const stop = listen<OutboxEvent>(OUTBOX_EVENT, ({ payload }) => {
      if (!held.has(payload.id)) return;
      if (payload.error === null) {
        held.delete(payload.id);
        notifyDataChanged();
        showToast(t("Message sent"), "success");
        return;
      }
      showToast(t("Couldn't send: {error}", { error: t(payload.error) }), "error", {
        actions: [{ label: t("Edit"), run: () => void takeBack(payload.id) }],
      });
    });
    onCleanup(() => {
      stop
        .then((unlisten) => unlisten())
        .catch((error: unknown) => console.warn("outbox listener not removed", error));
    });
  });

  const requestClose = () => {
    if (edited()) setAskingDiscard(true);
    else close();
  };

  /** Sends, or with `at` schedules the message for then. */
  const submit = async (at?: Date) => {
    const init = composing();
    if (!init || sending()) return;
    if (!accountId()) {
      setError(t("Connect a mail account in Settings first."));
      return;
    }
    setSending(true);
    const draft = {
      account_id: accountId(),
      to: to(),
      cc: cc(),
      subject: subject(),
      text: text(),
      reply_to: init.replyTo,
      attachments: attachments().map((file) => file.path),
      from_draft: init.fromDraft ?? null,
    };
    const delay = undoSendSeconds();
    try {
      if (init.replacing && !replaced.has(init.replacing)) {
        if (!(await commands.unsendMail(init.replacing))) {
          setError(t("Too late: the message is already sent."));
          return;
        }
        replaced.add(init.replacing);
      }
      if (at) {
        await commands.queueMail(draft, at.toISOString());
        close();
        notifyDataChanged();
        showToast(t("Scheduled for {time}", { time: formatWhen(at) }), "success");
        return;
      }
      if (delay > 0) {
        const sendAt = new Date(Date.now() + delay * 1000).toISOString();
        const id = await commands.queueMail(draft, sendAt);
        held.set(id, {
          init,
          accountId: accountId(),
          to: to(),
          cc: cc(),
          subject: subject(),
          text: text(),
          attachments: attachments(),
        });
        close();
        showToast(t("Sending…"), "info", {
          actions: [{ label: t("Undo"), run: () => void takeBack(id) }],
          closeAfterMs: delay * 1000,
        });
        return;
      }
      const thread = await commands.sendMail(draft);
      close();
      notifyDataChanged();
      showToast(t("Message sent"), "success");
      if (!init.replyTo && thread) openBlock(thread, false);
    } catch (failure) {
      console.error("send_mail failed", failure);
      setError(errorMessage(failure, t("Couldn't send.")));
    } finally {
      setSending(false);
    }
  };

  const [pickingTime, setPickingTime] = createSignal(false);
  const laterPicks = () => [
    { label: t("Tomorrow, 9:00"), at: tomorrowAt(9) },
    { label: t("Next Monday, 9:00"), at: nextMondayAt(9) },
  ];
  const scheduleAt = (at: Date) => {
    if (at <= new Date()) {
      setError(t("Pick a time in the future."));
      return;
    }
    void submit(at);
  };

  const dialogSize = createDialogSize("mail-compose", SIZE_RANGE);

  let zone: HTMLFormElement | undefined;
  return (
    <Dialog
      open={composing() !== null}
      onOpenChange={(open) => !open && requestClose()}
      title={composing()?.replyTo ? t("Reply") : t("New message")}
      class="relative flex flex-col p-4"
      style={dialogSize.style()}
      onHeaderDblClick={dialogSize.toggleMaximized}
      actions={
        <button
          type="button"
          aria-label={dialogSize.maximized() ? t("Restore") : t("Maximize")}
          title={dialogSize.maximized() ? t("Restore") : t("Maximize")}
          onClick={dialogSize.toggleMaximized}
          class="text-muted hover:text-text"
        >
          {dialogSize.maximized() ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      }
    >
      <Show when={!dialogSize.maximized()}>
        <DialogResizeHandles size={dialogSize.size()} onChange={dialogSize.setSize} />
      </Show>
      <form
        ref={(element) => {
          zone = element;
          dropZone(element, (paths) => void attach(commands.droppedFiles(paths)));
        }}
        classList={{
          "rounded-md ring-2 ring-accent": dropHover() !== null && dropHover() === zone,
        }}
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
        class="flex min-h-0 flex-1 flex-col gap-2"
      >
        <Show when={composing()?.byAgent}>
          <p
            role="note"
            class="rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1.5 text-xs"
          >
            {t("Drafted by an agent: check the recipients and text before sending.")}
          </p>
        </Show>
        <Show when={(ready(accounts) ?? []).length > 1}>
          <label class={headerRow}>
            <span class={headerLabel}>{t("From")}</span>
            <select
              value={accountId()}
              onChange={(event) => setAccountId(event.currentTarget.value)}
              class={headerInput}
            >
              <For each={ready(accounts)}>
                {(account) => <option value={account.id}>{account.email}</option>}
              </For>
            </select>
          </label>
        </Show>
        <label class={headerRow}>
          <span class={headerLabel}>{t("To")}</span>
          <input
            {...NO_TEXT_ASSIST}
            autofocus={!composing()?.to}
            placeholder={t("name@example.com, …")}
            value={to()}
            onInput={(event) => setTo(event.currentTarget.value)}
            class={`${headerInput} placeholder:text-muted`}
          />
        </label>
        <label class={headerRow}>
          <span class={headerLabel}>Cc</span>
          <input
            {...NO_TEXT_ASSIST}
            value={cc()}
            onInput={(event) => setCc(event.currentTarget.value)}
            class={headerInput}
          />
        </label>
        <label class={headerRow}>
          <span class={headerLabel}>{t("Subject")}</span>
          <input
            {...NO_TEXT_ASSIST}
            value={subject()}
            onInput={(event) => setSubject(event.currentTarget.value)}
            class={headerInput}
          />
        </label>
        <textarea
          autofocus={!!composing()?.to}
          aria-label={t("Message")}
          placeholder={t("Your message")}
          value={text()}
          onInput={(event) => setText(event.currentTarget.value)}
          class="mt-1 min-h-24 flex-1 resize-none rounded-md border border-border bg-bg p-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <Show when={attachments().length > 0}>
          <ul aria-label={t("Attachments")} class="flex flex-wrap gap-1.5 text-xs">
            <For each={attachments()}>
              {(file) => (
                <li class="flex h-6 items-center gap-1 rounded-full border border-border pr-1 pl-2 text-muted">
                  <Paperclip size={11} />
                  <span class="max-w-48 truncate text-text">{file.name}</span>
                  <span>{fileSize(file.size ?? 0)}</span>
                  <button
                    type="button"
                    aria-label={t("Remove {title}", { title: file.name })}
                    onClick={() =>
                      setAttachments((current) =>
                        current.filter((entry) => entry.path !== file.path),
                      )
                    }
                    class="rounded-full p-0.5 hover:bg-elev-2 hover:text-text"
                  >
                    <X size={11} />
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={error()}>
          <p role="alert" class="text-xs text-danger">
            {error()}
          </p>
        </Show>
        <div class="flex items-center justify-end gap-3 text-xs text-muted">
          <button
            type="button"
            title={t("Or drop files on this window")}
            onClick={() => void attach(commands.pickFiles())}
            class="mr-auto flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 hover:text-text"
          >
            <Paperclip size={13} /> {t("Attach")}
          </button>
          <Show when={pickingTime()}>
            <input
              type="datetime-local"
              aria-label={t("Send at")}
              ref={(input) => queueMicrotask(() => input.focus())}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setPickingTime(false);
                if (value) scheduleAt(new Date(value));
              }}
              onBlur={() => setPickingTime(false)}
              class="h-8 rounded-md border border-border bg-bg px-1.5 text-xs text-text"
            />
          </Show>
          <DropdownMenu>
            <DropdownMenu.Trigger
              disabled={sending()}
              class="flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 hover:text-text disabled:opacity-60"
            >
              <Clock size={13} /> {t("Send later")}
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content class={menuContent}>
                <For each={laterPicks()}>
                  {(pick) => (
                    <DropdownMenu.Item class={menuItem} onSelect={() => scheduleAt(pick.at)}>
                      {pick.label}
                    </DropdownMenu.Item>
                  )}
                </For>
                <DropdownMenu.Item class={menuItem} onSelect={() => setPickingTime(true)}>
                  {t("Pick a time…")}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
          <button
            type="submit"
            disabled={sending()}
            class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
          >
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
      <Dialog
        nested
        open={askingDiscard()}
        onOpenChange={(open) => !open && setAskingDiscard(false)}
        title={t("Discard this message?")}
      >
        <div class="flex flex-col gap-3">
          <p class="text-muted">{t("What you wrote will be lost.")}</p>
          <div class="flex justify-end gap-2">
            <button
              type="button"
              autofocus
              onClick={() => setAskingDiscard(false)}
              class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
            >
              {t("Keep editing")}
            </button>
            <button
              type="button"
              onClick={close}
              class="h-8 rounded-md bg-danger px-3 text-accent-contrast"
            >
              {t("Discard message")}
            </button>
          </div>
        </div>
      </Dialog>
    </Dialog>
  );
}
