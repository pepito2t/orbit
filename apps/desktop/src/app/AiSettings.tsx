import Trash from "lucide-solid/icons/trash";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type ProviderConfig, type Skill } from "../bindings";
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
        showToast("Ce fournisseur ne liste aucun modèle : saisis-le à la main.");
      else if (!config.model && found[0]) update({ model: found[0] });
    } catch (failure) {
      showToast(errorMessage(failure, "Liste des modèles indisponible."), "error");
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
      showToast("Fournisseur enregistré", "success");
    } catch (failure) {
      showToast(errorMessage(failure, "Enregistrement impossible."), "error");
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    try {
      await commands.removeAiProvider(id);
      await refetch();
    } catch (failure) {
      showToast(errorMessage(failure, "Suppression impossible."), "error");
    }
  };

  return (
    <div class="flex flex-col gap-3">
      <div>
        <h3 class="font-medium">Fournisseurs IA</h3>
        <p class="mt-1 text-muted">
          Les agents appellent le fournisseur choisi depuis cet ordinateur ; les clés restent dans
          le trousseau du système. Ce que l'agent lit (docs, tâches, et le mail si tu l'autorises)
          est envoyé à ce fournisseur.
        </p>
      </div>
      <For each={ready(providers)}>
        {(entry) => (
          <div class="flex items-center gap-3 rounded-lg border border-border p-3">
            <div class="min-w-0 flex-1">
              <p class="font-medium">{entry.config.label}</p>
              <p class="truncate text-xs text-muted">
                {entry.config.model} · {entry.config.base_url}
                {entry.config.reads_mail ? " · lit le mail" : ""}
                {entry.config.reads_calendar ? " · lit l'agenda" : ""}
                {entry.has_key ? "" : " · sans clé"}
              </p>
            </div>
            <button type="button" class={smallButton} onClick={() => setForm({ ...entry.config })}>
              Modifier
            </button>
            <button
              type="button"
              aria-label={`Supprimer ${entry.config.label}`}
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
                  + {preset.label}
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
              Nom
              <input
                {...NO_TEXT_ASSIST}
                class={field}
                value={current().label}
                onInput={(event) => update({ label: event.currentTarget.value })}
              />
            </label>
            <label class="flex flex-col gap-1 text-xs text-muted">
              Adresse de l'API
              <input
                {...NO_TEXT_ASSIST}
                class={field}
                value={current().base_url}
                onInput={(event) => update({ base_url: event.currentTarget.value })}
              />
            </label>
            <label class="flex flex-col gap-1 text-xs text-muted">
              <span class="flex items-center justify-between gap-2">
                <span>Clé API {current().id ? "(laisser vide pour garder l'actuelle)" : ""}</span>
                <Show when={keyUrl()}>
                  {(url) => (
                    <button
                      type="button"
                      class="text-accent hover:underline"
                      onClick={() => openExternal(url())}
                    >
                      Créer une clé ↗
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
              <label for="ai-model">Modèle</label>
              <div class="flex gap-2">
                <input
                  {...NO_TEXT_ASSIST}
                  id="ai-model"
                  list="ai-models"
                  class={`${field} min-w-0 flex-1`}
                  placeholder="Charge la liste ou saisis le nom du modèle"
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
                  {loadingModels() ? "Chargement…" : "Charger les modèles"}
                </button>
              </div>
              <Show when={models().length > 0}>
                <span>{models().length} modèles disponibles : choisis dans la liste du champ.</span>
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
                Autoriser la lecture de mes mails
                <span class="block text-xs text-muted">
                  Les mails que l'agent cherche ou lit sont envoyés à ce fournisseur. Sans cette
                  case, l'agent n'a pas d'outil mail.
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
                Autoriser la lecture de mon agenda
                <span class="block text-xs text-muted">
                  Les événements que l'agent consulte sont envoyés à ce fournisseur. Sans cette
                  case, l'agent n'a pas d'outil agenda.
                </span>
              </span>
            </label>
            <div class="flex gap-2">
              <button type="submit" disabled={busy()} class={primaryButton}>
                Enregistrer
              </button>
              <button type="button" class={smallButton} onClick={() => setForm(null)}>
                Annuler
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
      showToast("Consignes enregistrées", "success");
    } catch (failure) {
      showToast(errorMessage(failure, "Enregistrement impossible."), "error");
    }
  };

  return (
    <div class="flex flex-col gap-3">
      <div>
        <h3 class="font-medium">Consignes</h3>
        <p class="mt-1 text-muted">
          Des instructions sauvegardées, ajoutées à un message avec <kbd>/nom</kbd>.
        </p>
      </div>
      <For each={list()}>
        {(skill, index) => (
          <div class="flex flex-col gap-1.5 rounded-lg border border-border p-3">
            <div class="flex gap-2">
              <input
                {...NO_TEXT_ASSIST}
                aria-label="Nom de la consigne"
                placeholder="nom"
                class={`${field} flex-1`}
                value={skill.name}
                onChange={(event) => change(index(), { name: event.currentTarget.value })}
              />
              <button
                type="button"
                aria-label={`Supprimer la consigne ${skill.name}`}
                class={smallButton}
                onClick={() => mutate(list().filter((_, at) => at !== index()))}
              >
                <Trash size={12} />
              </button>
            </div>
            <textarea
              aria-label="Instructions"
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
          + Skill
        </button>
        <button type="button" class={smallButton} onClick={() => void save()}>
          Enregistrer les skills
        </button>
      </div>
    </div>
  );
}
