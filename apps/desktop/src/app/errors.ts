import { t } from "../i18n";

/**
 * A sentence the user can act on, from whatever a command threw. The backend sends
 * `{ kind, message? }`: `Invalid` carries its own words; the others get ours.
 */
export function errorMessage(failure: unknown, fallback: string): string {
  // Solid wraps a non-Error rejection as `Error("Unknown error", { cause })`; JS errors are not for users.
  if (failure instanceof Error) {
    return failure.cause === undefined ? fallback : errorMessage(failure.cause, fallback);
  }
  if (typeof failure === "string" && failure.trim()) return translate(failure);
  if (failure && typeof failure === "object") {
    const { kind, message } = failure as { kind?: unknown; message?: unknown };
    if (typeof message === "string" && message.trim()) return translate(message);
    if (kind === "NotFound") return t("Not found: it may have been deleted in the meantime.");
    if (kind === "Conflict") return t("Changed elsewhere in the meantime: reload and try again.");
    if (kind === "Internal")
      return `${fallback} ${t("Internal error: try again, or restart Orbit if it keeps happening.")}`;
  }
  return fallback;
}

/** `Sentence. (detail)`: the sentence is translated, the technical detail stays as sent. */
function translate(message: string): string {
  const whole = t(message);
  const detailed = /^(.+) (\([^()]+\))$/.exec(message);
  return whole === message && detailed ? `${t(detailed[1] ?? "")} ${detailed[2]}` : whole;
}
