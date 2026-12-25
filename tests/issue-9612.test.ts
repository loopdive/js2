// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9612) What kept css-tree (stylelint), jsdom and eslint from compiling: `createRequire` for a JSON file, a JSON file
// in the graph of a CommonJS package, and an `import()` of a computed name beside functions for the host.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";

async function compiled(files: Record<string, string>, entry: string) {
  const root = mkdtempSync(join(tmpdir(), "js2-9612-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    return await compileProject(join(root, entry), {
      allowJs: true,
      ir: true,
      target: "standalone",
      hostBridge: "off",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function run(files: Record<string, string>, entry: string): Promise<number> {
  const result = await compiled(files, entry);
  expect(result.success, JSON.stringify(result.errors.slice(0, 3))).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return (instance.exports.run as () => number)();
}

const RUN = "/** @returns {number} */ export function run()";

describe("#9612 npm packages that did not compile", () => {
  it("loads JSON files with a `require` made by createRequire", async () => {
    const files = {
      "lib/main.mjs": `import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const data = require("../data/patch.json");
const { version } = require("../package.json");
${RUN} { return Number(data.numbers[1]) * 10 + String(version).length + (require("../package.json").version === version ? 100 : 0); }`,
      "data/patch.json": `{ "numbers": [1, 2] }`,
      "package.json": `{ "version": "3.1" }`,
    };
    expect(await run(files, "lib/main.mjs")).toBe(123);
  }, 120_000);

  it("imports a JSON file of a package that names it as its main file", async () => {
    const files = {
      "main.mjs": `import data from "data" with { type: "json" };\n${RUN} { return Number(data.next); }`,
      "node_modules/data/package.json": `{ "name": "data", "main": "dist/index.json", "types": "dist/index.d.ts" }`,
      "node_modules/data/dist/index.d.ts": "export const next: number;",
      "node_modules/data/dist/index.json": `{ "next": 5 }`,
    };
    expect(await run(files, "main.mjs")).toBe(5);
  }, 120_000);

  it("requires the CommonJS form of a package and imports the other one, in one file", async () => {
    const dual = (name: string) => ({
      [`node_modules/${name}/package.json`]: `{ "name": "${name}", "type": "module", "main": "./index.cjs",
        "exports": { "import": "./index.js", "require": "./index.cjs" } }`,
      [`node_modules/${name}/index.js`]: "export const value = 1;",
      [`node_modules/${name}/index.cjs`]: "exports.value = 2;",
    });
    const files = {
      "main.mjs": `import { value } from "imported";
const required = require("required");
${RUN} { return Number(value) * 10 + Number(required.value); }`,
      ...dual("imported"),
      ...dual("required"),
    };
    expect(await run(files, "main.mjs")).toBe(12);
  }, 120_000);

  it("still refuses a created `require` that loads a script", async () => {
    const files = {
      "main.mjs": `import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
${RUN} { return Number(require("./script.cjs")); }`,
      "script.cjs": "module.exports = 1;",
    };
    const { success, errors } = await compiled(files, "main.mjs");
    expect(success).toBe(false);
    expect(errors.map(({ message }) => message).join()).toContain("import.meta.url: a compiled module has no file");
  }, 120_000);

  it("compiles a CommonJS package that requires a JSON file of a directory", async () => {
    const files = {
      "main.mjs": `import names from "./package/index.cjs";\n${RUN} { return Number(names.length); }`,
      "package/index.cjs": `module.exports = require("./generated/names.json");`,
      "package/generated/names.json": `["a", "b", "c"]`,
    };
    expect(await run(files, "main.mjs")).toBe(3);
  }, 120_000);

  it("compiles an import() of a computed name beside a function for the host", async () => {
    const files = {
      "main.mjs": `import { other } from "./other.mjs";
export const load = (name) => import(name.href);
${RUN} { return Number(other); }`,
      "other.mjs": "export const other = 7;",
    };
    expect(await run(files, "main.mjs")).toBe(7);
  }, 120_000);
});
