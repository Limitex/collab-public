import { defineConfig } from "electron-vite";
import { resolve } from "path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const outDir = "out";

const sharedAlias = {
  "@collab/shared": resolve(__dirname, "packages/shared/src"),
};

const rendererAlias = {
  ...sharedAlias,
  "@collab/theme": resolve(__dirname, "packages/theme/src"),
  "@collab/components": resolve(__dirname, "packages/components/src"),
};

export default defineConfig({
  main: {
    resolve: {
      alias: sharedAlias,
    },
    build: {
      outDir: resolve(__dirname, outDir, "main"),
      rollupOptions: {
        external: ["node-pty", "@parcel/watcher", "typescript", "sharp"],
        input: {
          index: resolve(__dirname, "src/main/index.ts"),
          "pty-sidecar": resolve(__dirname, "src/main/sidecar/entry.ts"),
          "watcher-worker": resolve(
            __dirname,
            "src/main/watcher-worker.ts",
          ),
          "git-replay-worker": resolve(
            __dirname,
            "src/main/git-replay-worker.ts",
          ),
          "image-worker": resolve(
            __dirname,
            "src/main/image-worker.ts",
          ),
        },
      },
    },
  },
  preload: {
    resolve: {
      alias: sharedAlias,
    },
    build: {
      outDir: resolve(__dirname, outDir, "preload"),
      rollupOptions: {
        input: {
          universal: resolve(__dirname, "src/preload/universal.ts"),
          shell: resolve(__dirname, "src/preload/shell.ts"),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].js",
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: rendererAlias,
    },
    build: {
      outDir: resolve(__dirname, outDir, "renderer"),
      rollupOptions: {
        input: {
          nav: resolve(__dirname, "src/renderer/nav/index.html"),
          viewer: resolve(__dirname, "src/renderer/viewer/index.html"),
          terminal: resolve(__dirname, "src/renderer/terminal/index.html"),
          settings: resolve(__dirname, "src/renderer/settings/index.html"),
          shell: resolve(__dirname, "src/renderer/shell/index.html"),
          "terminal-tile": resolve(
            __dirname,
            "src/renderer/terminal-tile/index.html",
          ),
          "graph-tile": resolve(
            __dirname,
            "src/renderer/graph-tile/index.html",
          ),
          "terminal-list": resolve(
            __dirname,
            "src/renderer/terminal-list/index.html",
          ),
          "diff-viewer": resolve(
            __dirname,
            "src/renderer/diff-viewer/index.html",
          ),
        },
      },
    },
  },
});
