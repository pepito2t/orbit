import Check from "lucide-solid/icons/check";
import CircleCheck from "lucide-solid/icons/circle-check";
import FileText from "lucide-solid/icons/file-text";
import Folder from "lucide-solid/icons/folder";
import GitBranch from "lucide-solid/icons/git-branch";
import KeyRound from "lucide-solid/icons/key-round";
import Server from "lucide-solid/icons/server";
import Terminal from "lucide-solid/icons/terminal";
import X from "lucide-solid/icons/x";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type RemoteFolder, type RemoteProbe, type Vault } from "../bindings";
import { t } from "../i18n";
import { IS_MAC } from "../keymap/keymap";
import { Chip } from "../ui/Chip";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import {
  dangerButton,
  field,
  iconButton,
  NO_TEXT_ASSIST,
  primaryButton,
  secondaryButton,
  switchInput,
} from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { GuideLauncher } from "./Guide";
import { showRepo } from "./git";
import { navigate } from "./layout";
import { setSettingsOpen, updateLayout } from "./state";

const notes = (count: number) =>
  count === 1 ? t("{count} note", { count }) : t("{count} notes", { count });

const lastPart = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** `dev@box:2222` → the host and port fields the commands take. */
function splitHost(host: string): [string, number | null] {
  const at = host.lastIndexOf(":");
  return at < 0 ? [host, null] : [host.slice(0, at), Number(host.slice(at + 1))];
}

function openInForges(repo: string): void {
  showRepo(repo);
  updateLayout((current) => navigate(current, { type: "module", module: "forges" }));
  setSettingsOpen(false);
}

