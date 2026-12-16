import { FR_A } from "./fr-a";
import { FR_AI_AGENTS } from "./fr-ai-agents";
import { FR_APPLE_NOTES } from "./fr-apple-notes";
import { FR_B } from "./fr-b";
import { FR_CALENDAR } from "./fr-calendar";
import { FR_CODE } from "./fr-code";
import { FR_CONNECTIONS } from "./fr-connections";
import { FR_DRIVE } from "./fr-drive";
import { FR_FORGE_ACTIONS } from "./fr-forge-actions";
import { FR_FORGE_CLI } from "./fr-forge-cli";
import { FR_FORGE_DETAIL } from "./fr-forge-detail";
import { FR_FORGES_MATCH } from "./fr-forges-match";
import { FR_GITLAB_SIGN_IN } from "./fr-gitlab-sign-in";
import { FR_HOME } from "./fr-home";
import { FR_MAIL } from "./fr-mail";
import { FR_MAIL_FOLDERS } from "./fr-mail-folders";
import { FR_MAIL_INVITE } from "./fr-mail-invite";
import { FR_MAIL_RULES } from "./fr-mail-rules";
import { FR_MAIL_SEARCH } from "./fr-mail-search";
import { FR_MAIL_SELECT } from "./fr-mail-select";
import { FR_MAIL_SEND } from "./fr-mail-send";
import { FR_MEETING_NOTES } from "./fr-meeting-notes";
import { FR_MEETINGS } from "./fr-meetings";
import { FR_MOUSE } from "./fr-mouse";
import { FR_NOTES_BASES } from "./fr-notes-bases";
import { FR_NOTES_EDITOR } from "./fr-notes-editor";
import { FR_NOTES_FILES } from "./fr-notes-files";
import { FR_NOTES_TASKS } from "./fr-notes-tasks";
import { FR_NOTES_TREE } from "./fr-notes-tree";
import { FR_NOTIFICATIONS } from "./fr-notifications";
import { FR_PIPELINES } from "./fr-pipelines";
import { FR_PROVIDERS } from "./fr-providers";
import { FR_REDESIGN_AGENT } from "./fr-redesign-agent";
import { FR_REMOTE_FOLDERS } from "./fr-remote-folders";
import { FR_REVIEW } from "./fr-review";
import { FR_RUST } from "./fr-rust";
import { FR_SETTINGS } from "./fr-settings";
import { FR_SETTINGS_DATA } from "./fr-settings-data";
import { FR_SETTINGS_MATCH } from "./fr-settings-match";
import { FR_SETTINGS_NOTIFY } from "./fr-settings-notify";
import { FR_SETTINGS_PROFILE } from "./fr-settings-profile";
import { FR_SHEETS } from "./fr-sheets";
import { FR_TELEGRAM } from "./fr-telegram";
import { FR_TRELLO } from "./fr-trello";
import { FR_WHATSAPP } from "./fr-whatsapp";

/** French texts, keyed by the English text they translate. */
export const FR: Readonly<Record<string, string>> = {
  ...FR_SETTINGS,
  ...FR_SETTINGS_DATA,
  ...FR_APPLE_NOTES,
  ...FR_SETTINGS_NOTIFY,
  ...FR_SETTINGS_PROFILE,
  ...FR_SETTINGS_MATCH,
  ...FR_RUST,
  ...FR_NOTES_TREE,
  ...FR_AI_AGENTS,
  ...FR_CALENDAR,
  ...FR_DRIVE,
  ...FR_REVIEW,
  ...FR_FORGE_ACTIONS,
  ...FR_FORGE_DETAIL,
  ...FR_FORGES_MATCH,
  ...FR_PIPELINES,
  ...FR_TELEGRAM,
  ...FR_TRELLO,
  ...FR_SHEETS,
  ...FR_WHATSAPP,
  ...FR_MAIL,
  ...FR_MAIL_INVITE,
  ...FR_MAIL_RULES,
  ...FR_MAIL_SEARCH,
  ...FR_MAIL_SELECT,
  ...FR_MAIL_FOLDERS,
  ...FR_MAIL_SEND,
  ...FR_MEETING_NOTES,
  ...FR_MEETINGS,
  ...FR_NOTES_EDITOR,
  ...FR_NOTES_BASES,
  ...FR_NOTES_FILES,
  ...FR_REMOTE_FOLDERS,
  ...FR_MOUSE,
  ...FR_NOTIFICATIONS,
  ...FR_NOTES_TASKS,
  ...FR_PROVIDERS,
  ...FR_REDESIGN_AGENT,
  ...FR_CONNECTIONS,
  ...FR_GITLAB_SIGN_IN,
  ...FR_FORGE_CLI,
  ...FR_HOME,
  ...FR_CODE,
  ...FR_B,
  ...FR_A,
};
