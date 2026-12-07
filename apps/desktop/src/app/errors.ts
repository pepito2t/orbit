/**
 * A sentence the user can act on, from whatever a command threw. The backend sends
 * `{ kind, message? }`: `Invalid` carries its own words; the others get ours.
 */
export function errorMessage(failure: unknown, fallback: string): string {
  // Solid wraps a non-Error rejection as `Error("Unknown error", { cause })`; JS errors are not for users.
  if (failure instanceof Error) {
    return failure.cause === undefined ? fallback : errorMessage(failure.cause, fallback);
  }
  if (typeof failure === "string" && failure.trim()) return failure;
  if (failure && typeof failure === "object") {
    const { kind, message } = failure as { kind?: unknown; message?: unknown };
    if (typeof message === "string" && message.trim()) return message;
    if (kind === "NotFound") return "Introuvable : il a peut-être été supprimé entre-temps.";
    if (kind === "Conflict") return "Modifié ailleurs entre-temps : recharge puis réessaie.";
    if (kind === "Internal")
      return `${fallback} Erreur interne : réessaie, ou relance Orbit si ça persiste.`;
  }
  return fallback;
}
