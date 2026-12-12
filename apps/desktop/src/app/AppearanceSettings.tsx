import Check from "lucide-solid/icons/check";
import CircleCheck from "lucide-solid/icons/circle-check";
import FileCog from "lucide-solid/icons/file-cog";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import { createSignal, For, type JSX, Show } from "solid-js";
import blackAppIcon from "../../src-tauri/icons/app/black.png";
import whiteAppIcon from "../../src-tauri/icons/app/white.png";
import { type LanguageChoice, languageChoice, setLanguage, t } from "../i18n";
import { openSettingsFile } from "../settings/settings-file";
import {
  ACCENTS,
  APP_ICONS,
  type AppearanceSnapshot,
  type AppIcon,
  accent,
  appIcon,
  applyPreset,
  codeFont,
  density,
  glass,
  glassAvailable,
  interfaceFont,
  isCustomized,
  layoutMode,
  motion,
  PRESET_PARTS,
  PRESETS,
  type Preset,
  preset,
  resetAppearance,
  restoreAppearance,
  setAccent,
  setAppIcon,
  setCodeFont,
  setDensity,
  setGlass,
  setInterfaceFont,
  setLayoutMode,
  setMotion,
  setTextSize,
  setTrayIcon,
  TEXT_SIZES,
  textSize,
  trayIcon,
} from "../theme/appearance";
import { applyTheme, type Theme, theme, themePreference } from "../theme/theme";
import { smallButton } from "../ui/inputs";

const PRESET_NAMES: Record<Preset, string> = {
  orbit: "Orbit",
  harbor: "Harbor",
  dune: "Dune",
  fern: "Fern",
  bloom: "Bloom",
  ink: "Ink",
};

const ACCENT_NAMES: Record<(typeof ACCENTS)[number], string> = {
  slate: "Slate",
  blue: "Blue",
  teal: "Teal",
  green: "Green",
  amber: "Amber",
  orange: "Orange",
  pink: "Pink",
  graphite: "Graphite",
};

export const APP_ICON_IMAGES: Record<AppIcon, string> = {
  black: blackAppIcon,
  white: whiteAppIcon,
};

const APP_ICON_NAMES: Record<AppIcon, string> = {
  black: "Black",
  white: "White",
};

/** A segmented control: a sunken track, the pressed choice raised on paper. */
const segmentTrack = "flex w-fit flex-wrap gap-0.5 rounded-tile bg-hover p-0.5";
const segmentStates =
  "rounded-key text-row text-muted hover:text-text aria-pressed:bg-elev-2 aria-pressed:text-text aria-pressed:shadow-card aria-pressed:ring-1 aria-pressed:ring-border-strong disabled:opacity-50";
const segment = `h-7 px-3 ${segmentStates}`;

interface Option<T> {
  value: T;
  label: string;
}

/** A row of buttons, one pressed: the settings' segmented control. */
export function Choice<T extends string>(props: {
  legend: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}): JSX.Element {
  return (
    <fieldset class={segmentTrack} disabled={props.disabled}>
      <legend class="sr-only">{props.legend}</legend>
      <For each={props.options}>
        {(option) => (
          <button
            type="button"
            aria-pressed={props.value === option.value}
            onClick={() => props.onChange(option.value)}
            class={segment}
          >
            {option.label}
          </button>
        )}
      </For>
    </fieldset>
  );
}

function Setting(props: { title: string; hint?: string; children: JSX.Element }): JSX.Element {
  return (
    <div class="flex flex-col gap-2">
      <h4 class="text-meta font-medium text-muted">{props.title}</h4>
      {props.children}
      <Show when={props.hint}>
        <p class="text-meta text-muted">{props.hint}</p>
      </Show>
    </div>
  );
}

function Section(props: { title: string; children: JSX.Element }): JSX.Element {
  return (
    <section class="flex flex-col gap-3">
      <h3 class="text-row font-semibold text-text">{props.title}</h3>
      {props.children}
    </section>
  );
}

/** A tiny window in a theme's own colours: the card carries the same attributes as <html>. */
function MiniWindow(props: { mode: Theme; preset: Preset }): JSX.Element {
  return (
    <div
      data-theme={props.mode}
      data-palette={props.preset}
      data-accent={PRESET_PARTS[props.preset].accent}
      class="flex h-12 flex-1 overflow-hidden rounded-key border border-border bg-elev-1"
    >
      <div class="m-1 ml-3 flex flex-1 flex-col gap-1 rounded bg-bg p-1.5">
        <span class="h-1 w-3/4 rounded-full bg-text/70" />
        <span class="h-1 w-1/2 rounded-full bg-muted/60" />
        <span class="mt-auto h-1.5 w-5 rounded-full bg-accent" />
      </div>
    </div>
  );
}

