import { type Component, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { t } from "../i18n";
import { SheetFile } from "../sheet/SheetFile";
import { EmptyState } from "../ui/Feedback";
import { BaseView } from "./BaseView";
import { type PlainKind, plainKindOf } from "./plain-files";

export interface FileViewProps {
  vault: string;
  path: string;
  paneIndex: number;
  focused: boolean;
}

/** The view each plain file kind opens in; a kind without one shows a notice. */
const VIEWS: Partial<Record<PlainKind, Component<FileViewProps>>> = {
  base: BaseView,
  csv: SheetFile,
};

export function FileView(props: FileViewProps): JSX.Element {
  const view = () => {
    const kind = plainKindOf(props.path);
    return kind ? VIEWS[kind] : undefined;
  };
  return (
    <Show
      when={view()}
      fallback={<EmptyState title={t("Orbit can't open this file yet")} message={props.path} />}
    >
      {(component) => <Dynamic component={component()} {...props} />}
    </Show>
  );
}
