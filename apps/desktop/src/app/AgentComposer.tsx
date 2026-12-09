import ArrowUp from "lucide-solid/icons/arrow-up";
import FileText from "lucide-solid/icons/file-text";
import Plus from "lucide-solid/icons/plus";
import Square from "lucide-solid/icons/square";
import X from "lucide-solid/icons/x";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import {
  type Block_Serialize,
  commands,
  type DriveFileView,
  type ProviderConfig_Deserialize,
  type Skill,
} from "../bindings";
import { t } from "../i18n";
import { BrandIcon } from "../ui/BrandIcon";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { openApps } from "./AppsSettings";
import { agentFiles, lastProvider, rememberProvider, setAgentFiles } from "./agents";
import { lookOf } from "./ai-presets";
import { displayTitle, ready } from "./blocks";
import { DriveIcon } from "./DriveView";
import { createDebounced, driveKey, driveReference } from "./drive";
import { errorMessage } from "./errors";
import { showToast } from "./state";
import { RowIcon } from "./tasks";

export interface AgentMessage {
  text: string;
  context: string[];
  /** Paths of dropped files whose text goes with the message. */
  files: string[];
  skill: string | null;
  providerId: string | null;
}

interface Picker {
  kind: "block" | "skill";
  query: string;
  index: number;
}

const CLAUDE_CODE_MODELS = ["", "sonnet", "opus", "haiku", "fable"];
const DRIVE_OPTIONS = 5;
const DRIVE_MIN_CHARS = 2;
const DRIVE_DELAY_MS = 300;
const MAX_FIELD_HEIGHT = 240;

const chip =
  "flex h-6 items-center gap-1 rounded-full border border-border px-2 text-xs text-muted aria-pressed:border-accent aria-pressed:text-text";

/**
 * The agent composer. `@` references a block, `/` (at the start) attaches a skill, Enter sends,
 * Shift+Enter is a new line. With `chooseProvider`, the provider is picked here.
 */
