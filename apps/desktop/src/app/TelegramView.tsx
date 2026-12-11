import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import Paperclip from "lucide-solid/icons/paperclip";
import SendHorizontal from "lucide-solid/icons/send-horizontal";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { commands, type HandedFile, type TelegramChat, type TelegramMessage } from "../bindings";
import { intlLocale, t } from "../i18n";
import { iconButton, NO_TEXT_ASSIST, smallButton } from "../ui/inputs";
import { openApps } from "./AppsSettings";
import { AttachmentPreview, createPendingFiles } from "./AttachmentPreview";
import { ready } from "./blocks";
import { dropZone } from "./drop";
import { errorMessage } from "./errors";
import { focusPaneIfIdle, setSidebarOpen, showError, sidebarOpen } from "./state";
import { TelegramAvatar } from "./TelegramAvatar";
import {
  at,
  mediaLabel,
  telegramChat,
  telegramMessagesVersion,
  typingLabel,
  useTelegramChats,
} from "./telegram";

function ShowSidebarButton(): JSX.Element {
  return (
    <Show when={!sidebarOpen()}>
      <button
        type="button"
        aria-label={t("Show the sidebar")}
        title={t("Show the sidebar")}
        onClick={() => setSidebarOpen(true)}
        class={`${iconButton} size-6`}
      >
        <PanelLeftOpen size={13} />
      </button>
    </Show>
  );
}

function Bubble(props: { message: TelegramMessage; group: boolean }): JSX.Element {
  const time = () =>
    new Intl.DateTimeFormat(intlLocale(), { hour: "2-digit", minute: "2-digit" }).format(
      at(props.message.at),
    );
  return (
    <div
      class="flex max-w-[75%] flex-col gap-0.5 rounded-2xl px-3 py-1.5"
      classList={{
        "self-end bg-accent/15": props.message.outgoing,
        "self-start bg-elev-2": !props.message.outgoing,
      }}
    >
      <Show when={props.group && props.message.sender}>
        <span class="text-xs font-medium text-accent">{props.message.sender}</span>
      </Show>
      <Show when={props.message.media}>
        {(media) => <span class="text-xs text-muted italic">{mediaLabel(media())}</span>}
      </Show>
      <Show when={props.message.text}>
        <p class="break-words whitespace-pre-wrap">{props.message.text}</p>
      </Show>
      <span class="self-end text-[0.625rem] text-muted">{time()}</span>
    </div>
  );
}

function Composer(props: { chat: number; name: string }): JSX.Element {
  const [text, setText] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const files = createPendingFiles();
  // The composer's text goes as the caption of the first file only.
  const sendFiles = async (handed: HandedFile[]) => {
    files.close();
    if (sending()) return;
    setSending(true);
    try {
      const caption = text().trim();
      for (const [index, file] of handed.entries()) {
        await commands.telegramSendFile(props.chat, file.path, index === 0 ? caption : "");
        if (index === 0) setText("");
      }
    } catch (failure) {
      showError(failure, t("Couldn't send the file."));
    } finally {
      setSending(false);
    }
  };
  const attachDropped = (paths: string[]) => void files.review(commands.droppedFiles(paths));
  const send = async () => {
    const message = text().trim();
    if (!message || sending()) return;
    setSending(true);
    try {
      await commands.telegramSend(props.chat, message);
      setText("");
    } catch (failure) {
      showError(failure, t("Couldn't send the message."));
    } finally {
      setSending(false);
    }
  };
  return (
    <div
      ref={(element) => dropZone(element, attachDropped)}
      class="flex items-end gap-2 border-t border-border p-2"
    >
      <button
        type="button"
        aria-label={t("Attach a file")}
        title={t("Attach a file")}
        disabled={sending()}
        onClick={() => void files.review(commands.pickFiles())}
        class={`${iconButton} size-8 shrink-0`}
      >
        <Paperclip size={15} />
      </button>
      <textarea
        {...NO_TEXT_ASSIST}
        aria-label={t("Message")}
        placeholder={t("Write a message…")}
        rows={1}
        value={text()}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
        class="block max-h-40 min-h-8 flex-1 resize-none rounded-md border border-border bg-bg px-2.5 py-1.5 text-text placeholder:text-muted focus:border-accent focus:outline-none"
      />
      <button
        type="button"
        aria-label={t("Send")}
        title={t("Send")}
        disabled={!text().trim() || sending()}
        onClick={() => void send()}
        class="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-contrast disabled:bg-elev-2 disabled:text-muted"
      >
        <SendHorizontal size={15} />
      </button>
      <AttachmentPreview
        files={files.pending()}
        chatName={props.name}
        caption={text().trim()}
        onSend={(handed) => void sendFiles(handed)}
        onCancel={files.close}
      />
    </div>
  );
}

