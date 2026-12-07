import Bot from "lucide-solid/icons/bot";
import CalendarDays from "lucide-solid/icons/calendar-days";
import FileText from "lucide-solid/icons/file-text";
import FolderGit from "lucide-solid/icons/folder-git-2";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import House from "lucide-solid/icons/house";
import Mail from "lucide-solid/icons/mail";
import Search from "lucide-solid/icons/search";
import SquareCheck from "lucide-solid/icons/square-check";
import type { JSX } from "solid-js";
import type { BlockKind } from "../bindings";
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
    label: "Home",
    icon: House,
    goKeys: "g h",
    kind: null,
    creates: "doc",
    emptyHint: "Nothing recent. Create a doc or a task to get started.",
  },
  {
    id: "search",
    label: "Search",
    icon: Search,
    goKeys: "/",
    kind: null,
    creates: null,
    emptyHint: "Recently opened blocks show up here.",
  },
  {
    id: "mail",
    label: "Mail",
    icon: Mail,
    goKeys: "g m",
    kind: "mail_thread",
    creates: null,
    emptyHint: "No threads.",
  },
  {
    id: "calendar",
    label: "Calendar",
    icon: CalendarDays,
    goKeys: "g c",
    kind: null,
    creates: null,
    emptyHint: "Nothing scheduled.",
  },
  {
    id: "docs",
    label: "Docs",
    icon: FileText,
    goKeys: "g d",
    kind: "doc",
    creates: "doc",
    emptyHint: "No docs yet.",
  },
  {
    id: "tasks",
    label: "Tasks",
    icon: SquareCheck,
    goKeys: "g t",
    kind: "task",
    creates: "task",
    emptyHint: "No tasks yet.",
  },
];

MODULES.push({
  id: "forges",
  label: "Forges",
  icon: GitPullRequest,
  goKeys: "g f",
  kind: null,
  creates: null,
  emptyHint: "Nothing waiting for you.",
});

MODULES.push({
  id: "repos",
  label: "Repos",
  icon: FolderGit,
  goKeys: "g r",
  kind: null,
  creates: null,
  emptyHint: "Add a Git repository.",
});

MODULES.push({
  id: "agents",
  label: "Agents",
  icon: Bot,
  goKeys: "g a",
  kind: "agent_chat",
  creates: null,
  emptyHint: "Write what you want to do.",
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
