import Archive from "lucide-solid/icons/archive";
import Calendar from "lucide-solid/icons/calendar";
import Columns3 from "lucide-solid/icons/columns-3";
import ExternalLink from "lucide-solid/icons/external-link";
import ListChecks from "lucide-solid/icons/list-checks";
import MessageSquare from "lucide-solid/icons/message-square";
import Paperclip from "lucide-solid/icons/paperclip";
import Tag from "lucide-solid/icons/tag";
import TextAlignStart from "lucide-solid/icons/text-align-start";
import Trash from "lucide-solid/icons/trash";
import Users from "lucide-solid/icons/users";
import { createResource, createSignal, For, Index, type JSX, Match, Show, Switch } from "solid-js";
import {
  commands,
  type KanbanCard_Serialize,
  type KanbanCardChanges_Deserialize,
  type KanbanCardDetail_Serialize,
  type KanbanChecklist,
  type KanbanContent_Serialize,
} from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { Dialog } from "../ui/Dialog";
import { ErrorState, Spinner } from "../ui/Feedback";
import {
  checkbox,
  field,
  iconButton,
  NO_TEXT_ASSIST,
  primaryButton,
  secondaryButton,
  smallButton,
} from "../ui/inputs";
import { loadState } from "./blocks";
import { openExternal } from "./links";
import { RemoteMarkdown } from "./RemoteMarkdown";
import { showError } from "./state";
import { checklistCount, dueDay, dueOn, labelColor } from "./trello";

const section = "flex flex-col gap-2";
const sectionTitle = "flex items-center gap-2 text-meta font-semibold text-muted";
const quietField =
  "h-8 min-w-0 flex-1 rounded-md bg-transparent px-2 text-text placeholder:text-muted hover:bg-hover focus:bg-hover focus:outline-none";