function ChatPane(props: { chat: TelegramChat }): JSX.Element {
  let scroller: HTMLDivElement | undefined;
  // A memo: the chat list reloads with new objects, and only a new id should reload messages.
  const id = createMemo(() => props.chat.id ?? 0);
  const [messages] = createResource(
    () => ({ chat: id(), version: telegramMessagesVersion() }),
    ({ chat }) => commands.telegramMessages(chat),
  );
  const group = () => id() < 0;
  // Read only while the user can see it: Telegram tells the sender.
  const [windowFocused, setWindowFocused] = createSignal(document.hasFocus());
  onMount(() => {
    const focus = () => setWindowFocused(true);
    const blur = () => setWindowFocused(false);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    onCleanup(() => {
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
    });
  });

  createEffect(
    on(
      () => ready(messages),
      (loaded) => {
        if (loaded) {
          queueMicrotask(() => {
            if (scroller) scroller.scrollTop = scroller.scrollHeight;
          });
        }
      },
    ),
  );

  createEffect(() => {
    if (props.chat.unread > 0 && windowFocused()) {
      commands
        .telegramMarkRead(id())
        .catch((error: unknown) => console.warn("cannot mark the chat read", error));
    }
  });

  return (
    <section aria-label={props.chat.name} class="flex h-full min-w-0 flex-col">
      <header class="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <ShowSidebarButton />
        <TelegramAvatar chat={props.chat} size={26} />
        <h2 class="truncate font-medium">{props.chat.name}</h2>
      </header>
      <div ref={scroller} class="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-4">
        <Show when={messages.error}>
          <p role="alert" class="m-auto text-muted">
            {errorMessage(messages.error, t("Couldn't load the messages."))}
          </p>
        </Show>
        <For each={ready(messages)}>
          {(message) => <Bubble message={message} group={group()} />}
        </For>
      </div>
      <p aria-live="polite" class="h-5 shrink-0 truncate px-4 text-xs text-muted italic">
        {typingLabel(props.chat) ?? ""}
      </p>
      <Composer chat={id()} name={props.chat.name} />
    </section>
  );
}

/** The Telegram module: the open chat; the chat list lives in the sidebar. */
export function TelegramView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  const { status, signedIn, chats } = useTelegramChats();
  const open = () => (ready(chats) ?? []).find((chat) => chat.id === telegramChat());

  createEffect(() => {
    if (chats.state === "ready" && props.focused) {
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }
  });

  return (
    <Show
      when={signedIn()}
      fallback={
        <Show when={status.state === "ready"}>
          <div class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-muted">
            <p>{t("Connect your Telegram account to read and answer your chats here.")}</p>
            <button type="button" class={smallButton} onClick={() => openApps("telegram")}>
              {t("Connect Telegram")}
            </button>
          </div>
        </Show>
      }
    >
      <Show
        when={open()}
        fallback={
          <div class="flex h-full flex-col">
            <div class="flex h-12 shrink-0 items-center px-4">
              <ShowSidebarButton />
            </div>
            <p class="m-auto p-6 text-muted">{t("Pick a chat to read it.")}</p>
          </div>
        }
      >
        {(chat) => <ChatPane chat={chat()} />}
      </Show>
    </Show>
  );
}
