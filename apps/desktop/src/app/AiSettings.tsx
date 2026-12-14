import Trash from "lucide-solid/icons/trash";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type ProviderConfig, type Skill } from "../bindings";
import { t } from "../i18n";
import { BrandIcon } from "../ui/BrandIcon";
import { field, NO_TEXT_ASSIST, smallButton, switchInput } from "../ui/inputs";
import { rememberProvider } from "./agents";
import { AI_PRESETS, type AiPreset, CLAUDE_CODE, lookOf, presetOf } from "./ai-presets";
import { ready } from "./blocks";
import { AGENT_NAMES } from "./code";
import { errorMessage } from "./errors";
import { GuideLauncher } from "./Guide";
import { openExternal } from "./links";
import { checkLocalServer, type LocalServer } from "./local-server";
import { showToast } from "./state";

const primaryButton =
  "inline-flex h-8 items-center gap-2 rounded-key bg-accent px-3 text-accent-contrast disabled:opacity-60";

const blank = (preset: AiPreset): ProviderConfig => ({
  id: "",
  label: preset.id === "custom" ? "" : preset.label,
  kind: preset.kind,
  base_url: preset.base_url,
  model: preset.model,
  reads_mail: false,
  reads_calendar: false,
  reads_messages: false,
});

interface Detected {
  preset: AiPreset;
  config: ProviderConfig;
  detail: string;
}

/** What already works on this computer: an installed Claude Code, a running local model server. */
async function detectAssistants(): Promise<Detected[]> {
  const local = AI_PRESETS.filter((preset) => !preset.needsKey);
  const [agents, servers] = await Promise.all([
    commands.codeAgents().catch(() => null),
    Promise.all(local.map((preset) => checkLocalServer(blank(preset)))),
  ]);
  const found: Detected[] = [];
  if ((agents ?? []).some((entry) => entry.agent === "claude" && entry.path)) {
    found.push({
      preset: CLAUDE_CODE,
      config: blank(CLAUDE_CODE),
      detail: t("Detected · uses your Claude account"),
    });
  }
  local.forEach((preset, index) => {
    const server = servers[index];
    const [model] = server?.running ? server.models : [];
    if (model) {
      found.push({
        preset,
        config: { ...blank(preset), model },
        detail: t("Running on this computer · {count} models", {
          count: server?.running ? server.models.length : 0,
        }),
      });
    }
  });
  return found;
}

/** `preset`: opened from that provider's tile in Apps — its form opens directly. */
export function AiSettings(props: { preset?: string }): JSX.Element {
  return (
    <section class="flex flex-col gap-6">
      <Providers preset={props.preset} />
      <Skills />
      <CodingAgents />
    </section>
  );
}

