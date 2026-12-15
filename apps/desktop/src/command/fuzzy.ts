/** Lower case without accents, so "ecole" finds "École". */
export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/**
 * Subsequence match, accent- and case-insensitive. Higher is better; null means no match.
 * Consecutive letters and letters starting a word score more, so "nt" ranks "Nouvelle tâche"
 * above "Contenu".
 */
export function fuzzyScore(query: string, text: string): number | null {
  const needle = normalize(query.trim());
  if (needle === "") return 0;
  const haystack = normalize(text);
  let score = 0;
  let from = 0;
  let previous = -2;
  for (const char of needle) {
    if (char === " ") continue;
    const at = haystack.indexOf(char, from);
    if (at === -1) return null;
    const startsWord = at === 0 || /[\s\-_/.]/.test(haystack[at - 1] ?? "");
    score += 1 + (at === previous + 1 ? 3 : 0) + (startsWord ? 2 : 0);
    previous = at;
    from = at + 1;
  }
  return score - haystack.length / 100;
}

export function fuzzyFilter<T>(query: string, items: readonly T[], text: (item: T) => string): T[] {
  return items
    .map((item) => ({ item, score: fuzzyScore(query, text(item)) }))
    .filter((entry): entry is { item: T; score: number } => entry.score !== null)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}
