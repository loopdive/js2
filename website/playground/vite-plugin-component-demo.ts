// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { normalizePath, type Plugin } from "vite";

// Keep the compiler and jco out of the browser bundle. Only build when Vite
// loads this demo, including on the dev server after an edit to the program.
export function componentDemoPlugin(root: string): Plugin {
  const demo = resolve(root, "website/demos/component-model");
  const out = normalizePath(resolve(root, "dist/component-demo"));
  const virtual = "\0virtual:wasi-pixel";
  return {
    name: "wasi-component-demo",
    resolveId(id) {
      if (id === "virtual:wasi-pixel") return virtual;
    },
    async load(id) {
      if (id !== virtual) return;
      this.addWatchFile(resolve(demo, "pixel.ts"));
      this.addWatchFile(resolve(demo, "build.mjs"));
      await promisify(execFile)(process.execPath, ["--import", "tsx", resolve(demo, "build.mjs"), out], { cwd: root });
      return `
        export { instantiate } from "${out}/pixel.js";
        export { default as core } from "${out}/pixel-p1.wasm?url";
        export { default as latest } from "${out}/pixel-p3.wasm?url";
        export { default as download } from "${out}/pixel.wasm?url";
        export { default as wit } from "${out}/pixel.wit?raw";
      `;
    },
  };
}
