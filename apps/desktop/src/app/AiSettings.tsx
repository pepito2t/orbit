import Trash from "lucide-solid/icons/trash";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type ProviderConfig, type Skill } from "../bindings";
import { t } from "../i18n";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { AI_PRESETS, type AiPreset, presetOf } from "./ai-presets";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { openExternal } from "./ForgeView";
import { showToast } from "./state";

const field =
  "h-8 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none";
const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text";
const primaryButton =
  "inline-flex h-8 items-center gap-2 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60";

const blank = (preset: AiPreset): ProviderConfig => ({
  id: "",
  label: preset.id === "custom" ? "" : preset.label,
  kind: preset.kind,
  base_url: preset.base_url,
  model: preset.model,
  reads_mail: false,
  reads_calendar: false,
});

/** `preset`: opened from that provider's tile in Apps — its form opens directly. */
export function AiSettings(props: { preset?: string }): JSX.Element {
  return (
    <section class="flex flex-col gap-6">
      <Providers preset={props.preset} />
      <Skills />
    </section>
  );
}

function Providers(props: { preset?: string }): JSX.Element {
  const [providers, { refetch }] = createResource(() => commands.aiProviders());
  const initial = AI_PRESETS.find((preset) => preset.id === props.preset);
  const [form, setForm] = createSignal<ProviderConfig | null>(initial ? blank(initial) : null);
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
  const keyUrl = () => presetOf(form()?.base_url ?? "")?.keyUrl;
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
  const remove = async (id: string) => {
    try {
      await commands.removeAiProvider(id);
      await refetch();
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't delete.")), "error");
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
      <For each={ready(providers)}>
        {(entry) => (
          <div class="flex items-center gap-3 rounded-lg border border-border p-3">
            <div class="min-w-0 flex-1">
              <p class="font-medium">{entry.config.label}</p>
              <p class="truncate text-xs text-muted">
                {entry.config.model} · {entry.config.base_url}
                {entry.config.reads_mail ? ` · ${t("reads mail")}` : ""}
                {entry.config.reads_calendar ? ` · ${t("reads calendar")}` : ""}
                {entry.has_key ? "" : ` · ${t("no key")}`}
              </p>
            </div>
            <button type="button" class={smallButton} onClick={() => setForm({ ...entry.config })}>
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
          <div class="flex flex-wrap gap-1.5">
            <For each={AI_PRESETS}>
              {(preset) => (
                <button
                  type="button"
                  class={smallButton}
                  onClick={() => {
                    setModels([]);
                    setForm(blank(preset));
                  }}
                >
                  + {t(preset.label)}
                </button>
              )}
            </For>
          </div>
        }
      >
        {(current) => (
          <form
            class="flex flex-col gap-2 rounded-lg border border-border p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label class="flex flex-col gap-1 text-xs text-muted">
              {t("Name")}
              <input
                {...NO_TEXT_ASSIST}
                class={field}
                value={current().label}
                onInput={(event) => update({ label: event.currentTarget.value })}
              />
            </label>
            <label class="flex flex-col gap-1 text-xs text-muted">
              {t("API address")}
              <input
                {...NO_TEXT_ASSIST}
                class={field}
                value={current().base_url}
                onInput={(event) => update({ base_url: event.currentTarget.value })}
              />
            </label>
            <label class="flex flex-col gap-1 text-xs text-muted">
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
              />
            </label>
            <div class="flex flex-col gap-1 text-xs text-muted">
              <label for="ai-model">{t("Model")}</label>
              <div class="flex gap-2">
                <input
                  {...NO_TEXT_ASSIST}
                  id="ai-model"
                  list="ai-models"
                  class={`${field} min-w-0 flex-1`}
                  placeholder={t("Load the list or type the model name")}
                  value={current().model}
                  onInput={(event) => update({ model: event.currentTarget.value })}
                />
                <datalist id="ai-models">
                  <For each={models()}>{(model) => <option value={model} />}</For>
                </datalist>
                <button
                  type="button"
                  class={smallButton}
                  disabled={loadingModels()}
                  onClick={() => void loadModels()}
                >
                  {loadingModels() ? t("Loading…") : t("Load models")}
                </button>
              </div>
              <Show when={models().length > 0}>
                <span>
                  {t("{count} models available: pick one from the field's list.", {
                    count: models().length,
                  })}
                </span>
              </Show>
            </div>
            <label class="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                class="mt-1"
                checked={current().reads_mail}
                onChange={(event) => update({ reads_mail: event.currentTarget.checked })}
              />
              <span>
                {t("Allow reading my mail")}
                <span class="block text-xs text-muted">
                  {t(
                    "Mail the agent searches or reads is sent to this provider. Without this box, the agent has no mail tool.",
                  )}
                </span>
              </span>
            </label>
            <label class="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                class="mt-1"
                checked={current().reads_calendar ?? false}
                onChange={(event) => update({ reads_calendar: event.currentTarget.checked })}
              />
              <span>
                {t("Allow reading my calendar")}
                <span class="block text-xs text-muted">
                  {t(
                    "Events the agent looks at are sent to this provider. Without this box, the agent has no calendar tool.",
                  )}
                </span>
              </span>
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
          <div class="flex flex-col gap-1.5 rounded-lg border border-border p-3">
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
              class="rounded-md border border-border bg-bg p-2 text-sm focus:border-accent focus:outline-none"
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
