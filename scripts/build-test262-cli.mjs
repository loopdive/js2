#!/usr/bin/env node

// Build the npm-distributed one-shot Test262 engine CLI and its isolated
// compiler worker. Both outputs live in dist/ so @loopdive/js2 consumers can
// install one package and invoke js2-test262 without a source checkout.
import fs from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { bundleTest262Worker, PACKAGE_SCRIPT } from "./lib/test262-worker-bundle.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = resolve(ROOT, "dist");

for (const packageEntry of ["index.js", "test262-compiler.js"]) {
  if (!fs.existsSync(resolve(DIST, packageEntry))) {
    throw new Error(`Missing dist/${packageEntry}; build the package library before the Test262 CLI`);
  }
}

fs.mkdirSync(DIST, { recursive: true });

await Promise.all([
  build({
    absWorkingDir: ROOT,
    entryPoints: ["scripts/test262-fyi-cli.mjs"],
    outfile: "dist/test262-fyi-cli.js",
    ...PACKAGE_SCRIPT,
  }),
  bundleTest262Worker("dist/test262-worker.js"),
]);

fs.chmodSync(resolve(DIST, "test262-fyi-cli.js"), 0o755);
console.log(`Test262 CLI written to ${relative(ROOT, resolve(DIST, "test262-fyi-cli.js"))}`);
console.log(`Test262 worker written to ${relative(ROOT, resolve(DIST, "test262-worker.js"))}`);
