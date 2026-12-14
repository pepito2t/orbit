import { commands } from "../bindings";

/** Linked accounts per app id, counts only. */
export async function linkedCounts(): Promise<Record<string, number>> {
  const [mail, calendars, drives, forges, providers, vaults, telegram, whatsapp, trello] =
    await Promise.all([
      commands.mailAccounts(),
      commands.calendarAccounts(),
      commands.driveAccounts(),
      commands.forgeAccounts(),
      commands.aiProviders(),
      commands.listVaults(),
      commands.telegramStatus(),
      commands.whatsappStatus(),
      commands.trelloStatus().catch(() => null),
    ]);
  return {
    mail: mail.length,
    calendar: calendars.filter((account) => account.enabled).length,
    drive: drives.filter((account) => account.enabled).length,
    github: forges.filter((account) => account.kind === "github").length,
    gitlab: forges.filter((account) => account.kind === "gitlab").length,
    ai: providers.length,
    vaults: vaults.length,
    telegram: telegram.signed_in ? 1 : 0,
    whatsapp: whatsapp.signed_in ? 1 : 0,
    trello: trello?.accounts.length ?? 0,
  } as Record<string, number>;
}
