import Check from "lucide-solid/icons/check";
import ChevronRight from "lucide-solid/icons/chevron-right";
import CircleCheck from "lucide-solid/icons/circle-check";
import FileCog from "lucide-solid/icons/file-cog";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Mail from "lucide-solid/icons/mail";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import blackAppIcon from "../../src-tauri/icons/app/black.png";
import whiteAppIcon from "../../src-tauri/icons/app/white.png";
import { type BadgeStyles_Serialize as BadgeStyles, commands as ipc } from "../bindings";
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
  scaledPixels,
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
import {
  applyTheme,
  type Theme,
  type ThemePreference,
  theme,
  themePreference,
} from "../theme/theme";
import { Avatar } from "../ui/Avatar";
import { card, smallButton } from "../ui/inputs";
import { MessageBubble } from "../ui/MessageBubble";
import { SectionHeader } from "../ui/SectionHeader";
import { Toggle } from "../ui/Toggle";
import { ready } from "./blocks";
import { bumpNotifications, showError } from "./state";

const PRESET_NAMES: Record<Preset, string> = {
  orbit: "Orbit",
  harbor: "Harbor",
  dune: "Dune",
  fern: "Fern",
  bloom: "Bloom",
  ink: "Ink",
};

const ACCENT_NAMES: Record<(typeof ACCENTS)[number], string> = {
  slate: "Dusty indigo",
  blue: "Blue",
  teal: "Teal",
  green: "Green",
  amber: "Amber",
  orange: "Orange",
  pink: "Pink",
  graphite: "Graphite",
};

