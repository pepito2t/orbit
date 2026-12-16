import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Ellipsis from "lucide-solid/icons/ellipsis";
import {
  createEffect,
  createResource,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  on,
  Show,
} from "solid-js";
import {
  commands,
  type MailFolderView,
  type MailRuleForm,
  type MailRuleView,
  type MailView,
} from "../bindings";
import { t } from "../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import {
  checkbox,
  field,
  ghostButton,
  iconButton,
  menuContent,
  menuItem,
  NO_TEXT_ASSIST,
  primaryButton,
  smallButton,
} from "../ui/inputs";
import { Toggle } from "../ui/Toggle";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { showError, showSuccess, showToast } from "./state";

/** The rule a dialog edits; `id` is `null` for a new one. */
export interface EditedRule {
  id: string | null;
  rule: MailRuleForm;
}

const newRule = (accountId: string | null, sender = ""): EditedRule => ({
  id: null,
  rule: {
    enabled: true,
    account_id: accountId,
    sender,
    recipient: "",
    subject: "",
    has_attachment: false,
    archive: false,
    folder: null,
    mark_read: false,
    star: false,
    category: null,
  },
});

/** A new rule for whoever wrote last in a conversation; `null` when only the user did. */
export function ruleFromThread(messages: readonly MailView[]): EditedRule | null {
  const received = messages.filter((message) => !message.outgoing && !message.draft).at(-1);
  return received ? newRule(received.account_id, received.from.address) : null;
}

const folderName = (rule: MailRuleForm, folders: readonly MailFolderView[]): string =>
  folders.find((entry) => entry.account_id === rule.account_id && entry.name === rule.folder)
    ?.display ??
  rule.folder ??
  "";

/** "From shop.ch · With an attachment" */
const conditionsOf = (rule: MailRuleForm): string =>
  [
    rule.sender && t("From {address}", { address: rule.sender }),
    rule.recipient && t("To or Cc {address}", { address: rule.recipient }),
    rule.subject && t("Subject contains “{text}”", { text: rule.subject }),
    rule.has_attachment && t("With an attachment"),
  ]
    .filter(Boolean)
    .join(" · ");

/** "Move to Receipts · Mark as read" */
const actionsOf = (rule: MailRuleForm, folders: readonly MailFolderView[]): string =>
  [
    rule.folder && t("Move to {folder}", { folder: folderName(rule, folders) }),
    rule.archive && t("Archive"),
    rule.mark_read && t("Mark as read"),
    rule.star && t("Add a star"),
    rule.category === "signal" && t("Sort in Important"),
    rule.category === "noise" && t("Sort in Other"),
  ]
    .filter(Boolean)
    .join(" · ");

