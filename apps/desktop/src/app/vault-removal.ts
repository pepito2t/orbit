import { commands, type Vault } from "../bindings";
import { t } from "../i18n";
import { flushPendingSaves } from "./pending-saves";

/** The notes folder's stored name is internal: it shows as its folder's name. */
export function vaultLabel(vault: Vault): string {
  if (!vault.notes) return vault.name;
  return vault.path.split(/[\\/]/).filter(Boolean).pop() ?? t("Orbit notes");
}

export function removeVaultTitle(vault: Vault | null): string {
  return vault?.notes ? t("Remove the notes folder?") : t("Remove this vault?");
}

export function removeVaultMessage(vault: Vault | null): string {
  if (vault === null) return "";
  return vault.notes
    ? t(
        "Orbit stops using and showing this folder. Your docs stay in Orbit, and their files stay on your disk at {path}, untouched. New docs are kept in Orbit's database until you choose a notes folder again in Settings.",
        { path: vault.path },
      )
    : t("Its notes leave Orbit. The files stay on your disk, untouched.");
}

/** Open notes save first: their edits must reach the files before Orbit lets go of them. */
export async function removeVault(vault: Vault): Promise<void> {
  await flushPendingSaves();
  await commands.removeVault(vault.id);
}
