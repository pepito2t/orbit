import EyeOff from "lucide-solid/icons/eye-off";
import FileCog from "lucide-solid/icons/file-cog";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import { createSignal, For, type JSX, Show } from "solid-js";
import blackAppIcon from "../../src-tauri/icons/app/black.png";
import lightAppIcon from "../../src-tauri/icons/app/light.png";
import whiteAppIcon from "../../src-tauri/icons/app/white.png";
import darkAppIcon from "../../src-tauri/icons/icon.png";
import coreIcon from "../../src-tauri/icons/tray/core.svg";
import filledIcon from "../../src-tauri/icons/tray/filled.svg";
import markIcon from "../../src-tauri/icons/tray/mark.svg";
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
  type TrayIcon,
  textSize,
  trayIcon,
} from "../theme/appearance";
import { applyTheme, type Theme, theme, themePreference } from "../theme/theme";

const PRESET_NAMES: Record<Preset, string> = {
  orbit: "Orbit",
  harbor: "Harbor",
  dune: "Dune",
  fern: "Fern",
  bloom: "Bloom",
  ink: "Ink",
};

const ACCENT_NAMES: Record<(typeof ACCENTS)[number], string> = {
  violet: "Violet",
  blue: "Blue",
  teal: "Teal",
  green: "Green",
  amber: "Amber",
  orange: "Orange",
  pink: "Pink",
  graphite: "Graphite",
};

export const APP_ICON_IMAGES: Record<AppIcon, string> = {
  dark: darkAppIcon,
  light: lightAppIcon,
  black: blackAppIcon,
  white: whiteAppIcon,
};

const APP_ICON_NAMES: Record<AppIcon, string> = {
  dark: "Dark",
  light: "Light",
  black: "Black",
  white: "White",
};

const TRAY_OPTIONS: { value: TrayIcon; label: string; image?: string }[] = [
  { value: "mark", label: "Mark", image: markIcon },
  { value: "filled", label: "Filled", image: filledIcon },
  { value: "core", label: "Core", image: coreIcon },
  { value: "hidden", label: "Hidden" },
];

const segment =
  "h-8 rounded-md border border-border px-3 text-muted aria-pressed:border-accent aria-pressed:text-text disabled:opacity-50";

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
    <fieldset class="flex flex-wrap gap-2" disabled={props.disabled}>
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
      <h4 class="text-xs font-medium text-muted">{props.title}</h4>
      {props.children}
      <Show when={props.hint}>
        <p class="text-xs text-muted">{props.hint}</p>
      </Show>
    </div>
  );
}

function Section(props: { title: string; children: JSX.Element }): JSX.Element {
  return (
    <section class="flex flex-col gap-4 border-b border-border pb-5 last:border-b-0">
      <h3 class="font-medium">{props.title}</h3>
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
      class="flex h-12 flex-1 overflow-hidden rounded-md border border-border bg-elev-1"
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
            class="flex flex-col gap-2 rounded-lg border border-border p-2 text-left text-muted hover:text-text aria-pressed:border-accent aria-pressed:text-text"
            classList={{ "border-dashed": preset() === option && isCustomized() }}
          >
            <span class="flex gap-1.5" aria-hidden="true">
              <MiniWindow mode="dark" preset={option} />
              <MiniWindow mode="light" preset={option} />
            </span>
            <span class="px-0.5 text-xs">{PRESET_NAMES[option]}</span>
          </button>
        )}
      </For>
    </fieldset>
  );
}

function AccentSwatches(): JSX.Element {
  return (
    <fieldset class="flex flex-wrap gap-2.5 p-1">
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
            class="size-6 rounded-full bg-accent ring-offset-2 ring-offset-bg aria-pressed:ring-2 aria-pressed:ring-text"
          />
        )}
      </For>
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
            class="flex w-18 flex-col items-center gap-1.5 rounded-lg border border-border p-2 text-xs text-muted aria-pressed:border-accent aria-pressed:text-text"
          >
            <img src={APP_ICON_IMAGES[icon]} alt="" class="size-10" />
            {t(APP_ICON_NAMES[icon])}
          </button>
        )}
      </For>
    </fieldset>
  );
}

function TrayIconPicker(): JSX.Element {
  return (
    <fieldset class="flex flex-wrap gap-2">
      <legend class="sr-only">{t("Menu bar icon")}</legend>
      <For each={TRAY_OPTIONS}>
        {(option) => (
          <button
            type="button"
            aria-pressed={trayIcon() === option.value}
            onClick={() => setTrayIcon(option.value)}
            class="flex w-18 flex-col items-center gap-1.5 rounded-lg border border-border p-2 text-xs text-muted aria-pressed:border-accent aria-pressed:text-text"
          >
            <span class="flex h-8 w-12 items-center justify-center rounded-md bg-elev-2">
              <Show
                when={option.image}
                fallback={<EyeOff size={16} aria-hidden="true" class="text-muted" />}
              >
                {(image) => (
                  // Drawn like macOS draws a template image: its shape in the text colour.
                  <span
                    aria-hidden="true"
                    class="size-5 bg-text"
                    style={{ mask: `url("${image()}") center / contain no-repeat` }}
                  />
                )}
              </Show>
            </span>
            {t(option.label)}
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
    <div class="flex flex-col gap-5">
      <Section title={t("Theme")}>
        <Show when={isCustomized()}>
          <p class="text-xs text-muted">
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
          <fieldset class="flex flex-wrap gap-2">
            <legend class="sr-only">{t("Panes")}</legend>
            <For each={["airy", "compact"] as const}>
              {(option) => (
                <button
                  type="button"
                  aria-pressed={layoutMode() === option}
                  onClick={() => setLayoutMode(option)}
                  class={`${segment} inline-flex items-center gap-2 pl-2`}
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
          <TrayIconPicker />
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
        <p class="-mt-2 text-xs text-muted">{t("“Automatic” follows your computer’s language.")}</p>
      </Section>

      <div class="flex flex-wrap items-center gap-3">
        <button
          type="button"
          class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text"
          title={t("Colors, fonts and shortcuts can also be edited by hand there.")}
          onClick={() =>
            openSettingsFile().catch((error: unknown) =>
              console.warn("cannot open settings.json", error),
            )
          }
        >
          <FileCog size={12} /> {t("Open settings.json")}
        </button>
        <button
          type="button"
          class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text"
          onClick={() => setUndo(resetAppearance())}
        >
          <RotateCcw size={12} /> {t("Reset appearance")}
        </button>
        <Show when={undo()}>
          {(snapshot) => (
            <span role="status" class="flex items-center gap-2 text-xs text-muted">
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
