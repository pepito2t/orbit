import CircleDot from "lucide-solid/icons/circle-dot";
import CodeXml from "lucide-solid/icons/code-xml";
import FileText from "lucide-solid/icons/file-text";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Inbox from "lucide-solid/icons/inbox";
import Mail from "lucide-solid/icons/mail";
import Paperclip from "lucide-solid/icons/paperclip";
import Sparkles from "lucide-solid/icons/sparkles";
import SquareCheck from "lucide-solid/icons/square-check";
import User from "lucide-solid/icons/user";
import { createSignal, type JSX, type Resource } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Block_Serialize, BlockKind } from "../bindings";
import { t } from "../i18n";
import { errorMessage } from "./errors";

export type Block = Block_Serialize;

type IconComponent = (props: { size?: number; class?: string }) => JSX.Element;

interface KindMeta {
  label: string;
  icon: IconComponent;
  colorClass: string;
}

export const KIND_META: Record<BlockKind, KindMeta> = {
  doc: {
    get label() {
      return t("Doc");
    },
    icon: FileText,
    colorClass: "text-kind-doc",
  },
  task: {
    get label() {
      return t("Task");
    },
    icon: SquareCheck,
    colorClass: "text-kind-task",
  },
  mail_thread: {
    get label() {
      return t("Mail thread");
    },
    icon: Inbox,
    colorClass: "text-kind-mail",
  },
  mail: {
    get label() {
      return t("Mail");
    },
    icon: Mail,
    colorClass: "text-kind-mail",
  },
  agent_chat: {
    get label() {
      return t("Agent");
    },
    icon: Sparkles,
    colorClass: "text-kind-agent",
  },
  code_session: {
    get label() {
      return t("Code session");
    },
    icon: CodeXml,
    colorClass: "text-kind-agent",
  },
  file: {
    get label() {
      return t("File");
    },
    icon: Paperclip,
    colorClass: "text-kind-file",
  },
  person: {
    get label() {
      return t("Person");
    },
    icon: User,
    colorClass: "text-kind-person",
  },
  issue: {
    get label() {
      return t("Issue");
    },
    icon: CircleDot,
    colorClass: "text-kind-forge",
  },
  pull_request: {
    get label() {
      return t("Pull request");
    },
    icon: GitPullRequest,
    colorClass: "text-kind-forge",
  },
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

export const displayTitle = (block: { title: string; kind?: BlockKind }): string =>
  block.title || t(block.kind === "mail_thread" ? "(no subject)" : "Untitled");

/**
 * Reading a failed Solid resource throws, which would take the whole view down with it.
 * Views show `resource.error` themselves and read the value through this.
 */
/** A list's loading and error states: grey rows on first load, a message and a retry button. */
export function loadState(resource: Resource<unknown>, retry: () => void) {
  return {
    loading: resource.state === "pending",
    error: resource.error ? errorMessage(resource.error, t("Couldn't load.")) : null,
    onRetry: retry,
  };
}

export function ready<T>(resource: Resource<T>): T | undefined {
  return resource.error ? undefined : resource();
}
