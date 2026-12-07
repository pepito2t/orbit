import Bot from "lucide-solid/icons/bot";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDot from "lucide-solid/icons/circle-dot";
import FileText from "lucide-solid/icons/file-text";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Inbox from "lucide-solid/icons/inbox";
import Mail from "lucide-solid/icons/mail";
import Paperclip from "lucide-solid/icons/paperclip";
import User from "lucide-solid/icons/user";
import { createSignal, type JSX, type Resource } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Block_Serialize, BlockKind } from "../bindings";
import { errorMessage } from "./errors";

export type Block = Block_Serialize;

type IconComponent = (props: { size?: number; class?: string }) => JSX.Element;

interface KindMeta {
  label: string;
  icon: IconComponent;
  colorClass: string;
}

export const KIND_META: Record<BlockKind, KindMeta> = {
  doc: { label: "Doc", icon: FileText, colorClass: "text-kind-doc" },
  task: { label: "Tâche", icon: CircleCheck, colorClass: "text-kind-task" },
  mail_thread: { label: "Fil de mails", icon: Inbox, colorClass: "text-kind-mail" },
  mail: { label: "Mail", icon: Mail, colorClass: "text-kind-mail" },
  agent_chat: { label: "Agent", icon: Bot, colorClass: "text-kind-agent" },
  file: { label: "Fichier", icon: Paperclip, colorClass: "text-kind-file" },
  person: { label: "Personne", icon: User, colorClass: "text-kind-person" },
  issue: { label: "Issue", icon: CircleDot, colorClass: "text-kind-forge" },
  pull_request: { label: "Pull request", icon: GitPullRequest, colorClass: "text-kind-forge" },
};

export function BlockIcon(props: { kind: BlockKind; size?: number }): JSX.Element {
  const meta = () => KIND_META[props.kind];
  return (
    <Dynamic
      component={meta().icon}
      size={props.size ?? 15}
      class={`shrink-0 ${meta().colorClass}`}
      aria-hidden="true"
    />
  );
}

/** Bumped after every write so resources that list blocks refetch. */
const [dataVersion, setDataVersion] = createSignal(0);

export { dataVersion };
export const notifyDataChanged = (): void => {
  setDataVersion((version) => version + 1);
};

export const displayTitle = (block: Pick<Block, "title">): string => block.title || "Sans titre";

/**
 * Reading a failed Solid resource throws, which would take the whole view down with it.
 * Views show `resource.error` themselves and read the value through this.
 */
/** A list's loading and error states: grey rows on first load, a message and a retry button. */
export function loadState(resource: Resource<unknown>, retry: () => void = notifyDataChanged) {
  return {
    loading: resource.state === "pending",
    error: resource.error ? errorMessage(resource.error, "Chargement impossible.") : null,
    onRetry: retry,
  };
}

export function ready<T>(resource: Resource<T>): T | undefined {
  return resource.error ? undefined : resource();
}
