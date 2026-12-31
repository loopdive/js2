// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9710) The last part of a bundle's `typeof exports === "object" ? … : factory(self)` gives a program no page.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { compileProject } from "../src/index.js";

const HEAD = "\n/** @returns {number} */\nexport function run()";
const FACTORY = "function () { return { value: 7 }; }";
const BUNDLE = `!function (e, t) { "object" == typeof exports && "undefined" != typeof module ? module.exports = t()
  : "function" == typeof define && define.amd ? define(t) : (e = e || self).lib = t(); }(this, ${FACTORY});`;

async function importsOf(files: Record<string, string>): Promise<{ imports: string[]; run: () => number }> {
  const root = mkdtempSync(join(tmpdir(), "js2-9710-"));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    const result = await compileProject(join(root, "main.js"), {
      allowJs: true,
      ir: true,
      target: "standalone",
      hostBridge: "off",
    });
    expect(result.success, JSON.stringify(result.errors.slice(0, 3))).toBe(true);
    const module = await WebAssembly.compile(result.binary as BufferSource);
    return {
      imports: WebAssembly.Module.imports(module).map(({ name }) => name),
      run: () => (new WebAssembly.Instance(module, {}).exports.run as () => number)(),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.each([
  ["imported", { "main.js": `import lib from "./lib.js"; ${HEAD} { return lib.value; }`, "lib.js": BUNDLE }],
  [
    "required",
    {
      "main.js": `import lib from "./middle.cjs"; ${HEAD} { return lib.value; }`,
      "middle.cjs": `if (Math.min(1, 2) === 1) module.exports = require("./lib.cjs");`,
      "lib.cjs": BUNDLE,
    },
  ],
  [
    "that asks for globalThis",
    {
      "main.js": `const root = typeof globalThis !== "undefined" ? globalThis : self; ${HEAD} { return root ? 7 : 0; }`,
    },
  ],
])("#9710 runs a bundle %s without a page", async (_name, files) => {
  const { imports, run } = await importsOf(files);
  expect(imports).toEqual([]);
  expect(run()).toBe(7);
});

const PART = `typeof exports === "object" ? 1 : self.length`;
it.each([
  ["another value in exports", `exports = module.exports = function () {}; module.exports.value = ${PART};`],
  ["a variable named exports", `function f() { var exports; return ${PART}; } module.exports = { value: f() };`],
  ["a parameter named exports", `function f({ exports }) { return ${PART}; } module.exports = { value: f({}) };`],
  [
    "a parameter named globalThis",
    `function f(globalThis) { return typeof globalThis === "object" ? 1 : self.length; } module.exports = { value: f() };`,
  ],
  ["the part for a missing object", `module.exports = { value: typeof exports === "undefined" ? 1 : self.length };`],
])("#9710 keeps the page for %s", async (_name, lib) => {
  const main = `import lib from "./lib.js"; ${HEAD} { return lib.value; }`;
  expect((await importsOf({ "main.js": main, "lib.js": lib })).imports).toContain("__page_exchange");
});
