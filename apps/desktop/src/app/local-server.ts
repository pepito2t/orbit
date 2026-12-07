import { commands, type ProviderConfig } from "../bindings";

export type LocalServer = { running: true; models: string[] } | { running: false };

/** One request to the local server's model list; a refused connection means it isn't running. */
export async function checkLocalServer(config: ProviderConfig): Promise<LocalServer> {
  try {
    return { running: true, models: await commands.aiModels(config, null) };
  } catch {
    return { running: false };
  }
}
