import { type Component, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { t } from "../i18n";
import { EmptyState } from "../ui/Feedback";
import { BaseView } from "./BaseView";
import { openInItsApp, type PlainKind, plainKindOf } from "./plain-files";

export interface FileViewProps {
  vault: string;
  path: string;
  paneIndex: number;
  focused: boolean;
}

/** The view each plain file kind opens in; a kind without one opens in its own app. */
const VIEWS: Partial<Record<PlainKind, Component<FileViewProps>>> = {
  base: BaseView,
};

export function FileView(props: FileViewProps): JSX.Element {
  const view = () => {
    const kind = plainKindOf(props.path);
    return kind ? VIEWS[kind] : undefined;
  };
  return (
    <Show
      when={view()}
      fallback={
        <EmptyState
          title={t("This file opens in its own app")}
          message={props.path}
          action={{ label: t("Open"), run: () => void openInItsApp(props.vault, props.path) }}
        />
      }
    >
      {(component) => <Dynamic component={component()} {...props} />}
    </Show>
  );
}