function ThemeCards(): JSX.Element {
  return (
    <fieldset class="grid grid-cols-3 gap-2">
      <legend class="sr-only">{t("Theme")}</legend>
      <For each={PRESETS}>
        {(option) => (
          <button
            type="button"
            aria-pressed={preset() === option && !isCustomized()}
            onClick={() => applyPreset(option)}
            class="flex flex-col gap-2 rounded-tile border border-border bg-elev-2 p-2 text-left text-muted hover:bg-hover hover:text-text aria-pressed:border-accent aria-pressed:text-text aria-pressed:ring-[0.5px] aria-pressed:ring-accent"
            classList={{ "border-dashed": preset() === option && isCustomized() }}
          >
            <span class="flex gap-1.5" aria-hidden="true">
              <MiniWindow mode="dark" preset={option} />
              <MiniWindow mode="light" preset={option} />
            </span>
            <span class="flex items-center justify-between px-0.5 text-row">
              {PRESET_NAMES[option]}
              <Show when={preset() === option}>
                <CircleCheck size={14} class="text-accent" aria-hidden="true" />
              </Show>
            </span>
          </button>
        )}
      </For>
    </fieldset>
  );
}

function AccentSwatches(): JSX.Element {
  return (
    <fieldset class="flex flex-wrap items-center gap-3 p-1">
      <legend class="sr-only">{t("Accent color")}</legend>
      <For each={ACCENTS}>
        {(option) => (
          <button
            type="button"
            data-theme={theme()}
            data-accent={option}
            aria-pressed={accent() === option}
            aria-label={t(ACCENT_NAMES[option])}
            title={t(ACCENT_NAMES[option])}
            onClick={() => setAccent(option)}
            class="flex size-9 items-center justify-center rounded-full bg-accent text-accent-contrast ring-offset-2 ring-offset-bg aria-pressed:ring-[1.5px] aria-pressed:ring-text"
          >
            <Show when={accent() === option}>
              <Check size={15} aria-hidden="true" />
            </Show>
          </button>
        )}
      </For>
      <span class="text-meta text-muted">{t(ACCENT_NAMES[accent()])}</span>
    </fieldset>
  );
}

/** Two panes in Orbit's flush layout or floating as cards. */
function LayoutPreview(props: { airy: boolean }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      class="flex h-6 w-10 overflow-hidden rounded border border-border bg-elev-2"
      classList={{ "gap-0.5 p-0.5": props.airy, "divide-x divide-border": !props.airy }}
    >
      <span class="flex-1 bg-bg" classList={{ "rounded-sm": props.airy }} />
      <span class="flex-1 bg-bg" classList={{ "rounded-sm": props.airy }} />
    </span>
  );
}

function AppIconPicker(): JSX.Element {
  return (
    <fieldset class="flex flex-wrap gap-2">
      <legend class="sr-only">{t("App icon")}</legend>
      <For each={APP_ICONS}>
        {(icon) => (
          <button
            type="button"
            aria-pressed={appIcon() === icon}
            onClick={() => setAppIcon(icon)}
            class="flex w-18 flex-col items-center gap-1.5 rounded-tile border border-border bg-elev-2 p-2 text-meta text-muted hover:bg-hover aria-pressed:border-accent aria-pressed:text-text aria-pressed:ring-[0.5px] aria-pressed:ring-accent"
          >
            <img src={APP_ICON_IMAGES[icon]} alt="" class="size-10" />
            {t(APP_ICON_NAMES[icon])}
          </button>
        )}
      </For>
    </fieldset>
  );
}

