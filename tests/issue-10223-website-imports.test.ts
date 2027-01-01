// #10223: files that the website loads were deleted, which stopped its publishing. The site itself builds for four minutes.
import { globSync } from "node:fs";
import { resolve } from "node:path";
import { build, type Plugin } from "esbuild";
import { expect, it } from "vitest";

const WEBSITE = resolve(import.meta.dirname, "../website");

/** Every script that the site loads by itself: those of the pages and those of the workers. */
const SCRIPTS = [
  // Vite copies these as they are, so its build does not notice a missing file (#10901).
  ...globSync("public/{packages,demos}/**/{page,worker}.js", { cwd: WEBSITE }),
  "components/landing.js",
  "playground/main.ts",
  "playground/snippets.ts",
  "playground/compiler-worker.ts",
  "playground/python-prompt-worker.ts",
  "demos/drowned-gate/page.js",
  "demos/drowned-gate/compile-worker.ts",
  "demos/drowned-gate/game-worker.js",
  "demos/notebook/page.ts",
  "demos/notebook/compiler-worker.ts",
  "demos/operating-system/page.ts",
  "demos/operating-system/compile-worker.ts",
  "demos/operating-system/process-worker.ts",
  "demos/package-sandbox/page.ts",
  "demos/package-sandbox/compiler-worker.ts",
  "demos/package-sandbox/run-worker.ts",
  "demos/python-import/page.js",
  "demos/python-scene/compile-worker.js",
  "demos/python-scene/run-worker.js",
  "python/page.js",
];

/** Packages, and what only Vite understands: `?worker`, `?raw`, styles and its virtual modules. */
const leaveToVite: Plugin = {
  name: "leave-to-vite",
  setup({ onResolve }) {
    onResolve({ filter: /^[^./]|\?|\.css$/ }, ({ kind }) => (kind === "entry-point" ? undefined : { external: true }));
  },
};

it("the website's scripts find every file and every name that they import", async () => {
  const { errors } = await build({
    entryPoints: SCRIPTS.map((script) => resolve(WEBSITE, script)),
    outdir: "never-written",
    bundle: true,
    write: false,
    format: "esm",
    target: "esnext",
    logLevel: "silent",
    plugins: [leaveToVite],
  }).catch((failure: { errors: { text: string }[] }) => failure);
  expect(errors.map(({ text }) => text)).toEqual([]);
}, 60_000);