/** A Trello card, read in one request and edited in place; each edit is sent at once. */
export function TrelloCardDialog(props: {
  account: string;
  board: string;
  cardId: string | null;
  content: KanbanContent_Serialize;
  onClose: () => void;
  /** The card changed (or went back after a refused change): the board shows it so. */
  onCardChange: (card: KanbanCard_Serialize) => void;
  onArchived: (card: string) => void;
}): JSX.Element {
  const [detail, { mutate, refetch }] = createResource(
    () => props.cardId,
    (card) => commands.trelloCard(props.account, card),
  );

  const show = (next: KanbanCardDetail_Serialize) => {
    const card = { ...next.card, checklist: checklistCount(next.checklists) };
    mutate({ ...next, card });
    props.onCardChange(card);
  };

  /** Reads the card again; a failed read shows as the dialog's error state. */
  const reload = async () => {
    try {
      const fresh = await refetch();
      if (fresh) show(fresh);
    } catch (error) {
      console.warn("card reload failed", error);
    }
  };

  /**
   * Shows `next` at once, then sends `write`; if Trello refuses it, says so and reads the card
   * again rather than restoring a snapshot a later change may have outdated.
   */
  const apply = async (
    next: KanbanCardDetail_Serialize,
    write: () => Promise<unknown>,
    failure = t("Couldn't update the card."),
  ): Promise<boolean> => {
    show(next);
    try {
      await write();
      return true;
    } catch (error) {
      showError(error, failure);
      void reload();
      return false;
    }
  };

  const change = (
    current: KanbanCardDetail_Serialize,
    card: Partial<KanbanCard_Serialize>,
    changes: KanbanCardChanges_Deserialize,
    extra: Partial<KanbanCardDetail_Serialize> = {},
  ) =>
    apply({ ...current, ...extra, card: { ...current.card, ...card } }, () =>
      commands.trelloUpdateCard(props.account, props.board, current.card.id, changes),
    );

  const withChecklist = (
    current: KanbanCardDetail_Serialize,
    id: string,
    edit: (checklist: KanbanChecklist) => KanbanChecklist,
  ): KanbanCardDetail_Serialize => ({
    ...current,
    checklists: current.checklists.map((checklist) =>
      checklist.id === id ? edit(checklist) : checklist,
    ),
  });

  const archive = async (current: KanbanCardDetail_Serialize) => {
    try {
      await commands.trelloUpdateCard(props.account, props.board, current.card.id, {
        archived: true,
      });
      props.onArchived(current.card.id);
      props.onClose();
    } catch (error) {
      showError(error, t("Couldn't archive the card."));
    }
  };

  const addChecklist = async (current: KanbanCardDetail_Serialize, name: string) => {
    try {
      const checklist = await commands.trelloAddChecklist(
        props.account,
        props.board,
        current.card.id,
        name,
      );
      const now = detail.latest ?? current;
      show({ ...now, checklists: [...now.checklists, checklist] });
    } catch (error) {
      showError(error, t("Couldn't add the checklist."));
    }
  };

  const addItem = async (checklist: string, name: string) => {
    try {
      const item = await commands.trelloAddCheckItem(props.account, props.board, checklist, name);
      const now = detail.latest;
      if (now)
        show(withChecklist(now, checklist, (list) => ({ ...list, items: [...list.items, item] })));
    } catch (error) {
      showError(error, t("Couldn't add the item."));
    }
  };

  const addComment = async (current: KanbanCardDetail_Serialize, text: string) => {
    try {
      const comment = await commands.trelloAddComment(props.account, current.card.id, text);
      const now = detail.latest ?? current;
      mutate({ ...now, comments: [comment, ...now.comments] });
      return true;
    } catch (error) {
      showError(error, t("Couldn't add the comment."));
      return false;
    }
  };

  const columnName = () =>
    props.content.columns.find((column) => column.id === detail.latest?.card.column_id)?.name;

  return (
    <Dialog
      open={props.cardId !== null}
      onOpenChange={(open) => !open && props.onClose()}
      title={t("Card")}
      crumb={columnName()}
      class="max-h-[85vh] max-w-2xl overflow-y-auto p-5"
      actions={
        <Show when={detail.latest}>
          {(current) => (
            <>
              <button
                type="button"
                title={t("Open in Trello")}
                aria-label={t("Open in Trello")}
                onClick={() => openExternal(current().card.url)}
                class={`${iconButton} size-7 border border-border`}
              >
                <ExternalLink size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                title={t("Archive card")}
                aria-label={t("Archive card")}
                onClick={() => void archive(current())}
                class={`${iconButton} size-7 border border-border`}
              >
                <Archive size={14} aria-hidden="true" />
              </button>
            </>
          )}
        </Show>
      }
    >
      <Switch
        fallback={
          <div class="flex justify-center py-10 text-muted">
            <Spinner />
          </div>
        }
      >
        <Match when={loadState(detail, refetch).error}>
          {(message) => <ErrorState message={message()} onRetry={refetch} />}
        </Match>
        <Match when={detail.latest?.card.id === props.cardId && detail.latest}>
          {(current) => (
            <div class="flex flex-col gap-5">
              <CardTitle
                title={current().card.title}
                onSave={(title) => change(current(), { title }, { title })}
              />
              <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                <label class="flex items-center gap-2 text-row text-muted">
                  <Columns3 size={15} aria-hidden="true" />
                  <select
                    aria-label={t("List")}
                    value={current().card.column_id}
                    onChange={(event) => {
                      const column = event.currentTarget.value;
                      change(current(), { column_id: column }, { column_id: column });
                    }}
                    class={`${quietField} flex-none cursor-pointer`}
                  >
                    <For each={props.content.columns}>
                      {(column) => <option value={column.id}>{column.name}</option>}
                    </For>
                  </select>
                </label>
                <label class="flex items-center gap-2 text-row text-muted">
                  <Calendar size={15} aria-hidden="true" />
                  <input
                    type="date"
                    aria-label={t("Due date")}
                    value={dueDay(current().card.due)}
                    onChange={(event) => {
                      const due = dueOn(event.currentTarget.value, current().card.due);
                      change(current(), { due: due || null }, { due });
                    }}
                    class={`${quietField} flex-none`}
                  />
                </label>
                <Show when={current().card.due}>
                  <label class="flex items-center gap-1.5 text-row text-muted">
                    <input
                      type="checkbox"
                      class={checkbox}
                      checked={current().card.due_complete}
                      onChange={(event) => {
                        const complete = event.currentTarget.checked;
                        change(current(), { due_complete: complete }, { due_complete: complete });
                      }}
                    />
                    {t("Complete")}
                  </label>
                </Show>
              </div>

              <Show when={props.content.labels.length > 0}>
                <div class={section}>
                  <h4 class={sectionTitle}>
                    <Tag size={14} aria-hidden="true" />
                    {t("Labels")}
                  </h4>
                  <div class="flex flex-wrap gap-1.5">
                    <For each={props.content.labels}>
                      {(label) => {
                        const on = () =>
                          current().card.labels.some((entry) => entry.id === label.id);
                        return (
                          <button
                            type="button"
                            aria-pressed={on()}
                            aria-label={label.name || label.color || t("Label")}
                            onClick={() => {
                              const labels = on()
                                ? current().card.labels.filter((entry) => entry.id !== label.id)
                                : [...current().card.labels, label];
                              change(
                                current(),
                                { labels },
                                { label_ids: labels.map((entry) => entry.id) },
                              );
                            }}
                            class="rounded-key opacity-50 hover:opacity-80 aria-pressed:opacity-100 aria-pressed:ring-1 aria-pressed:ring-accent"
                          >
                            <Chip color={labelColor(label.color)}>{label.name || " "}</Chip>
                          </button>
                        );
                      }}
                    </For>
                  </div>
                </div>
              </Show>

              <Show when={props.content.members.length > 0}>
                <div class={section}>
                  <h4 class={sectionTitle}>
                    <Users size={14} aria-hidden="true" />
                    {t("Members")}
                  </h4>
                  <div class="flex flex-wrap gap-1.5">
                    <For each={props.content.members}>
                      {(member) => {
                        const on = () =>
                          current().card.members.some((entry) => entry.id === member.id);
                        return (
                          <button
                            type="button"
                            aria-pressed={on()}
                            onClick={() => {
                              const members = on()
                                ? current().card.members.filter((entry) => entry.id !== member.id)
                                : [...current().card.members, member];
                              change(
                                current(),
                                { members },
                                { member_ids: members.map((entry) => entry.id) },
                              );
                            }}
                            class="flex h-7 items-center gap-1.5 rounded-full border border-border pr-2.5 pl-0.5 text-row text-muted hover:bg-hover aria-pressed:border-accent aria-pressed:text-text"
                          >
                            <Avatar name={member.name} src={member.avatar_url} size={22} />
                            {member.name}
                          </button>
                        );
                      }}
                    </For>
                  </div>
                </div>
              </Show>

              <Description
                text={current().description}
                onSave={(description) => change(current(), {}, { description }, { description })}
              />

              <Show when={current().attachments.length > 0}>
                <div class={section}>
                  <h4 class={sectionTitle}>
                    <Paperclip size={14} aria-hidden="true" />
                    {t("Attachments")}
                  </h4>
                  <For each={current().attachments}>
                    {(attachment) => (
                      <button
                        type="button"
                        onClick={() => openExternal(attachment.url)}
                        class="w-fit truncate text-left text-row text-accent hover:underline"
                      >
                        {attachment.name}
                      </button>
                    )}
                  </For>
                </div>
              </Show>

              <Index each={current().checklists}>
                {(checklist) => (
                  <Checklist
                    checklist={checklist()}
                    onToggle={(item, checked) =>
                      void apply(
                        withChecklist(current(), checklist().id, (list) => ({
                          ...list,
                          items: list.items.map((entry) =>
                            entry.id === item ? { ...entry, checked } : entry,
                          ),
                        })),
                        () =>
                          commands.trelloUpdateCheckItem(
                            props.account,
                            props.board,
                            current().card.id,
                            item,
                            null,
                            checked,
                          ),
                      )
                    }
                    onRename={(item, name) =>
                      void apply(
                        withChecklist(current(), checklist().id, (list) => ({
                          ...list,
                          items: list.items.map((entry) =>
                            entry.id === item ? { ...entry, name } : entry,
                          ),
                        })),
                        () =>
                          commands.trelloUpdateCheckItem(
                            props.account,
                            props.board,
                            current().card.id,
                            item,
                            name,
                            null,
                          ),
                      )
                    }
                    onDeleteItem={(item) =>
                      void apply(
                        withChecklist(current(), checklist().id, (list) => ({
                          ...list,
                          items: list.items.filter((entry) => entry.id !== item),
                        })),
                        () =>
                          commands.trelloDeleteCheckItem(
                            props.account,
                            props.board,
                            checklist().id,
                            item,
                          ),
                      )
                    }
                    onAddItem={(name) => void addItem(checklist().id, name)}
                    onDelete={() =>
                      void apply(
                        {
                          ...current(),
                          checklists: current().checklists.filter(
                            (entry) => entry.id !== checklist().id,
                          ),
                        },
                        () =>
                          commands.trelloDeleteChecklist(
                            props.account,
                            props.board,
                            checklist().id,
                          ),
                      )
                    }
                  />
                )}
              </Index>
              <AddField
                label={t("Add a checklist")}
                placeholder={t("Checklist name")}
                initial={t("Checklist")}
                onAdd={(name) => void addChecklist(current(), name)}
              />

              <Comments detail={current()} onAdd={(text) => addComment(current(), text)} />
            </div>
          )}
        </Match>
      </Switch>
    </Dialog>
  );
}