const APP_ICON_IMAGES: Record<AppIcon, string> = {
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
  "rounded-key text-muted hover:text-text aria-pressed:bg-elev-2 aria-pressed:text-text aria-pressed:shadow-card aria-pressed:ring-1 aria-pressed:ring-border-strong disabled:opacity-50";
const segment = `h-7 px-3 text-row ${segmentStates}`;

interface Option<T, Label = string> {
  value: T;
  label: Label;
}

/** A row of buttons, one pressed: the settings' segmented control. */
export function Choice<T extends string>(props: {
  legend: string;
  options: readonly Option<T, JSX.Element>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  /** Dense rows: 22 px tall, meta-sized labels. */
  small?: boolean;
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
            class={props.small ? `h-5.5 px-2 text-meta ${segmentStates}` : segment}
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

function Section(props: {
  title: string;
  description?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <section class="flex flex-col gap-3">
      <div class="flex flex-col gap-1">
        <h3 class="text-row font-semibold text-text">{props.title}</h3>
        <Show when={props.description}>
          <p class="text-meta text-muted">{props.description}</p>
        </Show>
      </div>
      {props.children}
    </section>
  );
}

/** A labelled on/off row: title, a muted line under it, the switch on the right. */
function SwitchRow(props: {
  title: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}): JSX.Element {
  return (
    <div class="flex items-center gap-4">
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="text-row font-medium text-text">{props.title}</span>
        <span class="text-meta text-muted">{props.hint}</span>
      </div>
      <Toggle
        label={props.title}
        checked={props.checked}
        onChange={props.onChange}
        disabled={props.disabled}
      />
    </div>
  );
}

/** Light, dark or the system's: a window drawn in that mode with the current palette. */
function ModeTiles(): JSX.Element {
  const tiles: { value: ThemePreference; label: string; mode: Theme }[] = [
    { value: "light", label: "Light", mode: "light" },
    { value: "dark", label: "Dark", mode: "dark" },
    { value: "system", label: "Auto", mode: "light" },
  ];
  return (
    <fieldset class="grid grid-cols-3 gap-2.5">
      <legend class="sr-only">{t("Mode")}</legend>
      <For each={tiles}>
        {(tile) => (
          <button
            type="button"
            aria-pressed={themePreference() === tile.value}
            title={tile.value === "system" ? t("Follows your OS light / dark setting.") : undefined}
            onClick={() => applyTheme(tile.value)}
            class="flex flex-col gap-2 rounded-tile border border-border p-2 text-left text-muted hover:bg-hover hover:text-text aria-pressed:border-accent aria-pressed:font-medium aria-pressed:text-text aria-pressed:ring-[1px] aria-pressed:ring-accent"
          >
            <span
              aria-hidden="true"
              data-theme={tile.mode}
              data-palette={preset()}
              class="flex h-14 flex-col gap-1.5 rounded-key border border-border bg-bg px-2.5 pt-2"
            >
              <span class="h-0.75 w-11/12 rounded-full bg-text" />
              <span class="h-0.75 w-1/2 rounded-full bg-muted/60" />
              <span class="h-0.75 w-11/12 rounded-full bg-muted/40" />
            </span>
            <span class="flex items-center justify-between px-0.5 text-row">
              {t(tile.label)}
              <Show when={themePreference() === tile.value}>
                <CircleCheck size={14} class="text-accent" aria-hidden="true" />
              </Show>
            </span>
          </button>
        )}
      </For>
    </fieldset>
  );
}

/** The current look on a few of Orbit's own rows: a task, a mail, a pull request, a chat. */
function LivePreview(): JSX.Element {
  const row = "flex h-8 items-center gap-2.5 rounded-key px-2 text-row text-text";
  const tokens = [
    { name: "bg", swatch: "bg-bg" },
    { name: "elev-1", swatch: "bg-elev-1" },
    { name: "border", swatch: "bg-border" },
    { name: "text", swatch: "bg-text" },
    { name: "accent", swatch: "bg-accent" },
  ];
  return (
    <section
      aria-label={t("Live preview")}
      class={`${card} sticky top-0 flex flex-col gap-3 p-3.5`}
    >
      <SectionHeader
        plain
        title={t("Live preview")}
        action={
          <span class="inline-flex h-5.5 items-center rounded-full border border-border px-2 text-meta text-muted">
            {theme() === "dark" ? t("Dark") : t("Light")}
          </span>
        }
      />
      <div aria-hidden="true" class="flex flex-col gap-1">
        <div class={`${row} bg-selected`}>
          <CircleCheck size={14} class="text-kind-task" />
          <span class="flex-1 truncate">{t("Finalize pricing tiers")}</span>
          <span class="font-mono text-mono text-faint">8 Dec</span>
        </div>
        <div class={row}>
          <Mail size={14} class="text-kind-mail" />
          <span class="flex-1 truncate">{t("Re: pricing numbers")}</span>
          <span class="font-mono text-mono text-faint">10:18</span>
        </div>
        <div class={row}>
          <GitPullRequest size={14} class="text-kind-forge" />
          <span class="flex-1 truncate">{t("#482 Add the dune palette")}</span>
          <span class="font-mono text-mono text-faint">38m</span>
        </div>
        <div class="mt-1.5 flex flex-col gap-1 border-t border-border pt-3">
          <span class="pl-8 text-meta font-medium text-kind-person">Maya Chen</span>
          <div class="flex items-center gap-2">
            <Avatar name="Maya Chen" size={24} />
            <div class="min-w-0 flex-1">
              <MessageBubble mine={false}>{t("Did the pricing numbers land?")}</MessageBubble>
            </div>
          </div>
        </div>
      </div>
      <SectionHeader plain title={t("Tokens in use")} />
      <div aria-hidden="true" class="flex flex-wrap gap-1.5">
        <For each={tokens}>
          {(token) => (
            <span class="inline-flex h-5.5 items-center gap-1.5 rounded-key border border-border px-1.5 font-mono text-mono text-muted">
              <span class={`size-2 rounded-dot border border-border ${token.swatch}`} />
              {token.name}
            </span>
          )}
        </For>
      </div>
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

/** The default accent, then the main ones in the mockup's order; the others sit under "More options". */
const MAIN_ACCENTS = ["graphite", "slate", "teal", "amber", "pink", "green", "orange"] as const;
const MORE_ACCENTS = ACCENTS.filter(
  (option) => !(MAIN_ACCENTS as readonly string[]).includes(option),
);

/** Swatches keep their muted light-mode tone in both modes, so they read as paint chips. */
function AccentSwatches(props: { options: readonly (typeof ACCENTS)[number][] }): JSX.Element {
  return (
    <fieldset class="flex flex-wrap items-center gap-2.5 p-1">
      <legend class="sr-only">{t("Accent color")}</legend>
      <For each={props.options}>
        {(option) => (
          <button
            type="button"
            data-theme="light"
            data-accent={option}
            aria-pressed={accent() === option}
            aria-label={t(ACCENT_NAMES[option])}
            title={t(ACCENT_NAMES[option])}
            onClick={() => setAccent(option)}
            class="flex size-10 items-center justify-center rounded-full bg-accent text-accent-contrast ring-offset-2 ring-offset-bg aria-pressed:ring-[1.5px] aria-pressed:ring-text"
          >
            <Show when={accent() === option}>
              <Check size={15} aria-hidden="true" />
            </Show>
          </button>
        )}
      </For>
      <Show when={props.options.includes(accent())}>
        <span class="ml-1 text-meta text-muted">{t(ACCENT_NAMES[accent()])}</span>
      </Show>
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

/**
 * Rail badges as counts (on) or dots (off). A module whose badge is off stays off, and the
 * agent's badge is left alone: it never has a count.
 */
function RailCountsRow(): JSX.Element {
  const [settings, { mutate }] = createResource(() => ipc.notificationSettings());
  const styles = () => ready(settings)?.badges;
  const shown = (badges: BadgeStyles) =>
    Object.entries(badges)
      .filter(([key, style]) => key !== "agent" && style !== "none")
      .map(([, style]) => style);
  const counts = (badges: BadgeStyles) => {
    const on = shown(badges);
    return on.length > 0 && on.every((style) => style === "number");
  };
  const setCounts = async (on: boolean) => {
    const current = ready(settings);
    if (!current) return;
    const badges = Object.fromEntries(
      Object.entries(current.badges).map(([key, style]) => [
        key,
        key === "agent" || style === "none" ? style : on ? "number" : "dot",
      ]),
    ) as BadgeStyles;
    const next = { ...current, badges };
    mutate(next);
    try {
      await ipc.setNotificationSettings(next);
      bumpNotifications();
    } catch (failure) {
      mutate(current);
      showError(failure, t("Couldn't save these settings."));
    }
  };
  return (
    <Show when={styles()}>
      {(badges) => (
        <SwitchRow
          title={t("Show unread in the rail")}
          hint={t("Counts instead of dots")}
          checked={counts(badges())}
          onChange={(on) => void setCounts(on)}
          disabled={shown(badges()).length === 0}
        />
      )}
    </Show>
  );
}

const LANGUAGES: Option<LanguageChoice>[] = [
  { value: "system", label: "Automatic" },
  { value: "en", label: "English" },
  { value: "fr", label: "Français" },
];

const translated = <T extends string>(options: readonly Option<T>[]): Option<T>[] =>
  options.map((option) => ({ ...option, label: t(option.label) }));

export function AppearanceSettings(): JSX.Element {
  const [undo, setUndo] = createSignal<AppearanceSnapshot | null>(null);
  const sizeIndex = () => TEXT_SIZES.indexOf(textSize());

  return (
    <div class="grid grid-cols-[minmax(0,1fr)_minmax(16rem,21.5rem)] items-start gap-6">
      <div class="flex min-w-0 flex-col gap-6">
        <Section
          title={t("Theme")}
          description={t(
            "Light, dark, or follow the system. Both are tuned to stay soft on the eyes.",
          )}
        >
          <ModeTiles />
        </Section>

        <Section
          title={t("Accent")}
          description={t("One accent, used sparingly. Everything else stays neutral.")}
        >
          <AccentSwatches options={MAIN_ACCENTS} />
        </Section>

        <Section
          title={t("Density and text")}
          description={t("Rows, spacing and type scale. Nothing is hidden when you go compact.")}
        >
          <div class="flex items-center justify-between gap-3">
            <Choice
              legend={t("Density")}
              options={translated([
                { value: "compact", label: "Compact" },
                { value: "comfortable", label: "Comfortable" },
                { value: "spacious", label: "Roomy" },
              ] as const)}
              value={density()}
              onChange={setDensity}
            />
            <span class="inline-flex h-5.5 shrink-0 items-center rounded-full border border-border px-2 font-mono text-mono text-muted">
              {t("{rows} px rows · {text} px text", {
                rows: scaledPixels(32),
                text: textSize(),
              })}
            </span>
          </div>
          <label class="flex items-center gap-3 pr-48">
            <span aria-hidden="true" class="text-[11px] text-muted">
              Aa
            </span>
            <input
              type="range"
              aria-label={t("Text size")}
              min={0}
              max={TEXT_SIZES.length - 1}
              step={1}
              value={sizeIndex()}
              aria-valuetext={`${textSize()} px`}
              onInput={(event) => {
                const next = TEXT_SIZES[Number(event.currentTarget.value)];
                if (next) setTextSize(next);
              }}
              style={{ "--fill": `${(sizeIndex() / (TEXT_SIZES.length - 1)) * 100}%` }}
              class="orbit-range flex-1"
            />
            <span aria-hidden="true" class="text-[17px] text-text">
              Aa
            </span>
          </label>
        </Section>

        <Section
          title={t("Window")}
          description={t(
            "Glass lets the desktop blur through. Text keeps its contrast either way.",
          )}
        >
          <div class="flex flex-col gap-3.5">
            <SwitchRow
              title={t("Glass window")}
              hint={
                glassAvailable() ? t("Blur behind the window") : t("Not available on this system.")
              }
              checked={glass() === "on"}
              onChange={(on) => setGlass(on ? "on" : "off")}
              disabled={!glassAvailable()}
            />
            <SwitchRow
              title={t("Reduce motion")}
              hint={t("Only opacity changes, no movement")}
              checked={motion() === "reduce"}
              onChange={(on) => setMotion(on ? "reduce" : "system")}
            />
            <RailCountsRow />
          </div>
        </Section>

        <details class="group/more flex flex-col">
          <summary class="flex w-fit cursor-pointer list-none items-center gap-1 rounded-key text-meta text-muted hover:text-text [&::-webkit-details-marker]:hidden">
            <ChevronRight
              size={13}
              aria-hidden="true"
              class="transition-transform duration-[var(--dur)] group-open/more:rotate-90"
            />
            {t("More options")}
          </summary>
          <div class="mt-5 flex flex-col gap-6">
            <Section title={t("More accents")}>
              <AccentSwatches options={MORE_ACCENTS} />
            </Section>

            <Section
              title={t("Palette")}
              description={t("Each palette sets the surfaces and an accent, in light and dark.")}
            >
              <Show when={isCustomized()}>
                <p class="text-meta text-muted">
                  {t("Custom (based on {theme})", { theme: PRESET_NAMES[preset()] })}
                </p>
              </Show>
              <ThemeCards />
            </Section>

            <Section title={t("Fonts")}>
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

            <Section
              title={t("Panes")}
              description={t("Airy floats each split as a card with space around it.")}
            >
              <fieldset class={segmentTrack}>
                <legend class="sr-only">{t("Panes")}</legend>
                <For each={["airy", "compact"] as const}>
                  {(option) => (
                    <button
                      type="button"
                      aria-pressed={layoutMode() === option}
                      onClick={() => setLayoutMode(option)}
                      class={`${segmentStates} inline-flex h-9 items-center gap-2 pr-3 pl-1.5 text-row`}
                    >
                      <LayoutPreview airy={option === "airy"} />
                      {option === "airy" ? t("Airy") : t("Compact")}
                    </button>
                  )}
                </For>
              </fieldset>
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
        </details>
      </div>
      <LivePreview />
    </div>
  );
}
