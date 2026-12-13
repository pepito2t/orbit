import { notifyDataChanged } from "../app/blocks";
import { openFile, showError, showToast } from "../app/state";
import { commands } from "../bindings";
import { t } from "../i18n";

/** Creates an empty `.csv` at the top of the notes folder and opens it. */
export async function createSheet(): Promise<void> {
  try {
    const notes = (await commands.listVaults()).find((vault) => vault.notes);
    if (!notes) {
      showToast(t("Choose a notes folder in Settings › Data first."), "error");
      return;
    }
    const path = await commands.createPlainFile(notes.id, "", t("Untitled sheet"), "csv", "");
    notifyDataChanged();
    openFile(notes.id, path, false);
  } catch (failure) {
    showError(failure, t("Couldn't create the sheet."));
  }
}
