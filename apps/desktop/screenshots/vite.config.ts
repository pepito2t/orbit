import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vite";
import base from "../vite.config.ts";

/** The demo build: the real app behind mocked IPC. Never part of `vite build`'s output. */
export default mergeConfig(
  base,
  defineConfig({
    root: fileURLToPath(new URL("..", import.meta.url)),
    build: {
      outDir: fileURLToPath(new URL("dist", import.meta.url)),
      emptyOutDir: true,
      chunkSizeWarningLimit: 8000,
      rolldownOptions: { input: fileURLToPath(new URL("index.html", import.meta.url)) },
    },
  }),
);
