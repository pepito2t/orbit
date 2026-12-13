import { Popover } from "@kobalte/core/popover";
import Check from "lucide-solid/icons/check";
import Plus from "lucide-solid/icons/plus";
import TagIcon from "lucide-solid/icons/tag";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type Tag } from "../bindings";
import { fuzzyFilter } from "../command/fuzzy";
import { t } from "../i18n";
import { mutedColor, TAG_COLORS } from "../theme/tag-colors";
import { Chip } from "../ui/Chip";
import { iconButton, NO_TEXT_ASSIST } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";

export function TagPill(props: { tag: Tag }): JSX.Element {
  return <Chip color={props.tag.color}>{props.tag.name}</Chip>;
}

interface TagPickerProps {
  blockId: string;
  selected: Tag[];
  /** Only the icon while no tag is set, as in a toolbar. */
  compact?: boolean;
}

/** Popover to toggle a block's tags and create new ones, shared by every block type. */
export function TagPicker(props: TagPickerProps): JSX.Element {
  const [query, setQuery] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [tags, { refetch }] = createResource(dataVersion, () => commands.listTags());
  const selectedIds = () => new Set(props.selected.map((tag) => tag.id));
  const visible = () => fuzzyFilter(query(), ready(tags) ?? [], (tag) => tag.name);
  const exact = () =>
    (ready(tags) ?? []).some((tag) => tag.name.toLowerCase() === query().trim().toLowerCase());

  const save = async (ids: string[]) => {
    try {
      await commands.setBlockTags(props.blockId, ids);
      notifyDataChanged();
    } catch (failure) {
      console.error("set_block_tags failed", failure);
      setError(t("Couldn't save tags."));
    }
  };

  const toggle = (tag: Tag) => {
    const ids = selectedIds();
    if (ids.has(tag.id)) ids.delete(tag.id);
    else ids.add(tag.id);
    void save([...ids]);
  };

  const create = async () => {
    const name = query().trim();
    if (!name) return;
    const color = TAG_COLORS[(ready(tags)?.length ?? 0) % TAG_COLORS.length] ?? TAG_COLORS[0];
    try {
      const tag = await commands.createTag(name, color);
      setQuery("");
      await refetch();
      await save([...selectedIds(), tag.id]);
    } catch (failure) {
      setError(errorMessage(failure, t("Couldn't create the tag.")));
    }
  };

  return (
    <Popover placement="bottom-start" gutter={6}>
      <Popover.Trigger
        aria-label={props.compact && props.selected.length === 0 ? t("Tags") : undefined}
        title={t("Tags")}
        class={
          props.compact && props.selected.length === 0
            ? `${iconButton} size-7`
            : "flex h-7 items-center gap-1.5 rounded-md px-2 text-muted hover:bg-hover hover:text-text"
        }
      >
        <TagIcon size={props.compact ? 15 : 14} />
        <Show
          when={props.selected.length > 0}
          fallback={props.compact ? null : <span>{t("Tags")}</span>}
        >
          <span class="flex flex-wrap gap-1">
            <For each={props.selected}>{(tag) => <TagPill tag={tag} />}</For>
          </span>
        </Show>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content class="z-50 w-64 rounded-md border border-border bg-elev-1 p-1 shadow-lg data-[expanded]:animate-pop-in">
          <input
            {...NO_TEXT_ASSIST}
            autofocus
            aria-label={t("Search or create a tag")}
            placeholder={t("Search or create…")}
            value={query()}
            onInput={(event) => {
              setQuery(event.currentTarget.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                const first = visible()[0];
                if (first && exact()) toggle(first);
                else void create();
              }
            }}
            class="mb-1 h-8 w-full rounded border border-border bg-bg px-2 text-text placeholder:text-muted focus:border-accent focus:outline-none"
          />
          <ul class="max-h-60 overflow-y-auto">
            <For each={visible()}>
              {(tag) => (
                <li>
                  <button
                    type="button"
                    aria-pressed={selectedIds().has(tag.id)}
                    onClick={() => toggle(tag)}
                    class="flex h-7 w-full items-center gap-2 rounded px-2 text-left hover:bg-hover"
                  >
                    <span
                      class="size-2 rounded-full"
                      style={{ "background-color": mutedColor(tag.color) }}
                    />
                    <span class="flex-1 truncate">{tag.name}</span>
                    <Show when={selectedIds().has(tag.id)}>
                      <Check size={14} class="text-accent" />
                    </Show>
                  </button>
                </li>
              )}
            </For>
          </ul>
          <Show when={query().trim() && !exact()}>
            <button
              type="button"
              onClick={() => void create()}
              class="flex h-7 w-full items-center gap-2 rounded px-2 text-left text-muted hover:bg-hover hover:text-text"
            >
              <Plus size={14} /> {t("Create “{name}”", { name: query().trim() })}
            </button>
          </Show>
          <Show when={error()}>
            <p role="alert" class="px-2 py-1 text-xs text-danger">
              {error()}
            </p>
          </Show>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}