/** Settings › Apps › Markdown vaults: the folders Orbit reads, local or over SSH. */
export function VaultSettings(): JSX.Element {
  const [trees] = createResource(dataVersion, () => commands.vaultTrees());
  const [remotes] = createResource(dataVersion, () => commands.remoteFolders());
  const [watching, { mutate: setWatching }] = createResource(() => commands.vaultWatching());
  const [toRemove, setToRemove] = createSignal<Vault | null>(null);
  const [remoteToRemove, setRemoteToRemove] = createSignal<RemoteFolder | null>(null);
  const [picked, setPicked] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // Folders over SSH are vaults too, listed with their host below.
  const all = () => (ready(trees) ?? []).filter((tree) => !tree.vault.path.startsWith("ssh://"));
  const remoteList = () => ready(remotes) ?? [];
  const main = () => all().find((tree) => tree.vault.notes) ?? all()[0];
  const total = () => all().reduce((sum, tree) => sum + tree.files.length, 0);
  const shownRemote = () =>
    remoteList().find((folder) => folder.id === picked()) ?? remoteList()[0];

  const add = async () => {
    try {
      if (await commands.addVault(null)) notifyDataChanged();
      setError(null);
    } catch (failure) {
      console.error("add_vault failed", failure);
      setError(errorMessage(failure, t("Couldn't add this folder.")));
    }
  };

  const remove = async (vault: Vault) => {
    setToRemove(null);
    try {
      await commands.removeVault(vault.id);
      notifyDataChanged();
    } catch (failure) {
      console.error("remove_vault failed", failure);
      setError(t("Couldn't remove this vault."));
    }
  };

  const removeRemote = async (folder: RemoteFolder) => {
    setRemoteToRemove(null);
    try {
      await commands.removeRemoteFolder(folder.id);
      notifyDataChanged();
    } catch (failure) {
      console.error("remove_remote_folder failed", failure);
      setError(t("Couldn't remove this folder."));
    }
  };

  const watch = async (on: boolean) => {
    setWatching(on);
    try {
      await commands.setVaultWatching(on);
    } catch (failure) {
      console.error("set_vault_watching failed", failure);
      setWatching(!on);
      setError(t("Couldn't change watching."));
    }
  };

  const reveal = async (vault: Vault) => {
    try {
      await commands.revealVault(vault.id);
    } catch (failure) {
      console.error("reveal_vault failed", failure);
      setError(t("Couldn't show this folder."));
    }
  };

  return (
    <section class="flex flex-1 flex-col gap-3">
      <p class="text-row text-muted">
        {t(
          IS_MAC
            ? "Notes stay plain .md files. Local folders are read in place, remote ones over SSH: nothing is copied onto this Mac."
            : "Notes stay plain .md files. Local folders are read in place, remote ones over SSH: nothing is copied onto this device.",
        )}
      </p>
      <Show when={main()}>
        {(tree) => (
          <div class="flex h-9.5 items-center gap-2.5 rounded-tile border border-border bg-elev-2 px-3">
            <Folder size={14} aria-hidden="true" class="shrink-0 text-muted" />
            <span class="min-w-0 flex-1 truncate font-mono text-mono text-text">
              {tree().vault.path}
            </span>
            <button
              type="button"
              class="shrink-0 text-meta font-medium text-accent hover:underline"
              onClick={() => void reveal(tree().vault)}
            >
              {t("Reveal")}
            </button>
          </div>
        )}
      </Show>
      <div class="flex items-center gap-4">
        <button type="button" class={secondaryButton} onClick={() => void add()}>
          {t("Choose folder…")}
        </button>
        <button
          type="button"
          class="text-row text-muted hover:text-text"
          onClick={() => setAdding(true)}
        >
          {t("Add remote folder…")}
        </button>
        <GuideLauncher id="vaults" />
      </div>
      <label class="flex items-center gap-3 py-1">
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="text-row font-medium text-text">{t("Watch for changes")}</span>
          <span class="text-meta text-muted">
            {t("New and edited files show up within a second")}
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          class={switchInput}
          aria-checked={watching() ?? false}
          checked={watching() ?? false}
          disabled={watching.loading}
          onChange={(event) => void watch(event.currentTarget.checked)}
        />
      </label>
      <Show when={error()}>
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
      <Show
        when={all().length + remoteList().length > 0}
        fallback={
          <p class="text-meta text-muted">{t("Add an Obsidian folder to edit your notes here.")}</p>
        }
      >
        <ul class="flex flex-col">
          <For each={all()}>
            {(tree) => (
              <li
                class="group relative flex h-8 items-center gap-2.5 text-row"
                title={tree.vault.path}
              >
                <FileText size={14} aria-hidden="true" class="shrink-0 text-kind-doc" />
                <span class="min-w-0 flex-1 truncate font-mono text-mono text-text">
                  {tree.vault.name}
                </span>
                <span class="text-meta text-muted">{notes(tree.files.length)}</span>
                <Check size={13} aria-hidden="true" class="shrink-0 text-success" />
                <Show when={!tree.vault.notes}>
                  <button
                    type="button"
                    aria-label={t("Remove vault {name}", { name: tree.vault.name })}
                    onClick={() => setToRemove(tree.vault)}
                    class={`${iconButton} absolute right-0 size-6 bg-elev-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100`}
                  >
                    <X size={12} />
                  </button>
                </Show>
              </li>
            )}
          </For>
          <For each={remoteList()}>
            {(folder) => (
              <li class="group relative flex h-8 items-center text-row" title={folder.id}>
                <button
                  type="button"
                  aria-pressed={shownRemote()?.id === folder.id}
                  onClick={() => setPicked(folder.id)}
                  class="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                >
                  <Server size={14} aria-hidden="true" class="shrink-0 text-kind-task" />
                  <span class="min-w-0 flex-1 truncate font-mono text-mono text-text">
                    {folder.name}
                  </span>
                  <span class="truncate text-meta text-muted">
                    {t("{host} · SSH", { host: splitHost(folder.host)[0] })}
                  </span>
                  <Show when={folder.repo}>
                    <Chip>git</Chip>
                  </Show>
                  <Check size={13} aria-hidden="true" class="shrink-0 text-success" />
                </button>
                <button
                  type="button"
                  aria-label={t("Remove folder {name}", { name: folder.name })}
                  onClick={() => setRemoteToRemove(folder)}
                  class={`${iconButton} absolute right-0 size-6 bg-elev-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100`}
                >
                  <X size={12} />
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={shownRemote()} keyed>
        {(folder) => <RemoteCard folder={folder} />}
      </Show>
      <footer class="mt-auto flex items-center gap-3 border-t border-border pt-4">
        <span class="flex-1 text-meta text-muted">
          {t("{notes} in {folders}", {
            notes: notes(total()),
            folders:
              all().length === 1
                ? t("{count} folder", { count: 1 })
                : t("{count} folders", { count: all().length }),
          })}
        </span>
        <Show when={watching()}>
          <button type="button" class={dangerButton} onClick={() => void watch(false)}>
            {t("Stop watching")}
          </button>
        </Show>
      </footer>
      <Show when={adding()}>
        <NewRemoteFolder onClose={() => setAdding(false)} />
      </Show>
      <ConfirmDialog
        open={toRemove() !== null}
        title={t("Remove this vault?")}
        message={t("Its notes leave Orbit. The files stay on your disk, untouched.")}
        confirmLabel={t("Remove")}
        danger
        onConfirm={() => {
          const vault = toRemove();
          if (vault) void remove(vault);
        }}
        onCancel={() => setToRemove(null)}
      />
      <ConfirmDialog
        open={remoteToRemove() !== null}
        title={t("Remove this folder?")}
        message={t("Nothing changes on the server, and its repo stays in Forges.")}
        confirmLabel={t("Remove")}
        danger
        onConfirm={() => {
          const folder = remoteToRemove();
          if (folder) void removeRemote(folder);
        }}
        onCancel={() => setRemoteToRemove(null)}
      />
    </section>
  );
}

/** One remote folder: where it is, its repo, and a fresh connection test. */
function RemoteCard(props: { folder: RemoteFolder }): JSX.Element {
  const [status, setStatus] = createSignal<string | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [name, port] = splitHost(props.folder.host);

  const test = async () => {
    setStatus(t("Connecting…"));
    setFailed(false);
    try {
      await commands.testRemoteFolder(name, port, props.folder.path);
      setStatus(t("Connected"));
    } catch (failure) {
      setFailed(true);
      setStatus(errorMessage(failure, t("Couldn't reach the host over SSH.")));
    }
  };

  return (
    <div class="flex flex-col gap-2 rounded-tile border border-border bg-accent-soft px-3 py-2.5">
      <div class="flex items-center gap-2">
        <Terminal size={14} aria-hidden="true" class="shrink-0 text-text" />
        <span class="flex-1 text-row font-medium text-text">{t("Connected over SSH")}</span>
        <Chip>{t("Remote folder")}</Chip>
      </div>
      <dl class="grid grid-cols-[3.5rem_1fr] gap-x-2 gap-y-0.5 font-mono text-mono">
        <dt class="text-muted">{t("host")}</dt>
        <dd class="truncate text-text">{port ? `${name} :${port}` : name}</dd>
        <dt class="text-muted">{t("path")}</dt>
        <dd class="truncate text-text">{props.folder.path}</dd>
        <Show when={props.folder.repo}>
          {(repo) => (
            <>
              <dt class="text-muted">{t("repo")}</dt>
              <dd class="flex min-w-0 items-center gap-1.5 text-text">
                <GitBranch size={12} aria-hidden="true" class="shrink-0 text-kind-task" />
                <span class="truncate">
                  {t("git repository found, added to Forges as {name}", {
                    name: lastPart(repo()),
                  })}
                </span>
              </dd>
            </>
          )}
        </Show>
      </dl>
      <div class="flex items-center gap-3 text-meta">
        <span class={`flex-1 truncate ${failed() ? "text-danger" : "text-muted"}`} role="status">
          {status() ?? (props.folder.repo ? t("git runs on the server") : "")}
        </span>
        <Show when={props.folder.repo}>
          {(repo) => (
            <button
              type="button"
              class="font-medium text-accent hover:underline"
              onClick={() => openInForges(repo())}
            >
              {t("Open in Forges")}
            </button>
          )}
        </Show>
        <button type="button" class="text-muted hover:text-text" onClick={() => void test()}>
          {t("Test connection")}
        </button>
      </div>
    </div>
  );
}

/** Settings › Apps › Markdown vaults › Add remote folder: host, port, path, then a test. */
function NewRemoteFolder(props: { onClose: () => void }): JSX.Element {
  const [hosts] = createResource(() => commands.sshHosts().catch(() => [] as string[]));
  const [host, setHost] = createSignal("");
  const [port, setPort] = createSignal("");
  const [path, setPath] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [probe, setProbe] = createSignal<RemoteProbe | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const filled = () => host().trim() !== "" && path().trim() !== "" && /^\d*$/.test(port().trim());
  const portNumber = () => (port().trim() ? Number(port()) : null);
  const saved = () => (hosts() ?? []).includes(host().trim());

  const run = async (adding: boolean) => {
    if (busy() || !filled()) return;
    setBusy(true);
    setFailure(null);
    try {
      if (adding) {
        await commands.addRemoteFolder(host().trim(), portNumber(), path().trim());
        notifyDataChanged();
        props.onClose();
      } else {
        setProbe(await commands.testRemoteFolder(host().trim(), portNumber(), path().trim()));
      }
    } catch (error) {
      setProbe(null);
      setFailure(errorMessage(error, t("Couldn't reach the host over SSH.")));
    } finally {
      setBusy(false);
    }
  };

  const edited = (set: (value: string) => void) => (event: { currentTarget: HTMLInputElement }) => {
    set(event.currentTarget.value);
    setProbe(null);
    setFailure(null);
  };

  return (
    <form
      aria-label={t("New remote folder")}
      class="absolute inset-0 z-10 flex flex-col gap-4 rounded-card bg-elev-2 px-4.5 pt-4 pb-4.5"
      onSubmit={(event) => {
        event.preventDefault();
        void run(true);
      }}
    >
      <div class="flex items-center gap-3">
        <span
          aria-hidden="true"
          class="flex size-9 shrink-0 items-center justify-center rounded-tile border border-border bg-elev-2 text-kind-task"
        >
          <Server size={18} strokeWidth={1.75} />
        </span>
        <div class="min-w-0 flex-1">
          <h3 class="truncate text-[0.9375rem] font-semibold">{t("New remote folder")}</h3>
          <p class="truncate text-meta text-muted">
            {t(
              IS_MAC
                ? "Read over SSH · nothing is cloned on this Mac"
                : "Read over SSH · nothing is cloned on this device",
            )}
          </p>
        </div>
        <span class="inline-flex h-6 shrink-0 items-center rounded-full border border-border px-2.5 text-meta text-muted">
          SSH
        </span>
      </div>
      <p class="text-row text-muted">
        {t(
          IS_MAC
            ? "Orbit opens one SSH session and reads the folder in place. Files stay on the server; the key never leaves the macOS keychain."
            : "Orbit opens one SSH session and reads the folder in place. Files stay on the server; the key never leaves your SSH agent.",
        )}
      </p>
      <div class="grid grid-cols-[1fr_5.5rem] gap-x-2 gap-y-1">
        <label for="remote-host" class="text-meta text-text">
          {t("Host")}
        </label>
        <label for="remote-port" class="text-meta text-text">
          {t("Port")}
        </label>
        <div class="relative">
          <Server
            size={14}
            aria-hidden="true"
            class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted"
          />
          <input
            {...NO_TEXT_ASSIST}
            id="remote-host"
            autofocus
            placeholder={t("alias or user@host")}
            list="orbit-remote-hosts"
            value={host()}
            onInput={edited(setHost)}
            class={`${field} w-full pl-8 font-mono text-mono`}
          />
          <datalist id="orbit-remote-hosts">
            <For each={hosts() ?? []}>{(name) => <option value={name} />}</For>
          </datalist>
        </div>
        <input
          {...NO_TEXT_ASSIST}
          id="remote-port"
          inputMode="numeric"
          placeholder="22"
          value={port()}
          onInput={edited(setPort)}
          class={`${field} w-full text-center font-mono text-mono`}
        />
        <Show when={saved()}>
          <span class="col-span-2 text-meta text-muted">{t("Saved host in your SSH config")}</span>
        </Show>
      </div>
      <div class="flex flex-col gap-1">
        <label for="remote-path" class="text-meta text-text">
          {t("Folder path")}
        </label>
        <div class="relative">
          <Folder
            size={14}
            aria-hidden="true"
            class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted"
          />
          <input
            {...NO_TEXT_ASSIST}
            id="remote-path"
            placeholder="/srv/notes"
            value={path()}
            onInput={edited(setPath)}
            class={`${field} w-full pl-8 font-mono text-mono`}
          />
        </div>
        <span class="text-meta text-muted">{t("Git or Markdown, both work")}</span>
      </div>
      <Show when={probe()?.key}>
        {(key) => (
          <div class="flex h-9.5 items-center gap-2.5 rounded-tile border border-border bg-elev-2 px-3">
            <KeyRound size={14} aria-hidden="true" class="shrink-0 text-muted" />
            <span class="min-w-0 flex-1 truncate font-mono text-mono text-text">{key().path}</span>
            <span class={`text-meta ${key().loaded ? "text-success" : "text-muted"}`}>
              {key().loaded
                ? t(IS_MAC ? "in keychain" : "in SSH agent")
                : t(IS_MAC ? "not in keychain" : "not in SSH agent")}
            </span>
          </div>
        )}
      </Show>
      <Show when={probe()}>
        {(result) => (
          <p
            role="status"
            class="flex gap-2 rounded-tile border border-border bg-success-soft px-3 py-2.5 text-row text-text"
          >
            <CircleCheck size={14} aria-hidden="true" class="mt-0.5 shrink-0 text-success" />
            <span>
              {result().folder.repo
                ? t(
                    "Key accepted. .git found in {path}: the repository will also appear in Forges as {name}.",
                    {
                      path: result().folder.path,
                      name: lastPart(result().folder.repo ?? ""),
                    },
                  )
                : t("Key accepted. {path} is ready to add.", { path: result().folder.path })}
            </span>
          </p>
        )}
      </Show>
      <Show when={failure()}>
        <p role="alert" class="text-meta text-danger">
          {failure()}
        </p>
      </Show>
      <footer class="mt-auto flex items-center gap-2 border-t border-border pt-4">
        <span class="flex-1 text-meta text-muted">{t("Test the connection before adding")}</span>
        <button type="button" class="text-row text-muted hover:text-text" onClick={props.onClose}>
          {t("Cancel")}
        </button>
        <button
          type="button"
          class={secondaryButton}
          disabled={busy() || !filled()}
          onClick={() => void run(false)}
        >
          {t("Test")}
        </button>
        <button type="submit" class={primaryButton} disabled={busy() || !filled()}>
          {busy() ? t("Connecting…") : t("Add folder")}
        </button>
      </footer>
    </form>
  );
}