function CardTitle(props: { title: string; onSave: (title: string) => void }): JSX.Element {
  const save = (input: HTMLInputElement) => {
    const title = input.value.trim();
    if (title && title !== props.title) props.onSave(title);
    else input.value = props.title;
  };
  return (
    <input
      {...NO_TEXT_ASSIST}
      aria-label={t("Card title")}
      value={props.title}
      onBlur={(event) => save(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          save(event.currentTarget);
        }
      }}
      class="h-10 w-full rounded-md bg-transparent px-2 text-xl font-semibold tracking-tight text-text hover:bg-hover focus:bg-hover focus:outline-none"
    />
  );
}

function Description(props: {
  text: string;
  onSave: (text: string) => Promise<boolean>;
}): JSX.Element {
  const [editing, setEditing] = createSignal<string | null>(null);
  return (
    <div class={section}>
      <h4 class={sectionTitle}>
        <TextAlignStart size={14} aria-hidden="true" />
        {t("Description")}
        <Show when={editing() === null}>
          <button
            type="button"
            onClick={() => setEditing(props.text)}
            class={`${smallButton} ml-auto`}
          >
            {t("Edit")}
          </button>
        </Show>
      </h4>
      <Show
        when={editing() !== null}
        fallback={
          <Show
            when={props.text.trim()}
            fallback={<p class="px-2 text-row text-muted">{t("No description.")}</p>}
          >
            <div class="px-2">
              <RemoteMarkdown
                text={props.text}
                label={t("Description")}
                site="https://trello.com"
              />
            </div>
          </Show>
        }
      >
        <textarea
          autofocus
          aria-label={t("Description")}
          placeholder={t("Markdown")}
          rows={6}
          value={editing() ?? ""}
          onInput={(event) => setEditing(event.currentTarget.value)}
          // Native, not delegated: the dialog listens for Escape on document, which a delegated handler can't stop.
          on:keydown={(event) => {
            if (event.key === "Escape" && editing() !== props.text) event.stopPropagation();
          }}
          class={`${field} h-auto resize-y py-1.5 font-mono text-mono`}
        />
        <div class="flex justify-end gap-2">
          <button type="button" onClick={() => setEditing(null)} class={secondaryButton}>
            {t("Cancel")}
          </button>
          <button
            type="button"
            onClick={async () => {
              const text = editing() ?? "";
              if (text === props.text || (await props.onSave(text))) setEditing(null);
            }}
            class={primaryButton}
          >
            {t("Save")}
          </button>
        </div>
      </Show>
    </div>
  );
}

