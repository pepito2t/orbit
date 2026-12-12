import { createSignal, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { field, NO_TEXT_ASSIST, primaryButton, secondaryButton } from "../ui/inputs";
import { errorMessage } from "./errors";
import { setTelegramChat } from "./telegram";
import { setWhatsAppChat } from "./whatsapp";

export type Messenger = "whatsapp" | "telegram";

/** The messenger whose "New chat" dialog is open, if any. */
export const [newChatFor, setNewChatFor] = createSignal<Messenger | null>(null);

const LABELS: Record<Messenger, { field: string; hint: string }> = {
  whatsapp: {
    field: "Phone number",
    hint: "With its country code, like +41 79 123 45 67.",
  },
  telegram: {
    field: "Username or phone number",
    hint: "A @username, or a phone number with its country code.",
  },
};

/** Finds the chat, lists it and opens it. */
async function startChat(messenger: Messenger, query: string): Promise<void> {
  if (messenger === "whatsapp") setWhatsAppChat(await commands.whatsappStartChat(query));
  else setTelegramChat((await commands.telegramStartChat(query)).id ?? null);
}

/** Asks who to write to, then opens that chat in the list. */
export function NewChatDialog(props: { messenger: Messenger }): JSX.Element {
  const [query, setQuery] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const open = () => newChatFor() === props.messenger;
  const close = () => {
    setNewChatFor(null);
    setQuery("");
    setError(null);
  };
  const submit = async () => {
    if (!query().trim() || busy()) return;
    setBusy(true);
    setError(null);
    try {
      await startChat(props.messenger, query());
      close();
    } catch (failure) {
      setError(errorMessage(failure, t("Couldn't start the chat.")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open()} onOpenChange={(next) => !next && close()} title={t("New chat")}>
      <form
        class="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label class="flex flex-col gap-1.5 text-row text-muted">
          {t(LABELS[props.messenger].field)}
          <input
            {...NO_TEXT_ASSIST}
            autofocus
            value={query()}
            aria-invalid={error() !== null}
            onInput={(event) => setQuery(event.currentTarget.value)}
            class={`${field} w-full`}
          />
        </label>
        <Show
          when={error()}
          fallback={<p class="text-meta text-muted">{t(LABELS[props.messenger].hint)}</p>}
        >
          {(message) => (
            <p role="alert" class="text-meta text-danger">
              {message()}
            </p>
          )}
        </Show>
        <div class="flex justify-end gap-2">
          <button type="button" class={secondaryButton} onClick={close}>
            {t("Cancel")}
          </button>
          <button type="submit" class={primaryButton} disabled={!query().trim() || busy()}>
            {t("Start chat")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
