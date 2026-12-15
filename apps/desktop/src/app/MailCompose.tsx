import { listen } from "@tauri-apps/api/event";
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
  lazy,
  on,
  onCleanup,
  onMount,
  Show,
  Suspense,
  untrack,
} from "solid-js";
import { commands, type Draft_Deserialize, type HandedFile } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { createDialogSize, DialogResizeHandles } from "../ui/dialog-size";
import { Spinner } from "../ui/Feedback";
import {
  dangerFillButton,
  ghostButton,
  NO_TEXT_ASSIST,
  primaryButton,
  secondaryButton,
} from "../ui/inputs";
import { notifyDataChanged, ready } from "./blocks";
import { dropHover, dropZone, fileSize } from "./drop";
import { errorMessage } from "./errors";
import type { EditedBody } from "./MailEditor";
import { RecipientInput } from "./MailRecipients";
import { SendLater } from "./MailSendLater";
import {
  type ComposeInit,
  composeFromMailto,
  composing,
  createAutosave,
  MAILTO_EVENT,
  OUTBOX_EVENT,
  openingHtml,
  setComposing,
  undoSendSeconds,
} from "./mail";
import { type MailBody, mailBody } from "./mail-body";
import { formatWhen } from "./reminders";
import { dismissToast, openBlock, showError, showToast } from "./state";

const MailEditor = lazy(() =>
  import("./MailEditor").then((module) => ({ default: module.MailEditor })),
);

interface OutboxEvent {
  id: string;
  error: string | null;
}

/** What the composer held when a message was queued, to reopen it as it was. */
export interface Held extends MailBody {
  init: ComposeInit;
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  attachments: HandedFile[];
}

/** Messages this window queued and has not seen go yet. */
const held = new Map<string, Held>();
/** Scheduled messages taken out of the outbox by an edit being sent. */
const replaced = new Set<string>();

const SIZE_RANGE = { width: 672, height: 560, minWidth: 480, minHeight: 360 };

/** A message held for the undo-send delay, and how to take it back. */
export interface HeldMail {
  seconds: number;
  undo: () => void;
}

/**
 * Sends the message, or with `at` schedules it; otherwise holds it for the undo-send delay.
 * Shared by the composer and the reading pane's inline reply. `onHeld` shows the undo itself;
 * without it, a toast does.
 */
/** The message as the backend sends it, or saves it as a draft. */
export function draftOf(mail: Held): Draft_Deserialize {
  return {
    account_id: mail.accountId,
    to: mail.to,
    cc: mail.cc,
    bcc: mail.bcc,
    subject: mail.subject,
    text: mail.text,
    html: mail.html ?? null,
    reply_to: mail.init.replyTo,
    attachments: mail.attachments.map((file) => file.path),
    from_draft: mail.init.fromDraft ?? null,
  };
}

/** What the composer reopens with: the text already holds the signature, quote and files. */
function reopened(kept: Held, draftId?: string): ComposeInit {
  return {
    ...kept.init,
    accountId: kept.accountId,
    to: kept.to,
    cc: kept.cc,
    bcc: kept.bcc,
    subject: kept.subject,
    text: kept.text,
    html: kept.html ?? undefined,
    attachments: kept.attachments,
    restored: true,
    signed: false,
    quote: undefined,
    forwarding: undefined,
    filesFrom: undefined,
    draftId,
  };
}

/** A local draft as saved by the composer; `null` when unreadable. */
export function reopenDraft(state: string, draftId: string): ComposeInit | null {
  try {
    const kept = JSON.parse(state) as Held;
    return kept && typeof kept.init === "object" ? reopened(kept, draftId) : null;
  } catch (failure) {
    console.error("unreadable local draft", failure);
    return null;
  }
}

export async function deliverMail(
  mail: Held,
  at?: Date,
  onHeld?: (held: HeldMail) => void,
): Promise<"done" | "too-late"> {
  const { init } = mail;
  const draft = draftOf(mail);
  const delay = undoSendSeconds();
  if (init.replacing && !replaced.has(init.replacing)) {
    if (!(await commands.unsendMail(init.replacing))) return "too-late";
    replaced.add(init.replacing);
  }
  if (at) {
    await commands.queueMail(draft, at.toISOString());
    notifyDataChanged();
    showToast(t("Scheduled for {time}", { time: formatWhen(at) }), "success");
    return "done";
  }
  if (delay > 0) {
    const sendAt = new Date(Date.now() + delay * 1000).toISOString();
    const id = await commands.queueMail(draft, sendAt);
    held.set(id, mail);
    if (onHeld) {
      onHeld({ seconds: delay, undo: () => void takeBackHeld(id) });
      return "done";
    }
    showToast(t("Sending…"), "info", {
      actions: [{ label: t("Undo"), run: () => void takeBackHeld(id) }],
      closeAfterMs: delay * 1000,
    });
    return "done";
  }
  const thread = await commands.sendMail(draft);
  notifyDataChanged();
  showToast(t("Message sent"), "success");
  if (!init.replyTo && thread) openBlock(thread, false);
  return "done";
}

