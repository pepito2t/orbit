import Check from "lucide-solid/icons/check";
import FileText from "lucide-solid/icons/file-text";
import FolderOpen from "lucide-solid/icons/folder-open";
import KeyRound from "lucide-solid/icons/key-round";
import Lock from "lucide-solid/icons/lock";
import MousePointer2 from "lucide-solid/icons/mouse-pointer-2";
import ShieldCheck from "lucide-solid/icons/shield-check";
import { For, type JSX, Match, Switch } from "solid-js";
import { t } from "../i18n";
import { OrbitMark } from "../ui/OrbitMark";
import type { Scene } from "./guides";

const surface = "rounded-xl border border-border bg-elev-1 shadow-2xl";

/** The decorative 3D scene of a guide step; the step's text says the same in words. */
export function GuideScene(props: { scene: Scene }): JSX.Element {
  return (
    <div aria-hidden="true" class="guide-stage flex h-full w-full items-center justify-center">
      <Switch>
        <Match when={props.scene.kind === "browser" && props.scene}>
          {(scene) => <Browser {...scene()} />}
        </Match>
        <Match when={props.scene.kind === "key" && props.scene}>
          {(scene) => <KeyIntoKeychain label={scene().label} />}
        </Match>
        <Match when={props.scene.kind === "code" && props.scene}>
          {(scene) => <DeviceCode code={scene().code} />}
        </Match>
        <Match when={props.scene.kind === "folder" && props.scene}>
          {(scene) => <Folder files={scene().files} />}
        </Match>
        <Match when={props.scene.kind === "terminal" && props.scene}>
          {(scene) => <Terminal command={scene().command} />}
        </Match>
        <Match when={props.scene.kind === "toggle" && props.scene}>
          {(scene) => <Toggle label={scene().label} />}
        </Match>
        <Match when={props.scene.kind === "done" && props.scene}>
          {(scene) => <Done label={scene().label} />}
        </Match>
      </Switch>
    </div>
  );
}

/** A tilted browser window; the cursor travels to the button and presses it. */
function Browser(props: { url: string; crumbs: string[]; button: string }): JSX.Element {
  return (
    <div class={`guide-float w-80 ${surface}`}>
      <div class="flex items-center gap-1.5 border-b border-border px-3 py-2">
        <span class="size-2 rounded-full bg-window-close" />
        <span class="size-2 rounded-full bg-window-minimize" />
        <span class="size-2 rounded-full bg-window-zoom" />
        <span class="ml-2 flex-1 truncate rounded-md bg-hover px-2 py-0.5 font-mono text-[0.625rem] text-muted">
          {props.url}
        </span>
      </div>
      <div class="flex flex-col gap-3 p-4" style={{ transform: "translateZ(24px)" }}>
        <div class="flex flex-wrap items-center gap-1 text-[0.625rem] text-muted">
          <For each={props.crumbs}>
            {(crumb, index) => (
              <>
                <span classList={{ "font-medium text-text": index() === props.crumbs.length - 1 }}>
                  {t(crumb)}
                </span>
                {index() < props.crumbs.length - 1 ? <span>›</span> : null}
              </>
            )}
          </For>
        </div>
        <span class="h-2 w-4/5 rounded bg-hover" />
        <span class="h-2 w-3/5 rounded bg-hover" />
        <span class="h-2 w-2/3 rounded bg-hover" />
        <div class="relative mt-1 self-end">
          <span class="guide-pulse block rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-accent-contrast">
            {t(props.button)}
          </span>
          <MousePointer2
            size={22}
            class="guide-cursor absolute top-3 left-1/2 fill-text text-bg drop-shadow"
          />
        </div>
      </div>
    </div>
  );
}

/** A secret leaves its card and drops into the system keychain, which glows. */
function KeyIntoKeychain(props: { label: string }): JSX.Element {
  return (
    <div class="guide-float relative flex items-center gap-14">
      <div
        class={`flex w-36 flex-col gap-2 p-3 ${surface}`}
        style={{ transform: "translateZ(10px)" }}
      >
        <span class="text-[0.625rem] text-muted">{t(props.label)}</span>
        <span class="font-mono text-sm tracking-widest">••••••••</span>
      </div>
      <div class="relative">
        <div
          class={`guide-lock flex size-24 flex-col items-center justify-center gap-1 ${surface}`}
          style={{ transform: "translateZ(30px)" }}
        >
          <Lock size={26} class="text-accent" />
          <span class="text-[0.625rem] text-muted">{t("Keychain")}</span>
        </div>
        <KeyRound size={26} class="guide-key absolute top-8 left-9 text-accent" />
      </div>
    </div>
  );
}

