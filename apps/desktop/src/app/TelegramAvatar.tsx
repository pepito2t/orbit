import { createResource, type JSX } from "solid-js";
import type { TelegramChat } from "../bindings";
import { Avatar } from "../ui/Avatar";
import { chatTint } from "./messaging";
import { telegramPhoto } from "./telegram";

/** The chat's profile photo, with its initials until it loads or when there is none. */
export function TelegramAvatar(props: { chat: TelegramChat; size: number }): JSX.Element {
  const [photo] = createResource(() => props.chat, telegramPhoto);
  return (
    <Avatar
      name={props.chat.name}
      src={photo.latest}
      size={props.size}
      square
      tint={chatTint(String(props.chat.id ?? props.chat.name))}
    />
  );
}