export function AgentComposer(props: {
  placeholder: string;
  chooseProvider?: boolean;
  busy?: boolean;
  /** While `busy`, the send button becomes a stop button that calls this. */
  onStop?: () => void;
  /** Also makes the field the pane's focus target. */
  autofocus?: boolean;
  /** Prompts shown under an empty composer; a click puts one in the field. */
  suggestions?: string[];
  /** Shows and sends the files dropped on the agent panel (Chat mode). */
  acceptFiles?: boolean;
  /** Blocks already referenced when the composer opens. */
  initialContext?: Block_Serialize[];
  onSend: (message: AgentMessage) => Promise<boolean>;
}): JSX.Element {
  let field: HTMLTextAreaElement | undefined;
  const [text, setText] = createSignal("");
  const [context, setContext] = createSignal<Block_Serialize[]>(props.initialContext ?? []);
  const [driveContext, setDriveContext] = createSignal<DriveFileView[]>([]);
  const [skill, setSkill] = createSignal<string | null>(null);
  const [picker, setPicker] = createSignal<Picker | null>(null);
  const [providers, { refetch }] = createResource(() =>
    props.chooseProvider ? commands.aiProviders() : [],
  );
  const [listed, setListed] = createSignal<string[]>([]);
  const [providerId, setProviderId] = createSignal<string | null>(lastProvider());
  const provider = () => {
    const known = ready(providers) ?? [];
    return known.find((entry) => entry.config.id === providerId()) ?? known[0];
  };
  const modelChoices = (config: ProviderConfig_Deserialize): string[] => {
    const base = config.kind === "claude_code" ? CLAUDE_CODE_MODELS : listed();
    return base.includes(config.model) ? base : [config.model, ...base];
  };
  const loadModels = async (config: ProviderConfig_Deserialize) => {
    if (config.kind === "claude_code") return;
    try {
      setListed(await commands.aiModels(config, null));
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't load the model list.")), "error");
    }
  };
  const changeModel = async (config: ProviderConfig_Deserialize, model: string) => {
    try {
      await commands.saveAiProvider({ ...config, model }, null);
      await refetch();
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't save.")), "error");
    }
  };
  const [skills] = createResource(() => commands.agentSkills());
  const [found] = createResource(
    () =>
      picker()?.kind === "block" && (picker()?.query.length ?? 0) > 0 ? picker()?.query : false,
    (query) => commands.searchBlocks(query as string, 8),
  );
  // Drive is searched live, across every account with Drive, once the user pauses.
  const driveQuery = createDebounced(() => {
    const open = picker();
    return open?.kind === "block" && open.query.length >= DRIVE_MIN_CHARS ? open.query : "";
  }, DRIVE_DELAY_MS);
  const [driveFound] = createResource(
    () => driveQuery() || false,
    (query) => commands.driveFiles(null, "search", query as string),
  );
  const options = (): {
    id: string;
    label: string;
    block?: Block_Serialize;
    drive?: DriveFileView;
  }[] => {
    const open = picker();
    if (!open) return [];
    if (open.kind === "block") {
      const drive = driveQuery() ? (ready(driveFound)?.files ?? []) : [];
      return [
        ...(ready(found) ?? []).map((block) => ({
          id: block.id,
          label: displayTitle(block),
          block,
        })),
        ...drive.slice(0, DRIVE_OPTIONS).map((file) => ({
          id: driveKey(file),
          label: file.name,
          drive: file,
        })),
      ];
    }
    const query = open.query.toLowerCase();
    return (ready(skills) ?? [])
      .filter((entry: Skill) => entry.name.toLowerCase().includes(query))
      .map((entry) => ({ id: entry.name, label: entry.name }));
  };

  const grow = () => {
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, MAX_FIELD_HEIGHT)}px`;
  };
  const write = (value: string) => {
    setText(value);
    if (field) field.value = value;
    grow();
  };

  const detect = () => {
    if (!field) return;
    const before = field.value.slice(0, field.selectionStart);
    const mention = /(?:^|\s)@([^\s@]*)$/.exec(before);
    const slash = /^\/(\S*)$/.exec(before);
    if (mention) setPicker({ kind: "block", query: mention[1] ?? "", index: 0 });
    else if (slash) setPicker({ kind: "skill", query: slash[1] ?? "", index: 0 });
    else setPicker(null);
  };

  const pick = (index: number) => {
    const open = picker();
    const option = options()[index];
    if (!open || !option || !field) return;
    const caret = field.selectionStart;
    const trigger = open.kind === "block" ? "@" : "/";
    const start = field.value.lastIndexOf(trigger + open.query, caret);
    write(field.value.slice(0, start) + field.value.slice(caret));
    field.setSelectionRange(start, start);
    if (option.block) {
      const block = option.block;
      setContext((current) =>
        current.some((entry) => entry.id === block.id) ? current : [...current, block],
      );
    } else if (option.drive) {
      const file = option.drive;
      setDriveContext((current) =>
        current.some((entry) => driveKey(entry) === option.id) ? current : [...current, file],
      );
    } else setSkill(option.id);
    setPicker(null);
  };

  const send = async () => {
    const message = text().trim();
    if (!message || props.busy) return;
    const chosen = props.chooseProvider ? (provider()?.config.id ?? null) : null;
    if (props.chooseProvider && !chosen) {
      openApps("ai");
      return;
    }
    const sent = await props.onSend({
      text: message,
      context: [...context().map((block) => block.id), ...driveContext().map(driveReference)],
      files: props.acceptFiles ? agentFiles().map((file) => file.path) : [],
      skill: skill(),
      providerId: chosen,
    });
    if (sent) {
      write("");
      setContext([]);
      setDriveContext([]);
      setSkill(null);
      if (props.acceptFiles) setAgentFiles([]);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const open = picker();
    const count = options().length;
    if (open && count > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : count - 1;
        setPicker({ ...open, index: (open.index + step) % count });
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(open.index);
        return;
      }
    }
    if (open && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setPicker(null);
      return;
    }
    // Leaves the field so the app's single keys (g a, c, y/n) work again.
    if (event.key === "Escape") {
      field?.blur();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const providerBar = (): JSX.Element => (
    <Show
      when={(ready(providers) ?? []).length > 0}
      fallback={
        <Show when={providers.state === "ready"}>
          <button
            type="button"
            onClick={() => openApps("ai")}
            class="max-w-full truncate px-1 text-xs text-accent hover:underline"
          >
            {t("Add an AI provider in Settings to get started.")}
          </button>
        </Show>
      }
    >
      <fieldset class="flex min-w-0 items-center gap-1">
        <legend class="sr-only">{t("Provider")}</legend>
        <For each={ready(providers)}>
          {(entry) => {
            const chosen = () => provider()?.config.id === entry.config.id;
            return (
              <button
                type="button"
                aria-pressed={chosen()}
                title={entry.config.label}
                onClick={() => {
                  setProviderId(entry.config.id);
                  setListed([]);
                  rememberProvider(entry.config.id);
                }}
                class={`${chip} shrink-0`}
                classList={{ "px-1.5": !chosen() }}
              >
                <BrandIcon
                  icon={lookOf(entry.config)?.icon}
                  glyph={lookOf(entry.config)?.glyph}
                  name={entry.config.label}
                  color={lookOf(entry.config)?.color ?? "var(--text-muted)"}
                  size={14}
                />
                <span classList={{ "sr-only": !chosen() }}>{entry.config.label}</span>
              </button>
            );
          }}
        </For>
        <Show when={provider()}>
          {(selected) => (
            <select
              aria-label={t("Model")}
              class={`${chip} min-w-0 max-w-40 bg-transparent`}
              value={selected().config.model}
              onFocus={() => void loadModels(selected().config)}
              onChange={(event) => void changeModel(selected().config, event.currentTarget.value)}
            >
              <For each={modelChoices(selected().config)}>
                {(model) => <option value={model}>{model || t("Default")}</option>}
              </For>
            </select>
          )}
        </Show>
        <button
          type="button"
          aria-label={t("Add an AI provider")}
          title={t("Add an AI provider")}
          onClick={() => openApps("ai")}
          class="flex size-6 shrink-0 items-center justify-center rounded-full text-muted hover:bg-elev-2 hover:text-text"
        >
          <Plus size={13} />
        </button>
      </fieldset>
    </Show>
  );

  return (
    <div class="relative flex flex-col gap-2">
      <div class="flex flex-col rounded-2xl border border-border bg-elev-1 shadow-sm focus-within:border-accent">
        <Show when={props.acceptFiles && agentFiles().length > 0}>
          <ul aria-label={t("Files for the agent")} class="flex flex-wrap gap-1.5 px-3 pt-2.5">
            <For each={agentFiles()}>
              {(file) => (
                <li class={chip}>
                  <FileText size={11} />
                  <span class="max-w-40 truncate">{file.name}</span>
                  <button
                    type="button"
                    aria-label={t("Remove {title}", { title: file.name })}
                    onClick={() =>
                      setAgentFiles((current) =>
                        current.filter((entry) => entry.path !== file.path),
                      )
                    }
                  >
                    <X size={11} />
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={context().length > 0 || driveContext().length > 0 || skill()}>
          <div class="flex flex-wrap gap-1.5 px-3 pt-2.5">
            <Show when={skill()}>
              {(name) => (
                <span class={`${chip} border-accent text-text`}>
                  /{name()}
                  <button
                    type="button"
                    aria-label={t("Remove skill {name}", { name: name() })}
                    onClick={() => setSkill(null)}
                  >
                    <X size={11} />
                  </button>
                </span>
              )}
            </Show>
            <For each={context()}>
              {(block) => (
                <span class={chip}>
                  <RowIcon id={block.id} kind={block.kind} size={11} />
                  <span class="max-w-40 truncate">{displayTitle(block)}</span>
                  <button
                    type="button"
                    aria-label={t("Remove {title}", { title: displayTitle(block) })}
                    onClick={() =>
                      setContext((current) => current.filter((entry) => entry.id !== block.id))
                    }
                  >
                    <X size={11} />
                  </button>
                </span>
              )}
            </For>
            <For each={driveContext()}>
              {(file) => (
                <span class={chip}>
                  <DriveIcon mimeType={file.mime_type} size={11} />
                  <span class="max-w-40 truncate">{file.name}</span>
                  <button
                    type="button"
                    aria-label={t("Remove {title}", { title: file.name })}
                    onClick={() =>
                      setDriveContext((current) =>
                        current.filter((entry) => driveKey(entry) !== driveKey(file)),
                      )
                    }
                  >
                    <X size={11} />
                  </button>
                </span>
              )}
            </For>
          </div>
        </Show>
        <textarea
          ref={field}
          {...NO_TEXT_ASSIST}
          aria-label={t("Message to the agent")}
          placeholder={props.placeholder}
          rows={1}
          autofocus={props.autofocus}
          data-autofocus={props.autofocus ? "" : undefined}
          value={text()}
          onInput={(event) => {
            setText(event.currentTarget.value);
            grow();
            detect();
          }}
          onKeyDown={onKeyDown}
          class="block w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm leading-relaxed text-text placeholder:text-muted focus:outline-none"
        />
        <div class="flex items-end gap-2 px-2 pb-2">
          <div class="min-w-0 flex-1">
            <Show when={props.chooseProvider}>{providerBar()}</Show>
          </div>
          <Show
            when={props.busy && props.onStop}
            fallback={
              <button
                type="button"
                aria-label={t("Send")}
                title={t("Send")}
                disabled={!text().trim() || props.busy}
                onClick={() => void send()}
                class="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-accent-contrast disabled:bg-elev-2 disabled:text-muted"
              >
                <ArrowUp size={15} />
              </button>
            }
          >
            <button
              type="button"
              aria-label={t("Stop")}
              title={t("Stop")}
              onClick={() => props.onStop?.()}
              class="flex size-7 shrink-0 items-center justify-center rounded-full bg-text text-bg"
            >
              <Square size={10} fill="currentColor" />
            </button>
          </Show>
        </div>
      </div>
      <Show when={options().length > 0}>
        <div
          role="listbox"
          aria-label={picker()?.kind === "block" ? t("Blocks") : t("Skills")}
          class="absolute bottom-full left-0 z-20 mb-1 w-80 max-w-full overflow-hidden rounded-md border border-border bg-elev-1 py-1 shadow-lg"
        >
          <For each={options()}>
            {(option, index) => (
              <div
                role="option"
                tabIndex={-1}
                aria-selected={index() === picker()?.index}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(index());
                }}
                class="flex cursor-default items-center gap-2 px-2.5 py-1 text-sm aria-selected:bg-elev-2"
              >
                <Show
                  when={option.block}
                  fallback={
                    <Show when={option.drive} fallback={<span class="text-muted">/</span>}>
                      {(file) => <DriveIcon mimeType={file().mime_type} size={12} />}
                    </Show>
                  }
                >
                  {(block) => <RowIcon id={block().id} kind={block().kind} size={12} />}
                </Show>
                <span class="truncate">{option.label}</span>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show
        when={props.suggestions && !text()}
        fallback={
          <p class="truncate text-center text-[11px] text-muted">
            <kbd>@</kbd> {t("references a block or a Drive file")} · <kbd>/</kbd>{" "}
            {t("adds a skill")} · <kbd>⇧↵</kbd> {t("new line")}
          </p>
        }
      >
        <div class="flex flex-wrap justify-center gap-2 pt-2">
          <For each={props.suggestions}>
            {(suggestion) => (
              <button
                type="button"
                onClick={() => {
                  write(suggestion);
                  field?.focus();
                }}
                class="rounded-full border border-border px-3 py-1.5 text-xs text-muted hover:bg-elev-2 hover:text-text"
              >
                {suggestion}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
