import { createEffect, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { Dialog } from "../ui/Dialog";
import { Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { Shortcut } from "../ui/Shortcut";
import { notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { composing, setComposing } from "./mail";
import { openBlock, showToast } from "./state";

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

  createEffect(() => {
    const init = composing();
    if (!init) return;
    setTo(init.to);
    setCc(init.cc);
    setSubject(init.subject);
    setText(init.text ?? "");
    setError(null);
    setAccountId(init.accountId ?? "");
  });
  createEffect(() => {
    const first = ready(accounts)?.[0];
    if (!accountId() && first) setAccountId(first.id);
  });

  const close = () => setComposing(null);

  const submit = async () => {
    const init = composing();
    if (!init || sending()) return;
    if (!accountId()) {
      setError("Connecte d'abord un compte mail dans les Réglages.");
      return;
    }
    setSending(true);
    try {
      const thread = await commands.sendMail({
        account_id: accountId(),
        to: to(),
        cc: cc(),
        subject: subject(),
        text: text(),
        reply_to: init.replyTo,
      });
      close();
      notifyDataChanged();
      showToast("Message envoyé", "success");
      if (!init.replyTo && thread) openBlock(thread, false);
    } catch (failure) {
      console.error("send_mail failed", failure);
      setError(errorMessage(failure, "L'envoi a échoué."));
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog
      open={composing() !== null}
      onOpenChange={(open) => !open && close()}
      title={composing()?.replyTo ? "Répondre" : "Nouveau message"}
      class="max-w-2xl p-4"
    >
      <form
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
        class="flex flex-col gap-2"
      >
        <Show when={composing()?.byAgent}>
          <p
            role="note"
            class="rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1.5 text-xs"
          >
            Préparé par un agent : vérifie les destinataires et le texte avant d'envoyer.
          </p>
        </Show>
        <Show when={(ready(accounts) ?? []).length > 1}>
          <label class={headerRow}>
            <span class={headerLabel}>De</span>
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
          <span class={headerLabel}>À</span>
          <input
            {...NO_TEXT_ASSIST}
            autofocus={!composing()?.to}
            placeholder="nom@exemple.com, …"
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
          <span class={headerLabel}>Objet</span>
          <input
            {...NO_TEXT_ASSIST}
            value={subject()}
            onInput={(event) => setSubject(event.currentTarget.value)}
            class={headerInput}
          />
        </label>
        <textarea
          autofocus={!!composing()?.to}
          aria-label="Message"
          rows={12}
          placeholder="Ton message"
          value={text()}
          onInput={(event) => setText(event.currentTarget.value)}
          class="mt-1 resize-y rounded-md border border-border bg-bg p-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <Show when={error()}>
          <p role="alert" class="text-xs text-danger">
            {error()}
          </p>
        </Show>
        <div class="flex items-center justify-end gap-3 text-xs text-muted">
          <span class="flex items-center gap-1.5">
            <Shortcut keys="mod+enter" /> Envoyer
          </span>
          <button
            type="submit"
            disabled={sending()}
            class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
          >
            {sending() ? (
              <>
                <Spinner /> Envoi…
              </>
            ) : (
              "Envoyer"
            )}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
