import type { SimpleIcon } from "simple-icons";
import { For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { Avatar } from "./Avatar";
import { brandFill } from "./BrandIcon";

export interface SwitchableAccount {
  id: string;
  name: string;
  /** Shown under the name in the tooltip (the address, the login…). */
  detail?: string;
  avatar?: string | null;
  /** Small count on the avatar (unread…); hidden at 0. */
  badge?: number;
  /** The service's logo in the avatar's corner, when accounts come from several. */
  brand?: SimpleIcon;
}

/**
 * One avatar per account, plus "All": a click (or `[` / `]` from the list) switches at once.
 * Shown only when there is something to switch between.
 */
export function AccountSwitcher(props: {
  accounts: readonly SwitchableAccount[];
  /** `null`: every account. */
  selected: string | null;
  onSelect: (id: string | null) => void;
  label: string;
}): JSX.Element {
  const ring = (active: boolean) =>
    active ? "ring-2 ring-accent ring-offset-2 ring-offset-bg" : "opacity-70 hover:opacity-100";

  return (
    <Show when={props.accounts.length > 1}>
      <fieldset class="flex items-center gap-2.5">
        <legend class="sr-only">{props.label}</legend>
        <button
          type="button"
          aria-pressed={props.selected === null}
          aria-label={t("All accounts")}
          title={t("All accounts")}
          onClick={() => props.onSelect(null)}
          class={`relative flex h-7 items-center rounded-full transition-opacity ${ring(props.selected === null)}`}
        >
          <For each={props.accounts.slice(0, 3)}>
            {(account, index) => (
              <span class="-ml-2 first:ml-0" style={{ "z-index": 3 - index() }}>
                <Avatar name={account.name} src={account.avatar} size={22} />
              </span>
            )}
          </For>
        </button>
        <span class="h-5 w-px bg-border" />
        <For each={props.accounts}>
          {(account) => (
            <button
              type="button"
              aria-pressed={props.selected === account.id}
              aria-label={account.detail ?? account.name}
              title={account.detail ? `${account.name}\n${account.detail}` : account.name}
              onClick={() => props.onSelect(account.id)}
              class={`relative rounded-full transition-opacity ${ring(props.selected === account.id)}`}
            >
              <Avatar name={account.name} src={account.avatar} size={26} />
              <Show when={(account.badge ?? 0) > 0}>
                <span class="absolute -right-1 -top-1 min-w-4 rounded-full bg-accent px-1 text-center text-[0.625rem] leading-4 text-accent-contrast">
                  {(account.badge ?? 0) > 99 ? "99+" : account.badge}
                </span>
              </Show>
              <Show when={account.brand}>
                {(icon) => (
                  <span
                    data-brand={icon().slug}
                    class="absolute -bottom-1 -right-1 flex size-3.5 items-center justify-center rounded-full bg-elev-2 ring-2 ring-bg"
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      width="9"
                      height="9"
                      fill={brandFill(icon().hex)}
                    >
                      <path d={icon().path} />
                    </svg>
                  </span>
                )}
              </Show>
            </button>
          )}
        </For>
      </fieldset>
    </Show>
  );
}

/** `]` / `[`: the next / previous entry, "All" included, wrapping around. */
export function cycleAccount(
  accounts: readonly SwitchableAccount[],
  selected: string | null,
  step: 1 | -1,
): string | null {
  const order: (string | null)[] = [null, ...accounts.map((account) => account.id)];
  const at = Math.max(0, order.indexOf(selected));
  return order[(at + step + order.length) % order.length] ?? null;
}