const MODES = [
  { value: "system", label: "System" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
] as const;

const LANGUAGES: Option<LanguageChoice>[] = [
  { value: "system", label: "Automatic" },
  { value: "en", label: "English" },
  { value: "fr", label: "Français" },
];

const translated = <T extends string>(options: readonly Option<T>[]): Option<T>[] =>
  options.map((option) => ({ ...option, label: t(option.label) }));

export function AppearanceSettings(): JSX.Element {
  const [undo, setUndo] = createSignal<AppearanceSnapshot | null>(null);

  return (
    <div class="flex max-w-[36rem] flex-col gap-6">
      <Section title={t("Theme")}>
        <Show when={isCustomized()}>
          <p class="text-meta text-muted">
            {t("Custom (based on {theme})", { theme: PRESET_NAMES[preset()] })}
          </p>
        </Show>
        <ThemeCards />
        <Setting title={t("Mode")} hint={t("“System” follows your OS light / dark setting.")}>
          <Choice
            legend={t("Mode")}
            options={translated(MODES)}
            value={themePreference()}
            onChange={applyTheme}
          />
        </Setting>
        <Setting title={t("Accent color")}>
          <AccentSwatches />
        </Setting>
      </Section>

      <Section title={t("Text")}>
        <Setting title={t("Text size")}>
          <div class="flex flex-wrap items-center gap-3">
            <Choice
              legend={t("Text size")}
              options={TEXT_SIZES.map((size) => ({ value: size, label: size }))}
              value={textSize()}
              onChange={setTextSize}
            />
          </div>
        </Setting>
        <Setting title={t("Interface font")}>
          <Choice
            legend={t("Interface font")}
            options={[
              { value: "geist", label: "Geist" },
              { value: "system", label: t("System font") },
            ]}
            value={interfaceFont()}
            onChange={setInterfaceFont}
          />
        </Setting>
        <Setting title={t("Code font")}>
          <Choice
            legend={t("Code font")}
            options={[
              { value: "geist", label: "Geist Mono" },
              { value: "system", label: t("System monospace") },
            ]}
            value={codeFont()}
            onChange={setCodeFont}
          />
        </Setting>
      </Section>

      <Section title={t("Layout")}>
        <Setting
          title={t("Panes")}
          hint={t("Airy floats each split as a card with space around it.")}
        >
          <fieldset class={segmentTrack}>
            <legend class="sr-only">{t("Panes")}</legend>
            <For each={["airy", "compact"] as const}>
              {(option) => (
                <button
                  type="button"
                  aria-pressed={layoutMode() === option}
                  onClick={() => setLayoutMode(option)}
                  class={`${segmentStates} inline-flex h-9 items-center gap-2 pr-3 pl-1.5`}
                >
                  <LayoutPreview airy={option === "airy"} />
                  {option === "airy" ? t("Airy") : t("Compact")}
                </button>
              )}
            </For>
          </fieldset>
        </Setting>
        <Setting title={t("Density")}>
          <Choice
            legend={t("Density")}
            options={translated([
              { value: "compact", label: "Compact" },
              { value: "comfortable", label: "Comfortable" },
              { value: "spacious", label: "Spacious" },
            ] as const)}
            value={density()}
            onChange={setDensity}
          />
        </Setting>
        <Setting
          title={t("Glass")}
          hint={
            glassAvailable()
              ? t("The desktop shows through, blurred, behind the sidebar and title bar.")
              : t("Not available on this system.")
          }
        >
          <Choice
            legend={t("Glass")}
            options={translated([
              { value: "off", label: "Off" },
              { value: "on", label: "On" },
            ] as const)}
            value={glass()}
            onChange={setGlass}
            disabled={!glassAvailable()}
          />
        </Setting>
        <Setting title={t("Motion")}>
          <Choice
            legend={t("Motion")}
            options={translated([
              { value: "system", label: "Follow system" },
              { value: "reduce", label: "Reduce animations" },
            ] as const)}
            value={motion()}
            onChange={setMotion}
          />
        </Setting>
      </Section>

      <Section title={t("App icon")}>
        <Setting
          title={t("App icon")}
          hint={t(
            "In the Dock and the app switcher while Orbit runs; the window icon on Windows and Linux.",
          )}
        >
          <AppIconPicker />
        </Setting>
      </Section>

      <Section title={t("Menu bar")}>
        <Setting
          title={t("Menu bar icon")}
          hint={t("On Windows, the icon sits in the notification area.")}
        >
          <Choice
            legend={t("Menu bar icon")}
            options={translated([
              { value: "mark", label: "Shown" },
              { value: "hidden", label: "Hidden" },
            ] as const)}
            value={trayIcon()}
            onChange={setTrayIcon}
          />
        </Setting>
      </Section>

      <Section title={t("Language")}>
        <Choice
          legend={t("Language")}
          options={LANGUAGES.map((option) => ({
            ...option,
            label: option.value === "system" ? t(option.label) : option.label,
          }))}
          value={languageChoice()}
          onChange={setLanguage}
        />
        <p class="-mt-1 text-meta text-muted">
          {t("“Automatic” follows your computer’s language.")}
        </p>
      </Section>

      <div class="flex flex-wrap items-center gap-3">
        <button
          type="button"
          class={smallButton}
          title={t("Colors, fonts and shortcuts can also be edited by hand there.")}
          onClick={() =>
            openSettingsFile().catch((error: unknown) =>
              console.warn("cannot open settings.json", error),
            )
          }
        >
          <FileCog size={12} /> {t("Open settings.json")}
        </button>
        <button type="button" class={smallButton} onClick={() => setUndo(resetAppearance())}>
          <RotateCcw size={12} /> {t("Reset appearance")}
        </button>
        <Show when={undo()}>
          {(snapshot) => (
            <span role="status" class="flex items-center gap-2 text-meta text-muted">
              {t("Appearance reset.")}
              <button
                type="button"
                class="font-medium text-accent hover:underline"
                onClick={() => {
                  restoreAppearance(snapshot());
                  setUndo(null);
                }}
              >
                {t("Undo")}
              </button>
            </span>
          )}
        </Show>
      </div>
    </div>
  );
}
