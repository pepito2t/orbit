import { createResource, type JSX } from "solid-js";
import type { WhatsAppChat } from "../bindings";
import { Avatar } from "../ui/Avatar";
import { chatTint } from "./messaging";
import { whatsappPhoto } from "./whatsapp";

/** The chat's profile photo, with its initials until it loads or when there is none. */
export function WhatsAppAvatar(props: { chat: WhatsAppChat; size: number }): JSX.Element {
  const [photo] = createResource(() => props.chat.id, whatsappPhoto);
  return (
    <Avatar
      name={props.chat.name}
      src={photo.latest}
      size={props.size}
      tint={chatTint(props.chat.id)}
    />
  );
}
