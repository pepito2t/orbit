/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

export default defineConfig({
  plugins: [solid(), tailwindcss()],
  resolve: {
    // One Loro build everywhere (app, tests, loro-prosemirror), with its WebAssembly inlined.
    // shortcut: base64 inflates the lazy editor chunk by about a third; use vite-plugin-wasm if
    // opening the first doc gets slow.
    alias: [{ find: /^loro-crdt$/, replacement: "loro-crdt/base64" }],
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    // Bundle it in tests too, so its `loro-crdt` import goes through the alias above.
    server: { deps: { inline: ["loro-prosemirror"] } },
  },
});
