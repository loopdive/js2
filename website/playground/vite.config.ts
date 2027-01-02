import { componentDemoPlugin } from "./vite-plugin-component-demo.js";
import { defineConfig } from "vite";
import { resolve } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import { test262Plugin } from "./vite-plugin-test262.js";
import { compilerBundlePlugin } from "./vite-plugin-compiler-bundle.js";
import { adrPlugin } from "./vite-plugin-adr.js";
import { dashboardPlugin } from "./vite-plugin-dashboard.js";
import { oneWorkerAtATime } from "./vite-plugin-one-worker-at-a-time.js";
import { workerScriptAlone } from "./vite-plugin-worker-script-alone.js";

const projectRoot = resolve(import.meta.dirname, "../..");
const websiteRoot = resolve(import.meta.dirname, "..");
const nodeStub = resolve(import.meta.dirname, "stubs/node-stub.js");
const fileStub = resolve(import.meta.dirname, "stubs/node-fs-stub.js");
const pathShim = resolve(import.meta.dirname, "stubs/path-shim.js");
const dashboardPluginPath = resolve(import.meta.dirname, "vite-plugin-dashboard.ts");
const hasDashboardData =
  existsSync(resolve(websiteRoot, "dashboard", "index.html")) && existsSync(resolve(projectRoot, "plan", "issues"));

export default defineConfig(async () => {
  const plugins = [componentDemoPlugin(projectRoot), compilerBundlePlugin(), test262Plugin(), adrPlugin()];
  if (hasDashboardData && existsSync(dashboardPluginPath)) {
    plugins.push(dashboardPlugin());
  }

  return {
    root: websiteRoot,
    appType: "mpa",
    base: "./",
    publicDir: resolve(websiteRoot, "public"),
    plugins,
    optimizeDeps: {
      // Pre-bundle heavy deps so Vite doesn't transform them on each page load.
      // compiler-bundle.mjs (3.2MB) causes OOM without this.
      include: ["typescript", "monaco-editor/esm/vs/editor/editor.api"],
      esbuildOptions: {
        target: "esnext",
      },
    },
    resolve: {
      alias: {
        path: pathShim,
        "node:path": pathShim,
        // Vite matches prefixes in order. Resolve the subpath before node:fs.
        "node:fs/promises": fileStub,
        "node:fs": fileStub,
        "node:child_process": nodeStub,
        "node:os": nodeStub,
        "node:crypto": nodeStub,
        "node:module": resolve(import.meta.dirname, "stubs/node-module-stub.js"),
      },
    },
    server: {
      fs: {
        // root is website/; allow serving repo-root dirs (src/, tests/,
        // test262/, benchmarks/, node_modules/) that live one level up.
        // The icon font lives outside this tree when a worktree shares its dependencies.
        allow: ["..", realpathSync(resolve(projectRoot, "node_modules/monaco-editor"))],
      },
      watch: {
        // Exclude agent worktrees, test262, node_modules, and build artifacts.
        // Without this, Vite watches the entire project root including full repo
        // copies in .claude/worktrees/ — each file change triggers transforms
        // that accumulate and OOM after ~4 minutes.
        ignored: [
          "**/.claude/worktrees/**",
          "**/test262/**",
          "**/node_modules/**",
          "**/.test262-cache/**",
          "**/dist/component-demo/**",
          "**/dist/pages/**",
          "**/dist/playground/**",
          "**/benchmarks/results/test262-results-*.jsonl",
        ],
      },
    },
    worker: { format: "es", plugins: () => [oneWorkerAtATime(), workerScriptAlone()] },
    build: {
      // Absolute so the artifact lands at <repo-root>/dist/playground even
      // though `root` is website/ (dist/ stays at the repo root).
      outDir: resolve(projectRoot, "dist/playground"),
      emptyOutDir: true,
      target: "esnext",
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, "../index.html"),
          gettingStarted: resolve(websiteRoot, "getting-started/index.html"),
          python: resolve(websiteRoot, "python/index.html"),
          playground: resolve(import.meta.dirname, "index.html"),
          componentModel: resolve(websiteRoot, "demos/component-model/index.html"),
          packageSandbox: resolve(websiteRoot, "demos/package-sandbox/index.html"),
          notebook: resolve(websiteRoot, "demos/notebook/index.html"),
          operatingSystem: resolve(websiteRoot, "demos/operating-system/index.html"),
          drownedGate: resolve(websiteRoot, "demos/drowned-gate/index.html"),
          pythonScene: resolve(websiteRoot, "demos/python-scene/index.html"),
          pythonImport: resolve(websiteRoot, "demos/python-import/index.html"),
        },
        output: {
          manualChunks(id) {
            // Vite's own loader of chunks would otherwise end up in the editor's, and every page would load the editor.
            if (id.includes("vite/preload-helper")) return "preload";
            // The website's snippets have the editor without its TypeScript service.
            if (id.includes("node_modules/monaco-editor/esm/vs/language")) return "monaco-typescript";
            if (id.includes("node_modules/monaco-editor")) return "monaco";
            if (id.includes("node_modules/typescript")) return "typescript";
          },
        },
      },
    },
  };
});
