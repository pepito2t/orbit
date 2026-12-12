import { commands } from "../bindings";
import { linkedCounts } from "./linked-apps";
import { openExternal } from "./links";

const NEW_ISSUE = "https://github.com/pepito2t/orbit/issues/new";
const OS_NAMES: Record<string, string> = { windows: "Windows", macos: "macOS", linux: "Linux" };
const MAX_DIAGNOSTICS = 1500;
const APP_ID = /^[a-z0-9-]+$/;

export interface BugReportContext {
  version: string;
  os: string;
  arch: string;
  /** Linked accounts per app id: counts only, never names or addresses. */
  linked: Record<string, number>;
}

/** The prefilled GitHub issue form; field names match the ids in `.github/ISSUE_TEMPLATE/bug.yml`. */
export function bugReportUrl(context: BugReportContext): string {
  const linked = Object.entries(context.linked)
    .filter(([id, count]) => APP_ID.test(id) && Number.isInteger(count) && count > 0)
    .map(([id, count]) => `${id}: ${count}`)
    .join(", ");
  const diagnostics = `Linked services: ${linked || "none"}`;
  const params = new URLSearchParams({
    template: "bug.yml",
    version: context.version.slice(0, 40),
    os: `${OS_NAMES[context.os] ?? context.os.slice(0, 20)} (${context.arch.slice(0, 20)})`,
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
  });
  return `${NEW_ISSUE}?${params}`;
}

export async function reportBug(): Promise<void> {
  try {
    const [info, linked] = await Promise.all([commands.appInfo(), linkedCounts()]);
    openExternal(bugReportUrl({ version: info.version, os: info.os, arch: info.arch, linked }));
  } catch (failure: unknown) {
    console.error("bug report context failed", failure);
    openExternal(`${NEW_ISSUE}?template=bug.yml`);
  }
}
