import Calendar from "lucide-solid/icons/calendar";
import FileText from "lucide-solid/icons/file-text";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import HardDrive from "lucide-solid/icons/hard-drive";
import House from "lucide-solid/icons/house";
import Mail from "lucide-solid/icons/mail";
import MessageCircle from "lucide-solid/icons/message-circle";
import MessagesSquare from "lucide-solid/icons/messages-square";
import Search from "lucide-solid/icons/search";
import Send from "lucide-solid/icons/send";
import Sparkles from "lucide-solid/icons/sparkles";
import SquareCheck from "lucide-solid/icons/square-check";
import type { JSX } from "solid-js";
import type { BlockKind } from "../bindings";
import { t } from "../i18n";
import type { ModuleId } from "./layout";

interface ModuleMeta {
  id: ModuleId;
  label: string;
  icon: (props: { size?: number; class?: string }) => JSX.Element;
  goKeys: string;
  /** Blocks listed by the module; `null` lists every kind. */
  kind: BlockKind | null;
  /** What `c` creates from this module. */
  creates: BlockKind | null;
  emptyHint: string;
}

export const MODULES: ModuleMeta[] = [
  {
    id: "home",
    get label() {
      return t("Home");
    },
    icon: House,
    goKeys: "g h",
    kind: null,
    creates: "doc",
    get emptyHint() {
      return t("Nothing recent. Create a doc or a task to get started.");
    },
  },
  {
    id: "search",
    get label() {
      return t("Search");
    },
    icon: Search,
    goKeys: "/",
    kind: null,
    creates: null,
    get emptyHint() {
      return t("Recently opened blocks show up here.");
    },
  },
  {
    id: "mail",
    get label() {
      return t("Mail");
    },
    icon: Mail,
    goKeys: "g m",
    kind: "mail_thread",
    creates: null,
    get emptyHint() {
      return t("No threads.");
    },
  },
  {
    id: "whatsapp",
    label: "WhatsApp",
    icon: MessageCircle,
    goKeys: "g w",
    kind: null,
    creates: null,
    get emptyHint() {
      return t("No chats yet.");
    },
  },
  {
    id: "telegram",
    label: "Telegram",
    icon: Send,
    goKeys: "g e",
    kind: null,
    creates: null,
    get emptyHint() {
      return t("No chats yet.");
    },
  },
  {
    id: "calendar",
    get label() {
      return t("Calendar");
    },
    icon: Calendar,
    goKeys: "g c",
    kind: null,
    creates: null,
    get emptyHint() {
      return t("Nothing scheduled.");
    },
  },
  {
    id: "docs",
    get label() {
      return t("Docs");
    },
    icon: FileText,
    goKeys: "g d",
    kind: "doc",
    creates: "doc",
    get emptyHint() {
      return t("No docs yet.");
    },
  },
  {
    id: "drive",
    get label() {
      return t("Drive");
    },
    icon: HardDrive,
    goKeys: "g v",
    kind: null,
    creates: null,
    get emptyHint() {
      return t("No files yet.");
    },
  },
  {
    id: "tasks",
    get label() {
      return t("Tasks");
    },
    icon: SquareCheck,
    goKeys: "g t",
    kind: "task",
    creates: "task",
    get emptyHint() {
      return t("No tasks yet.");
    },
  },
  {
    id: "forges",
    get label() {
      return t("Forges");
    },
    icon: GitPullRequest,
    goKeys: "g f",
    kind: null,
    creates: null,
    get emptyHint() {
      return t("Nothing waiting for you.");
    },
  },
  {
    id: "agent",
    get label() {
      return t("Agent");
    },
    icon: Sparkles,
    goKeys: "g a",
    kind: "agent_chat",
    creates: null,
    get emptyHint() {
      return t("No conversations.");
    },
  },
];

/** Tasks and Docs share the Notes rail entry and sidebar; each keeps its own route (ADR 0035). */
export const isNotes = (id: ModuleId | undefined): boolean => id === "tasks" || id === "docs";

/** Notes opens on Tasks, its first entry, and shares its shortcut. */
const NOTES: Pick<ModuleMeta, "id" | "label" | "icon" | "goKeys"> = {
  id: "tasks",
  get label() {
    return t("Notes");
  },
  icon: FileText,
  goKeys: "g t",
};

/** Messages stands for WhatsApp and Telegram; the rail opens the app last shown (ADR 0068). */
const MESSAGES: Pick<ModuleMeta, "id" | "label" | "icon" | "goKeys"> = {
  id: "whatsapp",
  get label() {
    return t("Messages");
  },
  icon: MessagesSquare,
  goKeys: "g w",
};

/** The rail: every module, with Notes in place of Docs and Tasks, Messages for the chat apps. */
export const RAIL_MODULES = MODULES.flatMap((module) => {
  if (module.id === "docs") return [NOTES];
  if (module.id === "whatsapp") return [MESSAGES];
  return module.id === "tasks" || module.id === "telegram" ? [] : [module];
});

export function moduleMeta(id: ModuleId): ModuleMeta {
  return MODULES.find((module) => module.id === id) ?? (MODULES[0] as ModuleMeta);
}

export function moduleForKind(kind: BlockKind): ModuleId {
  if (kind === "doc") return "docs";
  if (kind === "task") return "tasks";
  if (kind === "mail" || kind === "mail_thread") return "mail";
  if (kind === "issue" || kind === "pull_request") return "forges";
  return "home";
}