function Providers(props: { preset?: string }): JSX.Element {
  const [providers, { refetch }] = createResource(() => commands.aiProviders());
  const [detected] = createResource(detectAssistants);
  const notAdded = () =>
    (ready(detected) ?? []).filter(
      (entry) =>
        !(ready(providers) ?? []).some((saved) => lookOf(saved.config)?.id === entry.preset.id),
    );
  const initial = AI_PRESETS.find((preset) => preset.id === props.preset);
  const [form, setForm] = createSignal<ProviderConfig | null>(null);
  const [local, setLocal] = createSignal<LocalServer | "checking" | null>(null);
  const [key, setKey] = createSignal("");
  const [models, setModels] = createSignal<string[]>([]);
  const [loadingModels, setLoadingModels] = createSignal(false);
  const loadModels = async () => {
    const config = form();
    if (!config) return;
    setLoadingModels(true);
    try {
      const found = await commands.aiModels(config, key() || null);
      setModels(found);
      if (found.length === 0)
        showToast(t("This provider doesn't list any models: type the name in."));
      else if (!config.model && found[0]) update({ model: found[0] });
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't load the model list.")), "error");
    } finally {
      setLoadingModels(false);
    }
  };
  const localPreset = () => {
    const preset = presetOf(form()?.base_url ?? "");
    return preset && !preset.needsKey ? preset : undefined;
  };
  const checkLocal = async () => {
    const config = form();
    if (!config) return;
    setLocal("checking");
    const result = await checkLocalServer(config);
    setLocal(result);
    if (!result.running) return;
    setModels(result.models);
    const [first] = result.models;
    if (!config.model && first) update({ model: first });
  };
  const openForm = (config: ProviderConfig) => {
    setModels([]);
    setKey("");
    setLocal(null);
    setForm(config);
    if (localPreset()) void checkLocal();
  };
  const keyUrl = () => presetOf(form()?.base_url ?? "")?.keyUrl;
  const viaCli = () => form()?.kind === "claude_code";
  const [busy, setBusy] = createSignal(false);
  const update = (change: Partial<ProviderConfig>) =>
    setForm((current) => (current ? { ...current, ...change } : current));

  const save = async () => {
    const config = form();
    if (!config) return;
    setBusy(true);
    try {
      await commands.saveAiProvider(config, key() || null);
      setForm(null);
      setKey("");
      await refetch();
      showToast(t("Provider saved"), "success");
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't save.")), "error");
    } finally {
      setBusy(false);
    }
  };
  if (initial) openForm(blank(initial));
  const remove = async (id: string) => {
    try {
      await commands.removeAiProvider(id);
      await refetch();
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't delete.")), "error");
    }
  };
  const use = async (config: ProviderConfig) => {
    try {
      const saved = await commands.saveAiProvider(config, null);
      rememberProvider(saved.id);
      await refetch();
      showToast(t("{name} is now your assistant", { name: saved.label }), "success");
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't save.")), "error");
    }
  };

  return (
    <div class="flex flex-col gap-3">
      <div>
        <h3 class="font-medium">{t("AI providers")}</h3>
        <p class="mt-1 text-muted">
          {t(
            "Agents call the chosen provider from this computer; keys stay in the system keychain. What the agent reads (docs, tasks, and mail if you allow it) is sent to that provider.",
          )}
        </p>
      </div>
      <Show when={notAdded().length > 0}>
        <section aria-label={t("Ready on this computer")} class="flex flex-col gap-2">
          <h4 class="text-meta text-muted">{t("Ready on this computer")}</h4>
          <For each={notAdded()}>
            {(entry) => (
              <div class="flex items-center gap-3 rounded-card border border-border bg-elev-2 p-3">
                <BrandIcon
                  icon={entry.preset.icon}
                  glyph={entry.preset.glyph}
                  name={entry.preset.label}
                  color={entry.preset.color}
                />
                <div class="min-w-0 flex-1">
                  <p class="font-medium">{t(entry.preset.label)}</p>
                  <p class="truncate text-meta text-muted">{entry.detail}</p>
                </div>
                <button
                  type="button"
                  class={primaryButton}
                  aria-label={t("Use {name}", { name: t(entry.preset.label) })}
                  onClick={() => void use(entry.config)}
                >
                  {t("Use")}
                </button>
              </div>
            )}
          </For>
        </section>
      </Show>
      <For each={ready(providers)}>
        {(entry) => (
          <div class="flex items-center gap-3 rounded-card border border-border bg-elev-2 p-3">
            <BrandIcon
              icon={lookOf(entry.config)?.icon}
              glyph={lookOf(entry.config)?.glyph}
              name={entry.config.label}
              color={lookOf(entry.config)?.color ?? "var(--text-muted)"}
            />
            <div class="min-w-0 flex-1">
              <p class="font-medium">{entry.config.label}</p>
              <p class="truncate text-meta text-muted">
                {entry.config.kind === "claude_code"
                  ? [t("Uses your Claude account"), entry.config.model].filter(Boolean).join(" · ")
                  : `${entry.config.model} · ${entry.config.base_url}`}
                {entry.config.reads_mail ? ` · ${t("reads mail")}` : ""}
                {entry.config.reads_calendar ? ` · ${t("reads calendar")}` : ""}
                {entry.config.reads_messages ? ` · ${t("reads messages")}` : ""}
                {entry.has_key || lookOf(entry.config)?.needsKey === false
                  ? ""
                  : ` · ${t("no key")}`}
              </p>
            </div>
            <button type="button" class={smallButton} onClick={() => openForm({ ...entry.config })}>
              {t("Edit")}
            </button>
            <button
              type="button"
              aria-label={t("Delete {name}", { name: entry.config.label })}
              class={smallButton}
              onClick={() => void remove(entry.config.id)}
            >
              <Trash size={12} />
            </button>
          </div>
        )}
      </For>
      <Show
        when={form()}
        fallback={
          <details class="flex flex-col gap-2">
            <summary class="cursor-pointer text-meta text-muted">
              {t("Advanced: providers with an API key")}
            </summary>
            <div class="mt-2">
              <GuideLauncher id="ai" />
            </div>
            <div class="mt-2 flex flex-wrap gap-1.5">
              <For each={AI_PRESETS}>
                {(preset) => (
                  <button type="button" class={smallButton} onClick={() => openForm(blank(preset))}>
                    <BrandIcon
                      icon={preset.icon}
                      glyph={preset.glyph}
                      name={preset.label}
                      color={preset.color}
                      size={16}
                    />
                    {t(preset.label)}
                  </button>
                )}
              </For>
            </div>
          </details>
        }
      >
        {(current) => (
          <form
            class="flex flex-col gap-2 rounded-card border border-border bg-elev-2 p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <details
              open={!presetOf(current().base_url)}
              class="flex flex-col gap-2"
              classList={{ hidden: viaCli() }}
            >
              <summary class="cursor-pointer text-meta text-muted">{t("Name and address")}</summary>
              <label class="flex flex-col gap-1 text-meta text-muted">
                {t("Name")}
                <input
                  {...NO_TEXT_ASSIST}
                  class={field}
                  value={current().label}
                  onInput={(event) => update({ label: event.currentTarget.value })}
                />
              </label>
              <label class="flex flex-col gap-1 text-meta text-muted">
                {t("API address")}
                <input
                  {...NO_TEXT_ASSIST}
                  class={field}
                  value={current().base_url}
                  onInput={(event) => update({ base_url: event.currentTarget.value })}
                />
              </label>
            </details>
            <label
              class="flex flex-col gap-1 text-meta text-muted"
              classList={{ hidden: localPreset() !== undefined || viaCli() }}
            >
              <span class="flex items-center justify-between gap-2">
                <span>
                  {t("API key")}
                  {current().id ? ` ${t("(leave empty to keep the current one)")}` : ""}
                </span>
                <Show when={keyUrl()}>
                  {(url) => (
                    <button
                      type="button"
                      class="text-accent hover:underline"
                      onClick={() => openExternal(url())}
                    >
                      {t("Create a key ↗")}
                    </button>
                  )}
                </Show>
              </span>
              <input
                {...NO_TEXT_ASSIST}
                type="password"
                class={field}
                value={key()}
                onInput={(event) => setKey(event.currentTarget.value)}
                onChange={() => {
                  if (key() && models().length === 0) void loadModels();
                }}
              />
            </label>
            <div class="flex flex-col gap-1 text-meta text-muted">
              <label for="ai-model">{t("Model")}</label>
              <div class="flex gap-2">
                <input
                  {...NO_TEXT_ASSIST}
                  id="ai-model"
                  list="ai-models"
                  class={`${field} min-w-0 flex-1`}
                  placeholder={
                    viaCli()
                      ? t("Claude Code's own choice, or sonnet, opus…")
                      : t("Load the list or type the model name")
                  }
                  value={current().model}
                  onInput={(event) => update({ model: event.currentTarget.value })}
                />
                <datalist id="ai-models">
                  <For each={models()}>{(model) => <option value={model} />}</For>
                </datalist>
                <Show when={!localPreset() && !viaCli()}>
                  <button
                    type="button"
                    class={smallButton}
                    disabled={loadingModels()}
                    onClick={() => void loadModels()}
                  >
                    {loadingModels() ? t("Loading…") : t("Load models")}
                  </button>
                </Show>
              </div>
              <Show when={localPreset()}>
                {(preset) => (
                  <div class="flex items-center gap-2" role="status">
                    <Show
                      when={(() => {
                        const status = local();
                        return typeof status === "object" && status !== null ? status : undefined;
                      })()}
                      fallback={<span>{t("Checking…")}</span>}
                    >
                      {(status) => (
                        <>
                          <span>
                            {status().running
                              ? t("Running · {count} models", { count: models().length })
                              : t(preset().hint ?? "Not running")}
                          </span>
                          <Show when={!status().running}>
                            <button
                              type="button"
                              class={smallButton}
                              onClick={() => void checkLocal()}
                            >
                              {t("Retry")}
                            </button>
                          </Show>
                        </>
                      )}
                    </Show>
                  </div>
                )}
              </Show>
              <Show when={models().length > 0 && !localPreset()}>
                <span>
                  {t("{count} models available: pick one from the field's list.", {
                    count: models().length,
                  })}
                </span>
              </Show>
            </div>
            <label class="flex items-start justify-between gap-3 text-row">
              <span>
                {t("Allow reading my mail")}
                <span class="block text-meta text-muted">
                  {t(
                    "Mail the agent searches or reads is sent to this provider. Without this box, the agent has no mail tool.",
                  )}
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={current().reads_mail}
                checked={current().reads_mail}
                onChange={(event) => update({ reads_mail: event.currentTarget.checked })}
                class={switchInput}
              />
            </label>
            <label class="flex items-start justify-between gap-3 text-row">
              <span>
                {t("Allow reading my calendar")}
                <span class="block text-meta text-muted">
                  {t(
                    "Events the agent looks at are sent to this provider. Without this box, the agent has no calendar tool.",
                  )}
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={current().reads_calendar ?? false}
                checked={current().reads_calendar ?? false}
                onChange={(event) => update({ reads_calendar: event.currentTarget.checked })}
                class={switchInput}
              />
            </label>
            <label class="flex items-start justify-between gap-3 text-row">
              <span>
                {t("Allow reading my WhatsApp and Telegram messages")}
                <span class="block text-meta text-muted">
                  {t(
                    "Messages the agent lists or reads are sent to this provider. Without this box, the agent has no messages tool.",
                  )}
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={current().reads_messages ?? false}
                checked={current().reads_messages ?? false}
                onChange={(event) => update({ reads_messages: event.currentTarget.checked })}
                class={switchInput}
              />
            </label>
            <div class="flex gap-2">
              <button type="submit" disabled={busy()} class={primaryButton}>
                {t("Save")}
              </button>
              <button type="button" class={smallButton} onClick={() => setForm(null)}>
                {t("Cancel")}
              </button>
            </div>
          </form>
        )}
      </Show>
    </div>
  );
}

