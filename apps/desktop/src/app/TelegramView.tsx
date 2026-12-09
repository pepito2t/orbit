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
import { commands, type TelegramChat, type TelegramMessage } from "../bindings";
import { intlLocale, t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { NO_TEXT_ASSIST, smallButton } from "../ui/inputs";
import { List } from "../ui/List";
import { openApps } from "./AppsSettings";
import { loadState, ready } from "./blocks";
import { errorMessage } from "./errors";
import { focusPaneIfIdle, showError } from "./state";
import {
  mediaLabel,
  messagePreview,
  setTelegramChat,
  telegramChat,
  telegramMessagesVersion,
  telegramVersion,
} from "./telegram";
import { relativeTime } from "./time-groups";

const at = (seconds: number | null) => new Date((seconds ?? 0) * 1000);

function ChatRow(props: { chat: TelegramChat }): JSX.Element {
  return (
    <div class="flex w-full min-w-0 items-center gap-2.5">
      <Avatar name={props.chat.name} size={32} />
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="flex items-center gap-2">
          <span class="truncate font-medium">{props.chat.name}</span>
          <Show when={props.chat.last}>
            {(last) => (
              <span class="ml-auto shrink-0 text-xs text-muted">{relativeTime(at(last().at))}</span>
            )}
          </Show>
        </div>
        <div class="flex items-center gap-2">
          <span class="truncate text-xs text-muted">
            {props.chat.last ? messagePreview(props.chat.last) : ""}
          </span>
          <Show when={props.chat.unread > 0}>
            <span
              class="ml-auto flex min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[0.625rem] leading-4 font-medium"
              classList={{
                "bg-accent text-accent-contrast": !props.chat.muted,
                "bg-elev-2 text-muted": props.chat.muted,
              }}
            >
              {props.chat.unread > 99 ? "99+" : props.chat.unread}
            </span>
          </Show>
        </div>
      </div>
    </div>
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

function Composer(props: { chat: number }): JSX.Element {
  const [text, setText] = createSignal("");
  const [sending, setSending] = createSignal(false);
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
    <div class="flex items-end gap-2 border-t border-border p-2">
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
    <section aria-label={props.chat.name} class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <Avatar name={props.chat.name} size={26} />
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
      <Composer chat={id()} />
    </section>
  );
}

/** The Telegram module: the chat list, and the open chat beside it. */
export function TelegramView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  const [status] = createResource(telegramVersion, () => commands.telegramStatus());
  const signedIn = () => ready(status)?.signed_in === true;
  const [chats, { refetch }] = createResource(
    () => signedIn() && telegramVersion() + 1,
    () => commands.telegramChats(),
  );
  const items = () => ready(chats) ?? [];
  const selected = createMemo(() => {
    const index = items().findIndex((chat) => chat.id === telegramChat());
    return index === -1 ? 0 : index;
  });
  const open = () => items().find((chat) => chat.id === telegramChat());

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
      <div class="flex h-full min-h-0">
        <section aria-label="Telegram" class="flex w-80 shrink-0 flex-col border-r border-border">
          <List
            items={items()}
            {...loadState(chats, refetch)}
            label={t("Chats")}
            rowHeight={56}
            selectedIndex={selected()}
            onSelect={(index) => setTelegramChat(items()[index]?.id ?? null)}
            onOpen={(index) => setTelegramChat(items()[index]?.id ?? null)}
            renderRow={(chat) => <ChatRow chat={chat} />}
            empty={
              <Show when={chats.state === "ready"}>
                <p class="p-6 text-center text-muted">{t("No chats yet.")}</p>
              </Show>
            }
          />
        </section>
        <Show
          when={open()}
          fallback={
            <div class="flex flex-1 items-center justify-center p-6 text-muted">
              {t("Pick a chat to read it.")}
            </div>
          }
        >
          {(chat) => <ChatPane chat={chat()} />}
        </Show>
      </div>
    </Show>
  );
}
