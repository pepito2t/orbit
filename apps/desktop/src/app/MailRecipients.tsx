import X from "lucide-solid/icons/x";
import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import type { MailContactView } from "../bindings";
import { t } from "../i18n";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import {
  formatAddress,
  isValidRecipient,
  recipientAddress,
  recipientLabel,
  splitRecipients,
  suggestRecipients,
} from "./mail";

let lists = 0;

/**
 * To, Cc or Bcc: each recipient a chip, what is still being typed completed from the people
 * mail went to or came from. The value stays the comma-separated text the composer sends.
 */
export function RecipientInput(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  contacts: readonly MailContactView[];
  autofocus?: boolean;
  placeholder?: string;
}): JSX.Element {
  const listId = `recipients-${++lists}`;
  const [chips, setChips] = createSignal<string[]>([]);
  const [typed, setTyped] = createSignal("");
  const [active, setActive] = createSignal(0);
  const [open, setOpen] = createSignal(false);
  /** What this field last reported: anything else comes from outside and is read again. */
  let reported: string | null = null;
  createEffect(
    on(
      () => props.value,
      (value) => {
        if (value === reported) return;
        setChips(splitRecipients(value));
        setTyped("");
      },
    ),
  );

  const report = (next: string[], pending: string) => {
    reported = [...next, pending.trim()].filter(Boolean).join(", ");
    props.onChange(reported);
  };
  const commit = (entries: string[]) => {
    const next = [...chips(), ...entries.map((entry) => entry.trim()).filter(Boolean)];
    setChips(next);
    setTyped("");
    setOpen(false);
    report(next, "");
  };
  const remove = (at: number) => {
    const next = chips().filter((_, index) => index !== at);
    setChips(next);
    report(next, typed());
  };
  const suggestions = createMemo(() =>
    open() ? suggestRecipients(props.contacts, typed(), chips()) : [],
  );
  const choose = (contact: MailContactView) =>
    commit([formatAddress({ name: contact.name, address: contact.address })]);

  const onKeyDown = (event: KeyboardEvent) => {
    const shown = suggestions();
    const picked = shown[active()];
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (shown.length === 0) return;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((active() + step + shown.length) % shown.length);
    } else if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
      // Enter in a field would send the message: here it only makes a chip.
      event.preventDefault();
      if (picked) choose(picked);
      else if (typed().trim()) commit([typed()]);
    } else if (event.key === "Tab" && !event.shiftKey && typed().trim()) {
      if (picked) {
        event.preventDefault();
        choose(picked);
      } else commit([typed()]);
    } else if (event.key === "," || event.key === ";") {
      event.preventDefault();
      if (typed().trim()) commit([typed()]);
    } else if (event.key === "Backspace" && typed() === "" && chips().length > 0) {
      remove(chips().length - 1);
    } else if (event.key === "Escape" && shown.length > 0) {
      // Closes the suggestions, not the composer: a native listener stops it before the dialog's.
      event.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div class="relative flex min-w-0 flex-1 flex-wrap items-center gap-1 py-1">
      <For each={chips()}>
        {(chip, index) => {
          const valid = isValidRecipient(chip);
          return (
            <span
              title={
                valid ? recipientAddress(chip) : t("Invalid address: {address}", { address: chip })
              }
              class="flex h-6 max-w-64 items-center gap-1 rounded-full border pr-1 pl-2 text-meta"
              classList={{
                "border-border bg-elev-2 text-text": valid,
                "border-danger text-danger": !valid,
              }}
            >
              <span class="truncate">{recipientLabel(chip)}</span>
              <button
                type="button"
                aria-label={t("Remove {title}", { title: recipientLabel(chip) })}
                onClick={() => remove(index())}
                class="rounded-full p-0.5 text-muted hover:bg-hover hover:text-text"
              >
                <X size={11} />
              </button>
            </span>
          );
        }}
      </For>
      <input
        {...NO_TEXT_ASSIST}
        role="combobox"
        aria-label={props.label}
        aria-expanded={suggestions().length > 0}
        aria-controls={listId}
        aria-activedescendant={suggestions().length > 0 ? `${listId}-${active()}` : undefined}
        aria-autocomplete="list"
        autofocus={props.autofocus}
        placeholder={chips().length === 0 ? props.placeholder : undefined}
        value={typed()}
        onInput={(event) => {
          setTyped(event.currentTarget.value);
          setActive(0);
          setOpen(true);
          report(chips(), event.currentTarget.value);
        }}
        onPaste={(event) => {
          const pasted = event.clipboardData?.getData("text") ?? "";
          if (!/[,;\n]/.test(pasted)) return;
          event.preventDefault();
          commit(splitRecipients(typed() + pasted));
        }}
        on:keydown={onKeyDown}
        onBlur={() => {
          if (typed().trim()) commit([typed()]);
          setOpen(false);
        }}
        class="h-7 min-w-24 flex-1 bg-transparent text-text outline-none placeholder:text-muted"
      />
      <Show when={suggestions().length > 0}>
        <div
          id={listId}
          role="listbox"
          aria-label={t("Suggestions")}
          class="absolute top-full left-0 z-50 mt-1 w-80 rounded-card border border-border bg-elev-2 py-1 shadow-menu"
        >
          <For each={suggestions()}>
            {(contact, index) => (
              <div
                id={`${listId}-${index()}`}
                role="option"
                tabIndex={-1}
                aria-selected={index() === active()}
                onMouseDown={(event) => {
                  // Keeps the focus in the field, which a blur would otherwise commit.
                  event.preventDefault();
                  choose(contact);
                }}
                onMouseEnter={() => setActive(index())}
                class="flex cursor-default flex-col px-3 py-1.5"
                classList={{ "bg-hover": index() === active() }}
              >
                <span class="truncate text-text">{contact.name || contact.address}</span>
                <Show when={contact.name}>
                  <span class="truncate text-meta text-muted">{contact.address}</span>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