/** A code card turning over to show it was accepted. */
function DeviceCode(props: { code: string }): JSX.Element {
  return (
    <div class="guide-float">
      <div class="guide-flip relative h-28 w-56">
        <div
          class={`absolute inset-0 flex flex-col items-center justify-center gap-1 ${surface}`}
          style={{ "backface-visibility": "hidden" }}
        >
          <span class="text-[0.625rem] text-muted">{t("Code to enter")}</span>
          <span class="font-mono text-2xl font-semibold tracking-[0.2em]">{props.code}</span>
        </div>
        <div
          class={`absolute inset-0 flex flex-col items-center justify-center gap-1 ${surface}`}
          style={{ "backface-visibility": "hidden", transform: "rotateY(180deg)" }}
        >
          <ShieldCheck size={30} class="text-accent" />
          <span class="text-xs">{t("Authorized")}</span>
        </div>
      </div>
    </div>
  );
}

/** A folder opening; its files rise out of it, one after the other. */
function Folder(props: { files: string[] }): JSX.Element {
  return (
    <div class="guide-float relative flex size-56 items-end justify-center pb-6">
      <For each={props.files}>
        {(file, index) => (
          <div
            class={`guide-pop absolute flex items-center gap-1.5 px-2.5 py-1.5 text-xs ${surface}`}
            style={{
              "--z": `${30 + index() * 18}px`,
              "--y": `${-70 - index() * 34}px`,
              "animation-delay": `${index() * 0.25}s`,
              bottom: "70px",
            }}
          >
            <FileText size={12} class="text-muted" /> {file}
          </div>
        )}
      </For>
      <FolderOpen
        size={96}
        stroke-width={1.2}
        class="text-accent"
        style={{ transform: "translateZ(10px)" }}
      />
    </div>
  );
}

/** A terminal typing the command. */
function Terminal(props: { command: string }): JSX.Element {
  return (
    <div class="guide-float w-80 overflow-hidden rounded-xl border border-border bg-terminal-bg shadow-2xl">
      <div class="flex gap-1.5 border-b border-on-color/10 px-3 py-2">
        <span class="size-2 rounded-full bg-window-close" />
        <span class="size-2 rounded-full bg-window-minimize" />
        <span class="size-2 rounded-full bg-window-zoom" />
      </div>
      <div
        class="flex items-center p-4 font-mono text-xs text-terminal-text"
        style={{ transform: "translateZ(20px)" }}
      >
        <span class="mr-2 text-window-zoom">$</span>
        <span class="guide-type inline-block" style={{ "--chars": props.command.length }}>
          {props.command}
        </span>
        <span class="guide-caret ml-0.5 inline-block h-3.5 w-1.5 bg-terminal-text" />
      </div>
    </div>
  );
}

/** A setting switching on. */
function Toggle(props: { label: string }): JSX.Element {
  return (
    <div class={`guide-float flex items-center gap-4 px-5 py-4 ${surface}`}>
      <span class="guide-switch relative block h-6 w-11 rounded-full border border-border">
        <span class="guide-knob absolute top-0.5 left-0.5 block size-[18px] rounded-full bg-on-color shadow" />
      </span>
      <span class="text-sm">{t(props.label)}</span>
    </div>
  );
}

/** Orbit's rings around a check: it is linked. */
function Done(props: { label: string }): JSX.Element {
  return (
    <div
      class="relative flex size-56 items-center justify-center"
      style={{ "transform-style": "preserve-3d" }}
    >
      <span class="guide-ring absolute size-52 rounded-full border-2 border-accent/50" />
      <span
        class="guide-ring absolute size-40 rounded-full border border-accent/30"
        style={{ "animation-duration": "6s", "animation-direction": "reverse" }}
      />
      <div class="flex flex-col items-center gap-2">
        <span class="relative">
          <OrbitMark size={88} spin class="text-text" />
          <span class="absolute -right-1 -bottom-1 flex size-7 items-center justify-center rounded-full bg-accent text-accent-contrast shadow-lg">
            <Check size={16} stroke-width={3} />
          </span>
        </span>
        <span class="text-xs font-medium">{t(props.label)}</span>
      </div>
    </div>
  );
}