function Skills(): JSX.Element {
  const [skills, { mutate }] = createResource(() => commands.agentSkills());
  const list = () => ready(skills) ?? [];
  const change = (index: number, update: Partial<Skill>) =>
    mutate(list().map((skill, at) => (at === index ? { ...skill, ...update } : skill)));
  const save = async () => {
    try {
      await commands.saveAgentSkills(list());
      showToast(t("Skills saved"), "success");
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't save.")), "error");
    }
  };

  return (
    <div class="flex flex-col gap-3">
      <div>
        <h3 class="font-medium">{t("Skills")}</h3>
        <p class="mt-1 text-muted">
          {t("Saved instructions, added to a message with")} <kbd>/name</kbd>.
        </p>
      </div>
      <For each={list()}>
        {(skill, index) => (
          <div class="flex flex-col gap-1.5 rounded-card border border-border bg-elev-2 p-3">
            <div class="flex gap-2">
              <input
                {...NO_TEXT_ASSIST}
                aria-label={t("Skill name")}
                placeholder={t("name")}
                class={`${field} flex-1`}
                value={skill.name}
                onChange={(event) => change(index(), { name: event.currentTarget.value })}
              />
              <button
                type="button"
                aria-label={t("Delete skill {name}", { name: skill.name })}
                class={smallButton}
                onClick={() => mutate(list().filter((_, at) => at !== index()))}
              >
                <Trash size={12} />
              </button>
            </div>
            <textarea
              aria-label={t("Instructions")}
              rows={3}
              class="rounded-key border border-border-strong bg-elev-2 p-2 text-row focus:border-accent focus:outline-none"
              value={skill.instructions}
              onChange={(event) => change(index(), { instructions: event.currentTarget.value })}
            />
          </div>
        )}
      </For>
      <div class="flex gap-2">
        <button
          type="button"
          class={smallButton}
          onClick={() => mutate([...list(), { name: "", instructions: "" }])}
        >
          {t("+ Skill")}
        </button>
        <button type="button" class={smallButton} onClick={() => void save()}>
          {t("Save skills")}
        </button>
      </div>
    </div>
  );
}