function Checklist(props: {
  checklist: KanbanChecklist;
  onToggle: (item: string, checked: boolean) => void;
  onRename: (item: string, name: string) => void;
  onDeleteItem: (item: string) => void;
  onAddItem: (name: string) => void;
  onDelete: () => void;
}): JSX.Element {
  const count = () => checklistCount([props.checklist]);
  return (
    <section aria-label={props.checklist.name} class={section}>
      <h4 class={sectionTitle}>
        <ListChecks size={14} aria-hidden="true" />
        <span class="truncate">{props.checklist.name}</span>
        <Show when={count()}>
          {(shown) => (
            <span class="font-mono text-mono font-normal text-faint tabular-nums">
              {shown()[0]}/{shown()[1]}
            </span>
          )}
        </Show>
        <button
          type="button"
          title={t("Delete checklist")}
          aria-label={t("Delete checklist")}
          onClick={props.onDelete}
          class={`${iconButton} ml-auto size-6`}
        >
          <Trash size={13} aria-hidden="true" />
        </button>
      </h4>
      <ul class="flex flex-col">
        <Index each={props.checklist.items}>
          {(item) => (
            <li class="group/item flex items-center gap-1.5 rounded-key pl-2 hover:bg-hover">
              <input
                type="checkbox"
                class={checkbox}
                aria-label={item().name}
                checked={item().checked}
                onChange={(event) => props.onToggle(item().id, event.currentTarget.checked)}
              />
              <input
                {...NO_TEXT_ASSIST}
                aria-label={t("Item name")}
                value={item().name}
                onBlur={(event) => {
                  const name = event.currentTarget.value.trim();
                  if (name && name !== item().name) props.onRename(item().id, name);
                  else event.currentTarget.value = item().name;
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
                class={quietField}
                classList={{ "text-muted line-through": item().checked }}
              />
              <button
                type="button"
                title={t("Delete item")}
                aria-label={t("Delete item")}
                onClick={() => props.onDeleteItem(item().id)}
                class={`${iconButton} invisible size-6 group-hover/item:visible focus:visible`}
              >
                <Trash size={13} aria-hidden="true" />
              </button>
            </li>
          )}
        </Index>
      </ul>
      <AddField
        label={t("Add an item")}
        placeholder={t("Item name")}
        initial=""
        onAdd={props.onAddItem}
        keepOpen
      />
    </section>
  );
}

/** A button that turns into a field; Enter adds, Escape or an empty blur gives up. */
function AddField(props: {
  label: string;
  placeholder: string;
  initial: string;
  onAdd: (name: string) => void;
  /** Stays open after adding, for the next one. */
  keepOpen?: boolean;
}): JSX.Element {
  const [value, setValue] = createSignal<string | null>(null);
  return (
    <Show
      when={value() !== null}
      fallback={
        <button
          type="button"
          onClick={() => setValue(props.initial)}
          class={`${smallButton} w-fit`}
        >
          {props.label}
        </button>
      }
    >
      <input
        {...NO_TEXT_ASSIST}
        ref={(input) =>
          queueMicrotask(() => {
            input.focus();
            input.select();
          })
        }
        aria-label={props.label}
        placeholder={props.placeholder}
        value={value() ?? ""}
        onInput={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") {
            event.preventDefault();
            setValue(null);
          }
          const name = (value() ?? "").trim();
          if (event.key === "Enter" && name) {
            event.preventDefault();
            props.onAdd(name);
            setValue(props.keepOpen ? "" : null);
          }
        }}
        onBlur={() => {
          if (!(value() ?? "").trim()) setValue(null);
        }}
        class={`${field} w-full`}
      />
    </Show>
  );
}

