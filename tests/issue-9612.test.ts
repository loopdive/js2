// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9612) What kept jsdom and eslint from compiling: a JSON file in the graph of a CommonJS package, a `require` that got
// the ES module of a package with two forms, and an `import()` of a computed name beside functions for the host.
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
