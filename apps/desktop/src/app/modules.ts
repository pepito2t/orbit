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
    label: "Accueil",
    icon: House,
    goKeys: "g h",
    kind: null,
    creates: "doc",
    emptyHint: "Rien de récent. Crée un doc ou une tâche pour commencer.",
  },
  {
    id: "search",
    label: "Recherche",
    icon: Search,
    goKeys: "/",
    kind: null,
    creates: null,
    emptyHint: "Les blocs ouverts récemment apparaissent ici.",
  },
  {
    id: "mail",
    label: "Mail",
    icon: Mail,
    goKeys: "g m",
    kind: "mail_thread",
    creates: null,
    emptyHint: "Aucune conversation.",
  },
  {
    id: "calendar",
    label: "Calendrier",
    icon: CalendarDays,
    goKeys: "g c",
    kind: null,
    creates: null,
    emptyHint: "Rien de prévu.",
  },
  {
    id: "docs",
    label: "Documents",
    icon: FileText,
    goKeys: "g d",
    kind: "doc",
    creates: "doc",
    emptyHint: "Aucun doc pour l'instant.",
  },
  {
    id: "tasks",
    label: "Tâches",
    icon: SquareCheck,
    goKeys: "g t",
    kind: "task",
    creates: "task",
    emptyHint: "Aucune tâche pour l'instant.",
  },
];

MODULES.push({
  id: "forges",
  label: "Forges",
  icon: GitPullRequest,
  goKeys: "g f",
  kind: null,
  creates: null,
  emptyHint: "Rien qui t'attende.",
});

MODULES.push({
  id: "repos",
  label: "Dépôts",
  icon: FolderGit,
  goKeys: "g r",
  kind: null,
  creates: null,
  emptyHint: "Ajoute un dépôt Git.",
});

MODULES.push({
  id: "agents",
  label: "Agents",
  icon: Bot,
  goKeys: "g a",
  kind: "agent_chat",
  creates: null,
  emptyHint: "Écris ce que tu veux faire.",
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
