import { commands } from "../bindings";
import { t } from "../i18n";
import { showToast } from "./state";

export function openExternal(url: string): void {
  commands.openExternal(url).catch((failure: unknown) => {
    console.error("open_external failed", failure);
    showToast(t("Couldn't open the link."), "error");
  });
}
