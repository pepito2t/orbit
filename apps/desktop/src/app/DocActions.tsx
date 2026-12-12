import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Copy from "lucide-solid/icons/copy";
import FileDown from "lucide-solid/icons/file-down";
import Share2 from "lucide-solid/icons/share-2";
import Star from "lucide-solid/icons/star";
import type { JSX } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { copyText } from "../ui/clipboard";
import { iconButton, menuContent, menuItem, smallButton } from "../ui/inputs";
import { notifyDataChanged } from "./blocks";
import { showError, showToast } from "./state";

interface DocActionsProps {
  id: string;
  title: string;
  favorite: boolean;
  markdown: string | undefined;
}

/** Share (copy the text, or save it as a Markdown file) and the favourite star of a doc. */
export function DocActions(props: DocActionsProps): JSX.Element {
  const copyMarkdown = async () => {
    const copied = await copyText(`# ${props.title}\n\n${props.markdown ?? ""}`);
    if (copied) showToast(t("Copied as Markdown."), "info");
    else showToast(t("Couldn't copy."), "error");
  };
  const saveFile = () =>
    commands
      .exportMarkdown(props.id)
      .catch((error: unknown) => showError(error, t("Couldn't export Markdown.")));
  const toggleFavorite = async () => {
    try {
      await commands.setFavorite(props.id, !props.favorite);
      notifyDataChanged();
    } catch (error) {
      showError(error, t("Couldn't change the favourite."));
    }
  };

  return (
    <div class="flex items-center gap-1">
      <button
        type="button"
        aria-pressed={props.favorite}
        aria-label={props.favorite ? t("Remove from favourites") : t("Add to favourites")}
        title={props.favorite ? t("Remove from favourites") : t("Add to favourites")}
        onClick={() => void toggleFavorite()}
        class={`${iconButton} size-7`}
      >
        <Star size={15} class={props.favorite ? "fill-current text-accent" : undefined} />
      </button>
      <DropdownMenu>
        <DropdownMenu.Trigger class={smallButton}>
          <Share2 size={13} />
          {t("Share")}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class={menuContent}>
            <DropdownMenu.Item
              class={menuItem}
              disabled={props.markdown === undefined}
              onSelect={() => void copyMarkdown()}
            >
              <Copy size={14} class="text-muted" />
              {t("Copy as Markdown")}
            </DropdownMenu.Item>
            <DropdownMenu.Item class={menuItem} onSelect={() => void saveFile()}>
              <FileDown size={14} class="text-muted" />
              {t("Save as Markdown file…")}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
    </div>
  );
}
