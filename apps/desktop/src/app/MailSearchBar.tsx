import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ChevronRight from "lucide-solid/icons/chevron-right";
import ListFilter from "lucide-solid/icons/list-filter";
import { For, type JSX, Show } from "solid-js";
import type { MailAccountView, MailFolderView } from "../bindings";
import { t } from "../i18n";
import {
  field,
  iconButton,
  menuContent,
  menuItem,
  NO_TEXT_ASSIST,
  smallButton,
} from "../ui/inputs";
import {
  appendFilter,
  daysAgo,
  folderFilters,
  type MailOperator,
  type ServerSearch,
} from "./mail-search";

interface FilterChoice {
  label: string;
  operator: MailOperator;
  value: string;
}

/** The search box over the mail list, with a menu that writes the filters for the user. */
export function MailSearchBar(props: {
  query: string;
  onQuery: (query: string) => void;
  onClose: () => void;
  folders: readonly MailFolderView[];
  accounts: readonly MailAccountView[];
  ref: (input: HTMLInputElement) => void;
}): JSX.Element {
  let input: HTMLInputElement | undefined;
  const add = (choice: FilterChoice) =>
    props.onQuery(appendFilter(props.query, choice.operator, choice.value));
  const typed = (): FilterChoice[] => [
    { label: t("From…"), operator: "from", value: "" },
    { label: t("To…"), operator: "to", value: "" },
    { label: t("Subject…"), operator: "subject", value: "" },
  ];
  const states = (): FilterChoice[] => [
    { label: t("Has attachments"), operator: "has", value: "attachment" },
    { label: t("Unread"), operator: "is", value: "unread" },
    { label: t("Starred (mail)"), operator: "is", value: "starred" },
  ];
  const dates = (): FilterChoice[] => [
    { label: t("Last 7 days"), operator: "after", value: daysAgo(7) },
    { label: t("Last 30 days"), operator: "after", value: daysAgo(30) },
    { label: t("Last 12 months"), operator: "after", value: daysAgo(365) },
    { label: t("Older than 30 days"), operator: "before", value: daysAgo(30) },
    { label: t("Older than a year"), operator: "before", value: daysAgo(365) },
  ];
  const folders = (): FilterChoice[] =>
    folderFilters(props.folders).map((folder) => ({ ...folder, operator: "in" }));
  const accounts = (): FilterChoice[] =>
    props.accounts.map(({ email }) => ({ label: email, operator: "account", value: email }));
  const Choices = (own: { items: FilterChoice[] }) => (
    <For each={own.items}>
      {(choice) => (
        <DropdownMenu.Item class={menuItem} onSelect={() => add(choice)}>
          <span class="truncate">{choice.label}</span>
        </DropdownMenu.Item>
      )}
    </For>
  );
  const Submenu = (own: { label: string; items: FilterChoice[] }) => (
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger class={`${menuItem} justify-between data-[expanded]:bg-hover`}>
        {own.label}
        <ChevronRight size={12} class="text-muted" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent class={`${menuContent} max-h-80 max-w-72 overflow-y-auto`}>
          <Choices items={own.items} />
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
  return (
    <div class="flex items-center gap-1.5 border-b border-border px-3 py-2">
      <input
        {...NO_TEXT_ASSIST}
        type="search"
        aria-label={t("Search mail")}
        placeholder={t("Search all mail")}
        value={props.query}
        ref={(element) => {
          input = element;
          props.ref(element);
          queueMicrotask(() => element.focus());
        }}
        onInput={(event) => props.onQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            props.onClose();
          }
        }}
        class={`${field} h-7 min-w-0 flex-1`}
      />
      <DropdownMenu>
        <DropdownMenu.Trigger
          aria-label={t("Search filters")}
          title={t("Search filters")}
          class={`${iconButton} size-6 shrink-0`}
        >
          <ListFilter size={13} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            class={menuContent}
            // Back to the text, its end, to type the filter's value or go on. Kobalte focuses the
            // button right after this call: hence the microtask.
            onCloseAutoFocus={() =>
              queueMicrotask(() => {
                input?.focus();
                input?.setSelectionRange(input.value.length, input.value.length);
              })
            }
          >
            <Choices items={typed()} />
            <DropdownMenu.Separator class="my-1 border-border" />
            <Choices items={states()} />
            <DropdownMenu.Separator class="my-1 border-border" />
            <Submenu label={t("Date")} items={dates()} />
            <Submenu label={t("In folder")} items={folders()} />
            <Show when={props.accounts.length > 1}>
              <Submenu label={t("Account")} items={accounts()} />
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
    </div>
  );
}

/** At the end of the results: more of them, then the mail servers for what isn't stored. */
export function MailSearchEnd(props: {
  server: ServerSearch;
  /** Stored results were left out of the list. */
  storedMore: boolean;
  onShowMore: () => void;
}): JSX.Element {
  const state = () => props.server.state();
  const askable = () => !state().asked || state().more || state().failures.length > 0;
  return (
    <div class="flex flex-col items-center gap-2 px-3 py-3">
      <Show when={props.storedMore}>
        <button type="button" class={smallButton} onClick={() => props.onShowMore()}>
          {t("Show more results")}
        </button>
      </Show>
      <For each={state().failures}>
        {(failure) => (
          <p role="alert" class="text-center text-xs text-danger">
            {failure.account} : {t(failure.message)}
          </p>
        )}
      </For>
      <Show
        when={askable()}
        fallback={<p class="text-xs text-muted">{t("Nothing more on the server.")}</p>}
      >
        <button
          type="button"
          class={smallButton}
          disabled={state().running}
          onClick={() => void props.server.run()}
        >
          {state().running ? t("Searching the server…") : t("Search the server")}
        </button>
      </Show>
    </div>
  );
}
