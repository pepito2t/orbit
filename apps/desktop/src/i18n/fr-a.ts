import { PART1 } from "./fr-a-part1";
import { PART2 } from "./fr-a-part2";
import { PART3 } from "./fr-a-part3";

/** French texts for the first half of the app (agents, calendar, forges, git, guides…). */
export const FR_A: Readonly<Record<string, string>> = { ...PART1, ...PART2, ...PART3 };
