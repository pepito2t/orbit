const ASSETS = "https://github.com/pepito2t/orbit/releases/download/readme-assets/";
const SEQUENCE_TIMEOUT_MS = 1500;
const ECHO_VISIBLE_MS = 1600;
const isMac = /mac|iphone|ipad/i.test(
  navigator.userAgentData?.platform ?? navigator.platform ?? "",
);
const modLabel = isMac ? "⌘" : "Ctrl";

if (!isMac) {
  for (const key of document.querySelectorAll("kbd.mod")) key.textContent = modLabel;
}

setUpCopyButtons();
setUpReveal();
setUpDemo();

function setUpCopyButtons() {
  for (const button of document.querySelectorAll("[data-copy]")) {
    const label = button.querySelector(".copy-label");
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        flash(button, label, "Copied");
      } catch (error) {
        console.warn("Clipboard write refused, selecting the command instead", error);
        selectText(button.parentElement.querySelector("code"));
        flash(button, label, `Press ${modLabel}C`);
      }
    });
  }
}

function flash(button, label, text) {
  label.textContent = text;
  button.classList.add("is-done");
  setTimeout(() => {
    label.textContent = "Copy";
    button.classList.remove("is-done");
  }, 1800);
}

function selectText(element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function setUpReveal() {
  const sections = document.querySelectorAll(".reveal");
  if (!("IntersectionObserver" in window)) {
    for (const section of sections) section.classList.add("is-in");
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-in");
        observer.unobserve(entry.target);
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  for (const section of sections) observer.observe(section);
}

function setUpDemo() {
  const stage = document.querySelector(".stage");
  const screens = document.querySelector(".screens");
  const echo = document.querySelector(".echo");
  const status = document.getElementById("demo-status");
  const buttons = [...document.querySelectorAll(".shortcuts [data-keys]")];
  const byKeys = new Map(buttons.map((button) => [button.dataset.keys, button]));
  const layers = new Map([["home", screens.querySelector(".screen")]]);
  let demoVisible = true;
  let pendingKey = null;
  let pendingTimer = 0;
  let echoTimer = 0;
  let generation = 0;

  new IntersectionObserver(([entry]) => {
    demoVisible = entry.isIntersecting;
  }).observe(stage);

  function layerFor(file, alt) {
    const existing = layers.get(file);
    if (existing) return existing;
    const layer = document.createElement("div");
    layer.className = "screen";
    layer.dataset.screen = file;
    const picture = document.createElement("picture");
    const source = document.createElement("source");
    source.media = "(prefers-color-scheme: dark)";
    source.srcset = `${ASSETS}${file}-dark.webp`;
    const image = document.createElement("img");
    image.src = `${ASSETS}${file}-light.webp`;
    image.width = 2400;
    image.height = 1590;
    image.alt = alt;
    image.decoding = "async";
    picture.append(source, image);
    layer.append(picture);
    screens.insertBefore(layer, echo);
    layers.set(file, layer);
    return layer;
  }

  function preloadAll() {
    for (const button of buttons) layerFor(button.dataset.file, button.dataset.alt);
  }

  async function show(button) {
    const ticket = ++generation;
    const layer = layerFor(button.dataset.file, button.dataset.alt);
    const image = layer.querySelector("img");
    for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
    status.textContent = `Showing ${button.dataset.label}`;
    try {
      await image.decode();
    } catch (error) {
      console.warn(`Screenshot for ${button.dataset.label} failed to load`, error);
      return;
    }
    if (ticket !== generation) return;
    for (const other of layers.values()) other.classList.toggle("is-active", other === layer);
  }

  function renderEcho(keys, what) {
    const caps = keys.map((key) => `<kbd>${key}</kbd>`);
    echo.innerHTML =
      caps.length === 2 && keys[0] === "G"
        ? `${caps[0]}<span class="then">then</span>${caps[1]}`
        : caps.join("");
    if (what) echo.insertAdjacentHTML("beforeend", `<span class="what">${what}</span>`);
    const last = [...echo.querySelectorAll("kbd")].at(-1);
    last?.classList.add("is-pressed");
    echo.classList.add("is-on");
    clearTimeout(echoTimer);
    if (what) echoTimer = setTimeout(() => echo.classList.remove("is-on"), ECHO_VISIBLE_MS);
  }

  function capsFor(keys) {
    return keys.split(/[ +]/).map((key) => (key === "mod" ? modLabel : key.toUpperCase()));
  }

  function trigger(button) {
    renderEcho(capsFor(button.dataset.keys), button.dataset.label);
    show(button);
  }

  function cancelSequence() {
    pendingKey = null;
    clearTimeout(pendingTimer);
  }

  function isTyping(target) {
    return (
      target instanceof Element &&
      target.closest("input, textarea, select, [contenteditable]") !== null
    );
  }

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.repeat || !demoVisible || isTyping(event.target)) return;
    const key = event.key.toLowerCase();
    const modifier = isMac ? event.metaKey : event.ctrlKey;
    const otherModifier = isMac ? event.ctrlKey : event.metaKey;

    if (modifier) {
      cancelSequence();
      const button = !event.altKey && !event.shiftKey && !otherModifier && byKeys.get(`mod+${key}`);
      if (!button) return;
      event.preventDefault();
      trigger(button);
      return;
    }
    if (event.altKey || otherModifier) return;

    if (pendingKey) {
      const button = byKeys.get(`${pendingKey} ${key}`);
      if (button) {
        cancelSequence();
        trigger(button);
      } else if (key !== "g" && key !== "shift") {
        cancelSequence();
        echo.classList.remove("is-on");
      }
      return;
    }
    if (key !== "g" || event.shiftKey) return;
    pendingKey = "g";
    preloadAll();
    renderEcho(["G"], "");
    echo.insertAdjacentHTML("beforeend", '<span class="then">then…</span>');
    pendingTimer = setTimeout(() => {
      cancelSequence();
      echo.classList.remove("is-on");
    }, SEQUENCE_TIMEOUT_MS);
  });

  for (const button of buttons) {
    button.addEventListener("click", () => trigger(button));
  }
  document.querySelector(".shortcuts").addEventListener("pointerenter", preloadAll, { once: true });
  document.querySelector(".shortcuts").addEventListener("focusin", preloadAll, { once: true });
}
