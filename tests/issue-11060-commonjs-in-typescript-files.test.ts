// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #11060 — A TypeScript file without `import` and `export` that uses `require`, `module` or `exports` is CommonJS.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { needsWrapper } from "../src/cjs-wrapper-names.js";
import { compileProject } from "../src/index.js";
import { parseModule } from "../src/resolve/module-specifiers.js";
import { printed } from "./helpers/commands-with-threads.js";

const root = mkdtempSync(join(tmpdir(), "js2-11060-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FILES = {
  "main.mts": `
    import all from "./all.ts";
    import "./script.ts";
    import declared from "./declared.ts";
    console.log(all.whole, all.n, all.own);
    console.log(declared.twice(4), declared.n, declared.dir);
    const point: Point = { x: 1 };
    console.log(point.x);`,
  "all.ts": `
    interface Counted { readonly n: number }
    enum Kind { Own = 7 }
    const counted: Counted = require("./" + "counted.ts");
    exports.n = counted.n as number;
    exports.own = Kind.Own;
    exports.whole = require("" + "./whole").whole;
    console.log(this === module.exports, typeof require === "function");`,
  "counted.ts": `module.exports = { n: 41 };`,
  // What only tells TypeScript of the names binds nothing.
  "declared.ts": `
    declare const module: { exports: any }, exports: any;
    declare function require(id: string, more?: number): any;
    function twice(a: number): number;
    function twice(a: any): any { return a * 2; }
    const dir: typeof __dirname = "a type";
    module.exports = { twice, dir, n: require("./counted.ts").n };`,
  "whole.js": `exports.whole = "JavaScript";`,
  // Its type is there in the whole program.
  "script.ts": `
    interface Point { x: number }
    const module = { name: "its own" };
    console.log(module.name);`,
  "entry.ts": `console.log(require("./counted.ts").n, typeof module);`,
  "order.js": `
    const b = require("" + "./b.js");
    const a = require("./a.js");`,
  "a.js": `console.log("a");`,
  "b.js": `console.log("b");`,
};
for (const [name, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}

it.each([
  ["main.mts", "true true\nits own\nJavaScript 41 7\n8 41 a type\n1\n"],
  ["entry.ts", "41 object\n"],
  ["order.js", "b\na\n"],
])("runs the CommonJS of TypeScript files that %s reaches", { timeout: 240_000 }, async (entry, expected) => {
  const result = await compileProject(join(root, entry), { target: "wasi", prefer: "quick-build" });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  expect(printed(result.binary)).toBe(expected);
});

it.each([
  ["module.exports = 1;", true],
  ["function late() { return __dirname; }", true],
  ["{ const exports = {}; exports.a = 1; }", false],
  ["const { exports: own } = instance;", false],
  ["let a: typeof module; interface exports {} type Pair = [require: string];", false],
])("tells CommonJS by the names a file reads: %s", (text, expected) => {
  expect(needsWrapper(parseModule("file.ts", text))).toBe(expected);
});