function Comments(props: {
  detail: KanbanCardDetail_Serialize;
  onAdd: (text: string) => Promise<boolean>;
}): JSX.Element {
  const [text, setText] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const send = async () => {
    const body = text().trim();
    if (!body || sending()) return;
    setSending(true);
    if (await props.onAdd(body)) setText("");
    setSending(false);
  };
  return (
    <div class={section}>
      <h4 class={sectionTitle}>
        <MessageSquare size={14} aria-hidden="true" />
        {t("Comments")}
      </h4>
      <textarea
        aria-label={t("Write a comment")}
        placeholder={t("Write a comment")}
        rows={2}
        value={text()}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void send();
          }
        }}
        class={`${field} h-auto resize-y py-1.5`}
      />
      <button
        type="button"
        disabled={!text().trim() || sending()}
        onClick={() => void send()}
        class={`${primaryButton} w-fit`}
      >
        {t("Comment")}
      </button>
      <ul class="flex flex-col gap-3">
        <For each={props.detail.comments}>
          {(comment) => (
            <li class="flex gap-2.5">
              <Avatar
                name={comment.author?.name ?? "?"}
                src={comment.author?.avatar_url ?? null}
                size={24}
              />
              <div class="flex min-w-0 flex-col gap-0.5">
                <span class="text-meta text-muted">
                  <span class="font-medium text-text">{comment.author?.name ?? t("Someone")}</span>{" "}
                  {new Date(comment.date).toLocaleString()}
                </span>
                <p class="text-row break-words whitespace-pre-wrap text-text select-text">
                  {comment.text}
                </p>
              </div>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}