/** The coding-agent CLIs Code mode can run: found automatically, or a path given here. */
function CodingAgents(): JSX.Element {
  const [agents, { refetch }] = createResource(() => commands.codeAgents());
  const save = async (change: () => Promise<boolean | null>) => {
    try {
      if ((await change()) === false) return;
      await refetch();
      showToast(t("Saved"), "success");
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't save.")), "error");
    }
  };

  return (
    <div class="flex flex-col gap-3">
      <div>
        <h3 class="font-medium">{t("Coding agents")}</h3>
        <p class="mt-1 text-muted">
          {t(
            "Code mode runs these programs with your own sign-in. Orbit looks for them in the usual places; choose the program if yours is elsewhere.",
          )}
        </p>
      </div>
      <For each={ready(agents)}>
        {(entry) => (
          <div class="flex flex-col gap-1.5 rounded-card border border-border bg-elev-2 p-3">
            <div class="flex items-center gap-2">
              <span class="flex-1 font-medium">{AGENT_NAMES[entry.agent]}</span>
              <span class="truncate text-meta text-muted" title={entry.path ?? undefined}>
                {entry.path ?? t("Not found")}
              </span>
            </div>
            <div class="flex gap-2">
              <button
                type="button"
                aria-label={t("Choose the program for {name}", { name: AGENT_NAMES[entry.agent] })}
                class={smallButton}
                onClick={() => void save(() => commands.chooseCodeAgentPath(entry.agent))}
              >
                {t("Choose…")}
              </button>
              <Show when={entry.custom}>
                <button
                  type="button"
                  class={smallButton}
                  onClick={() => void save(() => commands.clearCodeAgentPath(entry.agent))}
                >
                  {t("Automatic")}
                </button>
              </Show>
            </div>
          </div>
        )}
      </For>
    </div>
  );
}
