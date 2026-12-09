import { createSignal } from "solid-js";
import { FR } from "./fr";

export type Locale = "en" | "fr";
/** What the user picked; "system" follows the computer's language. */
export type LanguageChoice = "system" | Locale;

const STORAGE_KEY = "orbit.language";
const DICTIONARIES: Record<Locale, Readonly<Record<string, string>>> = { en: {}, fr: FR };

function readChoice(): LanguageChoice {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "en" || saved === "fr" ? saved : "system";
  } catch {
    return "system";
  }
}

/** The computer's language, if Orbit speaks it; English otherwise. */
export function systemLocale(
  languages: readonly string[] = navigator.languages ?? [navigator.language],
): Locale {
  const first = (languages[0] ?? "en").toLowerCase();
  return first.startsWith("fr") ? "fr" : "en";
}

const [languageChoice, setChoiceSignal] = createSignal<LanguageChoice>(readChoice());

export { languageChoice };

export const locale = (): Locale => {
  const picked = languageChoice();
  return picked === "system" ? systemLocale() : picked;
};

export function setLanguage(next: LanguageChoice): void {
  setChoiceSignal(next);
  try {
    if (next === "system") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Private storage unavailable: the choice lasts for this session.
  }
  document.documentElement.lang = locale();
}

/**
 * The text in the current language. The English text is the key; `{name}` placeholders are
 * filled from `values`. A text with no translation shows in English.
 */
export function t(text: string, values?: Readonly<Record<string, string | number>>): string {
  const translated = DICTIONARIES[locale()][text] ?? text;
  if (!values) return translated;
  return translated.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}

/** For `Intl` date and number formats: the user's region within the chosen language. */
export function intlLocale(): string {
  return locale() === "fr" ? "fr-CH" : "en-GB";
}