/** Undo send, or editing a message that could not go: it leaves the outbox and reopens. */
async function takeBackHeld(id: string): Promise<void> {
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
    setComposing(reopened(kept));
  } catch (failure) {
    showError(failure, t("Couldn't undo."));
  }
}

const headerRow = "flex h-9 items-center gap-3 border-b border-border focus-within:border-accent";
const headerLabel = "w-10 shrink-0 text-meta text-muted";
const headerInput = "h-full min-w-0 flex-1 bg-transparent text-text outline-none";
const recipientRow =
  "flex min-h-9 items-center gap-3 border-b border-border focus-within:border-accent";

/** New mail or reply. `⌘↵` sends; the conversation opens once it is sent. */
export function MailCompose(): JSX.Element {
  const [accounts] = createResource(
    () => composing() !== null,
    async (open) => (open ? commands.mailAccounts() : []),
  );
  const [accountId, setAccountId] = createSignal("");
  const [to, setTo] = createSignal("");
  const [cc, setCc] = createSignal("");
  const [bcc, setBcc] = createSignal("");
  const [showBcc, setShowBcc] = createSignal(false);
  const [subject, setSubject] = createSignal("");
  /** What the editor is filled with: set again, it replaces what the editor holds. */
  const [opening, setOpening] = createSignal("", { equals: false });
  /** The message being edited; null until the editor is loaded. */
  const [body, setBody] = createSignal<EditedBody | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal(false);
  const [attachments, setAttachments] = createSignal<HandedFile[]>([]);
  const [askingDiscard, setAskingDiscard] = createSignal(false);
  const [fetching, setFetching] = createSignal(false);
  const [saved, setSaved] = createSignal(false);
  const [contacts] = createResource(
    () => composing() !== null,
    async (open) => (open ? commands.mailContacts() : []),
  );
  /** What the composer filled in itself, to tell the user's edits from it. */
  let openingFiles = "";
  const paths = (files: HandedFile[]) => files.map((file) => file.path).join("\n");

  const attach = async (pending: Promise<HandedFile[]>, init?: ComposeInit) => {
    try {
      const added = await pending;
      if (init && composing() !== init) return;
      setAttachments((current) => [
        ...current,
        ...added.filter((file) => !current.some((entry) => entry.path === file.path)),
      ]);
      if (init) openingFiles = paths(attachments());
    } catch (failure) {
      setError(errorMessage(failure, t("Couldn't attach the file.")));
    }
  };

  const fetchForwarded = async (init: ComposeInit, message: string) => {
    setFetching(true);
    try {
      await attach(commands.forwardMailFiles(message), init);
    } finally {
      setFetching(false);
    }
  };

  const wrote = () => body()?.changed ?? false;

  // Only a new message fills the fields: reading them here must not make an edit fill them again.
  createEffect(
    on(composing, (init) => {
      if (!init) return;
      setTo(init.to);
      setCc(init.cc);
      setBcc(init.bcc ?? "");
      setShowBcc(!!init.bcc);
      setSubject(init.subject);
      setOpening(openingHtml(init, init.accountId ?? ""));
      setError(null);
      setAttachments(init.attachments ?? []);
      openingFiles = paths(init.attachments ?? []);
      setAccountId(init.accountId ?? "");
      draftId = init.draftId ?? crypto.randomUUID();
      stored = init.draftId !== undefined;
      lastSaved = stored ? { fields: fields(), doc: null } : null;
      setSaved(stored);
      const filesFrom = init.filesFrom ?? init.forwarding;
      if (filesFrom) void fetchForwarded(init, filesFrom);
    }),
  );
  // Another From account brings its own signature, unless the user already wrote.
  createEffect(
    on(accountId, (id) => {
      const init = composing();
      if (init?.signed && !untrack(wrote)) setOpening(openingHtml(init, id));
    }),
  );
  createEffect(() => {
    const first = ready(accounts)?.[0];
    if (!accountId() && first) setAccountId(first.id);
  });

  const close = () => {
    autosave.cancel();
    setAskingDiscard(false);
    setComposing(null);
  };

  const edited = () => {
    const init = composing();
    if (!init) return false;
    return (
      init.restored === true ||
      to() !== init.to ||
      cc() !== init.cc ||
      bcc() !== (init.bcc ?? "") ||
      subject() !== init.subject ||
      wrote() ||
      paths(attachments()) !== openingFiles ||
      // Its scheduled original is gone: closing would lose the message.
      (init.replacing !== undefined && replaced.has(init.replacing))
    );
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
        actions: [{ label: t("Edit"), run: () => void takeBackHeld(payload.id) }],
      });
    });
    const stopMailto = listen<string>(MAILTO_EVENT, ({ payload }) => {
      const compose = composeFromMailto(payload);
      if (compose) setComposing(compose);
    });
    onCleanup(() => {
      for (const listener of [stop, stopMailto]) {
        listener
          .then((unlisten) => unlisten())
          .catch((error: unknown) => console.warn("mail listener not removed", error));
      }
    });
  });

  const snapshot = (): Held | null => {
    const init = composing();
    return init
      ? {
          init,
          accountId: accountId(),
          to: to(),
          cc: cc(),
          bcc: bcc(),
          subject: subject(),
          attachments: attachments(),
          ...mailBody(body()?.html() ?? opening()),
        }
      : null;
  };

  /** Everything but the message itself, to compare with what was saved. */
  const fields = () =>
    JSON.stringify([accountId(), to(), cc(), bcc(), subject(), paths(attachments())]);
  const isSaved = () => {
    if (!lastSaved || lastSaved.fields !== fields()) return false;
    const doc = body()?.doc;
    return lastSaved.doc && doc ? lastSaved.doc.eq(doc) : !wrote();
  };

  /** The local draft this composer saves to, whether one is stored yet, and what it holds. */
  let draftId = "";
  let stored = false;
  /** `doc` is null for a draft as it was reopened, before any edit. */
  let lastSaved: { fields: string; doc: EditedBody["doc"] | null } | null = null;
  /** Draft writes, one after the other: a discard never races a save still on its way. */
  let drafts: Promise<void> = Promise.resolve();
  const queueDraft = (write: () => Promise<void>) => {
    drafts = drafts.catch(() => undefined).then(write);
    return drafts;
  };

  const saveDraft = (mail: Held, id: string, push: boolean) => {
    const saving = { fields: fields(), doc: body()?.doc ?? null };
    return queueDraft(async () => {
      if (!mail.accountId) return;
      await commands.saveMailDraft(id, draftOf(mail), JSON.stringify(mail), false, push);
      if (id === draftId) {
        stored = true;
        lastSaved = saving;
        setSaved(true);
      }
    });
  };

  const discardDraft = (id: string, wasStored: boolean) =>
    queueDraft(async () => {
      if (wasStored) await commands.discardMailDraft(id);
    }).catch((failure) => console.error("discard_mail_draft failed", failure));

  const autosave = createAutosave((push) => {
    const mail = snapshot();
    if (!mail || !edited()) return Promise.resolve();
    return saveDraft(mail, draftId, push).catch((failure) => {
      console.error("save_mail_draft failed", failure);
      setSaved(false);
    });
  });
  onCleanup(autosave.cancel);
  createEffect(
    on(
      [accountId, to, cc, bcc, subject, body, attachments],
      () => {
        if (!composing() || !edited() || isSaved()) return;
        setSaved(false);
        autosave.touch();
      },
      { defer: true },
    ),
  );

  /** Closing keeps what was written as a draft; only "Discard draft" throws it away. */
  const requestClose = async () => {
    const mail = snapshot();
    if (!mail) return;
    if (!edited()) {
      void discardDraft(draftId, stored);
      close();
      return;
    }
    autosave.cancel();
    try {
      await saveDraft(mail, draftId, true);
      close();
      notifyDataChanged();
    } catch (failure) {
      console.error("save_mail_draft failed", failure);
      setError(errorMessage(failure, t("Couldn't save the draft.")));
    }
  };

  const discard = () => {
    void discardDraft(draftId, stored).then(notifyDataChanged);
    close();
  };

  /** Sends, or with `at` schedules the message for then. */
  const submit = async (at?: Date) => {
    const mail = snapshot();
    if (!mail || sending() || fetching()) return;
    if (!accountId()) {
      setError(t("Connect a mail account in Settings first."));
      return;
    }
    setSending(true);
    try {
      const outcome = await deliverMail(mail, at);
      if (outcome === "too-late") setError(t("Too late: the message is already sent."));
      else {
        void discardDraft(draftId, stored).then(notifyDataChanged);
        close();
      }
    } catch (failure) {
      console.error("send_mail failed", failure);
      setError(errorMessage(failure, t("Couldn't send.")));
    } finally {
      setSending(false);
    }
  };

  const scheduleAt = (at: Date) => void submit(at);

  const dialogSize = createDialogSize("mail-compose", SIZE_RANGE);

  let zone: HTMLFormElement | undefined;
  return (
    <Dialog
      open={composing() !== null}
      onOpenChange={(open) => !open && void requestClose()}
      title={
        composing()?.replyTo
          ? t("Reply")
          : composing()?.forwarding
            ? t("Forward (mail)")
            : t("New message")
      }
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
          "rounded-tile ring-2 ring-accent": dropHover() !== null && dropHover() === zone,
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
        <Show when={composing()?.formattingDropped}>
          <p role="note" class="rounded-tile bg-accent-soft px-2.5 py-1.5 text-meta">
            {t("Some of this draft's formatting can't be kept: it is sent as shown below.")}
          </p>
        </Show>
        <Show when={composing()?.byAgent}>
          <p role="note" class="rounded-tile bg-accent-soft px-2.5 py-1.5 text-meta">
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
        <div class={recipientRow}>
          <span class={headerLabel}>{t("To")}</span>
          <RecipientInput
            label={t("To")}
            autofocus={!composing()?.to}
            placeholder={t("name@example.com, …")}
            value={to()}
            onChange={setTo}
            contacts={ready(contacts) ?? []}
          />
        </div>
        <div class={recipientRow}>
          <span class={headerLabel}>Cc</span>
          <RecipientInput
            label="Cc"
            value={cc()}
            onChange={setCc}
            contacts={ready(contacts) ?? []}
          />
          <Show when={!showBcc()}>
            <button
              type="button"
              onClick={() => setShowBcc(true)}
              class="shrink-0 text-meta text-muted hover:text-text"
            >
              Bcc
            </button>
          </Show>
        </div>
        <Show when={showBcc()}>
          <div class={recipientRow}>
            <span class={headerLabel} title={t("Hidden from the other recipients")}>
              Bcc
            </span>
            <RecipientInput
              label="Bcc"
              autofocus={!bcc()}
              value={bcc()}
              onChange={setBcc}
              contacts={ready(contacts) ?? []}
            />
          </div>
        </Show>
        <label class={headerRow}>
          <span class={headerLabel}>{t("Subject")}</span>
          <input
            {...NO_TEXT_ASSIST}
            value={subject()}
            onInput={(event) => setSubject(event.currentTarget.value)}
            class={headerInput}
          />
        </label>
        <Suspense fallback={<div class="min-h-24 flex-1" />}>
          <MailEditor
            html={opening()}
            autofocus={!!composing()?.to}
            onEdit={setBody}
            onError={(failure) => setError(errorMessage(failure, t("Couldn't attach the file.")))}
          />
        </Suspense>
        <Show when={fetching()}>
          <p class="flex items-center gap-1.5 text-xs text-muted">
            <Spinner /> {t("Attaching the forwarded files…")}
          </p>
        </Show>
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
                    class="rounded-full p-0.5 hover:bg-hover hover:text-text"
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
            class={ghostButton}
          >
            <Paperclip size={13} /> {t("Attach")}
          </button>
          <span role="status" class="mr-auto">
            <Show when={saved()}>{t("Saved")}</Show>
          </span>
          <button type="button" onClick={() => setAskingDiscard(true)} class={ghostButton}>
            {t("Discard draft")}
          </button>
          <SendLater
            disabled={sending() || fetching()}
            onSchedule={scheduleAt}
            onPast={() => setError(t("Pick a time in the future."))}
          />
          <button type="submit" disabled={sending() || fetching()} class={primaryButton}>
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
              class={secondaryButton}
            >
              {t("Keep editing")}
            </button>
            <button type="button" onClick={discard} class={dangerFillButton}>
              {t("Discard draft")}
            </button>
          </div>
        </div>
      </Dialog>
    </Dialog>
  );
}