/** Settings › Apps › Mail: the sorting rules, in the order they are tried. */
export function MailRules(): JSX.Element {
  const [list] = createResource(dataVersion, () => commands.mailRules());
  const [folders] = createResource(dataVersion, () => commands.mailFolders());
  const [accounts] = createResource(dataVersion, () => commands.mailAccounts());
  const rules = () => ready(list) ?? [];
  const [edited, setEdited] = createSignal<EditedRule | null>(null);
  const [toDelete, setToDelete] = createSignal<MailRuleView | null>(null);
  const [toApply, setToApply] = createSignal<{ id: string; count: number } | null>(null);

  const run = async (change: Promise<unknown>) => {
    try {
      await change;
      notifyDataChanged();
    } catch (failure) {
      showError(failure, t("Couldn't save this rule."));
    }
  };
  const move = (at: number, step: -1 | 1) => {
    const ids = rules().map((entry) => entry.id);
    ids.splice(at + step, 0, ...ids.splice(at, 1));
    void run(commands.orderMailRules(ids));
  };
  const countMatches = async (id: string) => {
    try {
      const count = await commands.countMailRuleMatches(id);
      if (count === 0) showToast(t("Nothing in your inbox matches this rule."));
      else setToApply({ id, count });
    } catch (failure) {
      showError(failure, t("Couldn't apply this rule."));
    }
  };
  const apply = async () => {
    const asked = toApply();
    setToApply(null);
    if (!asked) return;
    try {
      const count = await commands.applyMailRule(asked.id);
      notifyDataChanged();
      showSuccess(
        count === 1 ? t("1 conversation sorted") : t("{count} conversations sorted", { count }),
      );
    } catch (failure) {
      showError(failure, t("Couldn't apply this rule."));
    }
  };
  const add = () => {
    const all = ready(accounts) ?? [];
    setEdited(newRule(all.length === 1 ? (all[0]?.id ?? null) : null));
  };
  const accountEmail = (id: string | null) =>
    (ready(accounts) ?? []).find((account) => account.id === id)?.email;

  return (
    <section aria-label={t("Rules")} class="flex flex-col gap-2">
      <div class="flex items-center gap-2">
        <h3 class="flex-1 text-meta text-muted">{t("Rules")}</h3>
        <button type="button" class={smallButton} onClick={add}>
          + {t("New rule")}
        </button>
      </div>
      <p class="text-meta text-muted">
        {t("New inbox mail is sorted by the first rule that matches, only while Orbit is open.")}
      </p>
      <Show when={rules().length > 0}>
        <ul class="flex flex-col gap-1">
          <For each={rules()}>
            {(entry, index) => (
              <li class="flex items-center gap-3 rounded-tile border border-border bg-elev-2 px-3 py-2">
                <div
                  class="flex min-w-0 flex-1 flex-col"
                  classList={{ "opacity-60": !entry.rule.enabled }}
                >
                  <span class="truncate" title={conditionsOf(entry.rule)}>
                    {conditionsOf(entry.rule)}
                  </span>
                  <span class="truncate text-meta text-muted">
                    {actionsOf(entry.rule, ready(folders) ?? [])}
                    <Show when={accountEmail(entry.rule.account_id)}>
                      {(email) => ` · ${email()}`}
                    </Show>
                  </span>
                  <Show when={entry.broken}>
                    <span class="text-meta text-danger">
                      {entry.rule.folder
                        ? t("This folder is gone: matching mail stays in the inbox.")
                        : t("No Archive folder: matching mail stays in the inbox.")}
                    </span>
                  </Show>
                </div>
                <Toggle
                  checked={entry.rule.enabled}
                  label={t("Use this rule")}
                  onChange={(enabled) =>
                    void run(commands.saveMailRule(entry.id, { ...entry.rule, enabled }))
                  }
                />
                <DropdownMenu>
                  <DropdownMenu.Trigger
                    aria-label={t("More actions")}
                    title={t("More actions")}
                    class={`${iconButton} size-7 shrink-0`}
                  >
                    <Ellipsis size={15} />
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content class={menuContent}>
                      <DropdownMenu.Item
                        class={menuItem}
                        onSelect={() => setEdited({ id: entry.id, rule: entry.rule })}
                      >
                        {t("Edit")}
                      </DropdownMenu.Item>
                      <Show when={!entry.broken}>
                        <DropdownMenu.Item
                          class={menuItem}
                          onSelect={() => void countMatches(entry.id)}
                        >
                          {t("Apply to existing mail…")}
                        </DropdownMenu.Item>
                      </Show>
                      <Show when={index() > 0}>
                        <DropdownMenu.Item class={menuItem} onSelect={() => move(index(), -1)}>
                          {t("Move up")}
                        </DropdownMenu.Item>
                      </Show>
                      <Show when={index() < rules().length - 1}>
                        <DropdownMenu.Item class={menuItem} onSelect={() => move(index(), 1)}>
                          {t("Move down")}
                        </DropdownMenu.Item>
                      </Show>
                      <DropdownMenu.Item
                        class={`${menuItem} text-danger`}
                        onSelect={() => setToDelete(entry)}
                      >
                        {t("Delete")}
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <MailRuleDialog edited={edited()} onClose={() => setEdited(null)} />
      <ConfirmDialog
        open={toDelete() !== null}
        title={t("Delete this rule?")}
        message={t("Mail it already sorted stays where it is.")}
        confirmLabel={t("Delete")}
        danger
        onConfirm={() => {
          const rule = toDelete();
          setToDelete(null);
          if (rule) void run(commands.deleteMailRule(rule.id));
        }}
        onCancel={() => setToDelete(null)}
      />
      <ConfirmDialog
        open={toApply() !== null}
        title={t("Apply to existing mail?")}
        message={
          toApply()?.count === 1
            ? t("1 conversation in your inbox matches. Its matching mail will be sorted.")
            : t("{count} conversations in your inbox match. Their matching mail will be sorted.", {
                count: toApply()?.count ?? 0,
              })
        }
        confirmLabel={t("Apply")}
        onConfirm={() => void apply()}
        onCancel={() => setToApply(null)}
      />
    </section>
  );
}

const KEEP = "";
const ARCHIVE = "archive";
/** Before a folder's name in the "Move to" list, so no folder can be taken for Archive. */
const FOLDER = "folder:";

/** Adds or changes a rule. `edited` `null`: closed. */
export function MailRuleDialog(props: {
  edited: EditedRule | null;
  onClose: () => void;
}): JSX.Element {
  const [accounts] = createResource(
    () => props.edited !== null && dataVersion(),
    () => commands.mailAccounts(),
  );
  const [folders] = createResource(
    () => props.edited !== null && dataVersion(),
    () => commands.mailFolders(),
  );
  const [rule, setRule] = createSignal<MailRuleForm>(newRule(null).rule);
  const [error, setError] = createSignal<string | null>(null);
  createEffect(
    on(
      () => props.edited,
      (edited) => {
        if (edited) setRule({ ...edited.rule });
        setError(null);
      },
    ),
  );
  const update = (patch: Partial<MailRuleForm>) => setRule({ ...rule(), ...patch });
  const own = () =>
    (ready(folders) ?? []).filter(
      (folder) => folder.account_id === rule().account_id && folder.selectable && !folder.role,
    );
  const missing = () => {
    const name = rule().folder;
    return folders.state === "ready" && name && !own().some((folder) => folder.name === name)
      ? name
      : null;
  };
  const place = () => {
    const { archive, folder } = rule();
    return folder ? `${FOLDER}${folder}` : archive ? ARCHIVE : KEEP;
  };
  const setPlace = (value: string) =>
    update({
      archive: value === ARCHIVE,
      folder: value.startsWith(FOLDER) ? value.slice(FOLDER.length) : null,
    });

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    const edited = props.edited;
    if (!edited) return;
    try {
      await commands.saveMailRule(edited.id, rule());
      props.onClose();
      notifyDataChanged();
      showSuccess(t("Rule saved"));
    } catch (failure) {
      console.error("save_mail_rule failed", failure);
      setError(errorMessage(failure, t("Couldn't save this rule.")));
    }
  };

  const text = (
    label: string,
    key: "sender" | "recipient" | "subject",
    placeholder: string,
  ): JSX.Element => {
    const id = createUniqueId();
    return (
      <>
        <label for={id} class="text-muted">
          {label}
        </label>
        <input
          {...NO_TEXT_ASSIST}
          id={id}
          data-autofocus={key === "sender" ? "" : undefined}
          placeholder={placeholder}
          value={rule()[key]}
          onInput={(event) => update({ [key]: event.currentTarget.value })}
          class={`${field} w-full min-w-0`}
        />
      </>
    );
  };
  const tick = (label: string, key: "has_attachment" | "mark_read" | "star"): JSX.Element => (
    <label class="flex w-fit items-center gap-2">
      <input
        type="checkbox"
        class={checkbox}
        checked={rule()[key]}
        onChange={(event) => update({ [key]: event.currentTarget.checked })}
      />
      {label}
    </label>
  );
  const accountId = createUniqueId();
  const placeId = createUniqueId();
  const categoryId = createUniqueId();
  const rows = "grid grid-cols-[8rem_1fr] items-center gap-x-3 gap-y-2";

  return (
    <Dialog
      open={props.edited !== null}
      onOpenChange={(open) => !open && props.onClose()}
      title={props.edited?.id ? t("Edit the rule") : t("New rule")}
      class="max-w-lg p-5"
      nested
    >
      <form onSubmit={save} class="flex flex-col gap-4 text-row">
        <fieldset class="flex flex-col gap-2">
          <legend class="mb-2 text-meta font-medium">{t("When new mail is")}</legend>
          <div class={rows}>
            <label for={accountId} class="text-muted">
              {t("Account")}
            </label>
            <select
              id={accountId}
              onChange={(event) =>
                // A folder belongs to one account.
                update({ account_id: event.currentTarget.value || null, folder: null })
              }
              class={`${field} w-full min-w-0`}
            >
              <option value="" selected={rule().account_id === null}>
                {t("All accounts")}
              </option>
              <For each={ready(accounts) ?? []}>
                {(account) => (
                  <option value={account.id} selected={rule().account_id === account.id}>
                    {account.email}
                  </option>
                )}
              </For>
            </select>
            {text(t("From"), "sender", t("ana@example.com or example.com"))}
            {text(t("To or Cc"), "recipient", t("ana@example.com or example.com"))}
            {text(t("Subject contains"), "subject", t("Invoice"))}
            <span />
            {tick(t("With an attachment"), "has_attachment")}
          </div>
        </fieldset>
        <fieldset class="flex flex-col gap-2">
          <legend class="mb-2 text-meta font-medium">{t("Then")}</legend>
          <div class={rows}>
            <label for={placeId} class="text-muted">
              {t("Move to")}
            </label>
            <select
              id={placeId}
              onChange={(event) => setPlace(event.currentTarget.value)}
              class={`${field} w-full min-w-0`}
            >
              <option value={KEEP} selected={place() === KEEP}>
                {t("Keep in the inbox")}
              </option>
              <option value={ARCHIVE} selected={place() === ARCHIVE}>
                {t("Archive (mailbox)")}
              </option>
              <Show when={missing()}>
                {(name) => (
                  <option value={`${FOLDER}${name()}`} selected>
                    {t("{folder} (missing)", { folder: name() })}
                  </option>
                )}
              </Show>
              <For each={own()}>
                {(folder) => (
                  <option
                    value={`${FOLDER}${folder.name}`}
                    selected={rule().folder === folder.name}
                  >
                    {folder.display}
                  </option>
                )}
              </For>
            </select>
            <Show when={rule().account_id === null}>
              <span />
              <p class="text-meta text-muted">
                {t("Choose one account to file mail in one of its folders.")}
              </p>
            </Show>
            <label for={categoryId} class="text-muted">
              {t("Sort in")}
            </label>
            <select
              id={categoryId}
              onChange={(event) => {
                const value = event.currentTarget.value;
                update({ category: value === "signal" || value === "noise" ? value : null });
              }}
              class={`${field} w-full min-w-0`}
            >
              <option value="" selected={rule().category === null}>
                {t("Let Orbit decide")}
              </option>
              <option value="signal" selected={rule().category === "signal"}>
                {t("Important")}
              </option>
              <option value="noise" selected={rule().category === "noise"}>
                {t("Other")}
              </option>
            </select>
            <span />
            {tick(t("Mark as read"), "mark_read")}
            <span />
            {tick(t("Add a star"), "star")}
          </div>
        </fieldset>
        <Show when={error()}>
          <p role="alert" class="text-meta text-danger">
            {error()}
          </p>
        </Show>
        <div class="flex items-center justify-end gap-2">
          <p class="mr-auto text-meta text-muted">{t("Runs only while Orbit is open.")}</p>
          <button type="button" class={ghostButton} onClick={() => props.onClose()}>
            {t("Cancel")}
          </button>
          <button type="submit" class={primaryButton}>
            {t("Save")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
