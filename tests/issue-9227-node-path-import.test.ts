// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9227 — `import … from "node:path"` in an ordinary compile, and what is left of Node's files for it.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NodeLibrary, standInsHash } from "../scripts/node/lib/lib-source.mts";
import { CHECKOUT, PIN } from "../scripts/node/tests/fetch.mjs";
import { cutFiles } from "../src/node/library/cut-files.js";
import { RUNTIME } from "../src/node/library/generated/node-files.js";
import { libraryFacts } from "../src/node/library/library-file.js";
import { wholeModules } from "../src/node/library/library-text.js";
import { joinNodeModules } from "../src/node/library/module-files.js";
import { mayImportNodeModule } from "../src/node/library/shipped-modules.js";
import { WASI_PARTS } from "../src/wasi/node-library.js";
import { runOnIrPath } from "./helpers/ir-path-program.js";

describe("#9227 what is left of a file of lib/", () => {
  /** The text of each file that a program with the module `main` keeps, without empty lines. */
  const kept = (files: Record<string, string>, own: Record<string, string> = {}) =>
    Object.fromEntries(
      cutFiles(
        Object.entries(files).map(([id, text]) => libraryFacts(id, text)),
        wholeModules(["main"]),
        {
          texts: Object.entries(own).map(([name, text]) => ({ name, text })),
          process: "",
          bindingNames: [],
          binding: () => undefined,
        },
      ).files.map(({ id, text }) => [id, text.replace(/\s+/g, " ").trim()]),
    );

  it("keeps the exports a module takes and what those need", () => {
    const util = `const { A, B, C } = primordials;
function used() { return helper(A); }
function helper(x) { return x; }
function unused() { return B; }
module.exports = { used, unused, both: C };`;
    const taken = `const { A, } = primordials; function used() { return helper(A); } function helper(x) { return x; } module.exports = { used, };`;
    for (const main of [
      "const { used } = require('util'); module.exports = { run: () => used() };",
      "const util = require('util'); module.exports = { run: () => util.used() };",
      "let util; function lazy() { util ??= require('util'); return util; } module.exports = { run: () => lazy().used() };",
    ])
      expect(kept({ main, util })).toEqual({ main, util: taken });
  });

  it("keeps every export of a module that is used as a value", () => {
    const util = "module.exports = { a: 1, b: 2 };";
    const main = "const util = require('util'); module.exports = { ...util };";
    expect(kept({ main, util })).toEqual({ main, util });
  });

  it("keeps a statement that fills in a kept function, and every statement that does more", () => {
    const main = `function Kept() {} Kept.prototype.x = 1; ObjectDefineProperty(Kept, 'y', {});
function Gone() {} Gone.prototype.x = 1; ObjectSetPrototypeOf(Gone, null);
start(); module.exports = Kept;`;
    expect(kept({ main })).toEqual({
      main: "function Kept() {} Kept.prototype.x = 1; ObjectDefineProperty(Kept, 'y', {}); start(); module.exports = Kept;",
    });
  });

  /** What the module `main` exports, by a loader that knows nothing but `require`. */
  const load = (files: Record<string, string>): unknown => {
    const modules: Record<string, { exports: unknown }> = {};
    const require = (id: string): unknown => {
      if (!modules[id]) {
        modules[id] = { exports: {} };
        new Function("exports", "require", "module", files[id]!)(modules[id].exports, require, modules[id]);
      }
      return modules[id].exports;
    };
    return require("main");
  };

  it.each([
    [
      "a variable that a loader fills",
      "function lazy() { return require('util'); } module.exports = () => { const u = lazy(); return u.a(); };",
    ],
    [
      "one name for two modules",
      `const x = () => { const m = require('util'); return m.a(); };
const y = () => { const m = require('other'); return m.c(); }; module.exports = () => [x(), y()];`,
    ],
    ["a loader another file calls", "module.exports = () => require('other').lazy().a();"],
    ["two exports of one value", "module.exports = () => require('chain').b();"],
    ["the exports under another name", "module.exports = () => require('self').run();"],
    ["an export that asks for another by `this`", "module.exports = () => require('self').ask();"],
    [
      "members with quotes and computed ones",
      "const { 'a': x, ['b']: y } = require('util'); module.exports = () => [x(), y()];",
    ],
    ["a comment before a comma", "module.exports = () => require('comment').used;"],
    [
      "a prototype under another name",
      "class K {} const proto = K.prototype; proto.hi = () => 3; module.exports = () => new K().hi();",
    ],
    ["an export that is changed after", "module.exports = () => require('twice').n;"],
  ])("answers what the whole files answer: %s", (_, main) => {
    const files = {
      main,
      util: "module.exports = { a: () => 1, b: () => 2, c: () => 3 };",
      other: "function lazy() { return require('util'); } module.exports = { c: () => 4, lazy };",
      chain: "exports.a = exports.b = () => 5;",
      self: `const self = module.exports; function ask() { return this.b(); }
module.exports.run = () => self.b(); module.exports.b = () => 6; module.exports.ask = ask;`,
      comment: "const used = 7, other = 8; module.exports = { other /* old */, used };",
      twice: "exports.n = 9; exports.n = exports.n + 1;",
    };
    const answer = (texts: Record<string, string>) => (load(texts) as () => unknown)();
    expect(answer(kept(files))).toEqual(answer(files));
  });

  it("keeps an error whose code is written anywhere, and a module js2's own part asks for", () => {
    const errors =
      "function E() {} E('ERR_A', 'a'); E('ERR_B', 'b'); E('ERR_C', 'c'); const codes = {}; module.exports = { codes };";
    const files = {
      main: "const { codes: { ERR_A } } = require('errors'); module.exports = () => new ERR_A();",
      errors,
      late: "module.exports = { on() {}, off() {} };",
      never: "start();",
    };
    const result = kept(files, { process: "const f = () => requireBuiltin('late').on('ERR_C');" });
    expect(result.errors).not.toContain("ERR_B");
    expect(result.errors).toContain("E('ERR_A', 'a'); E('ERR_C', 'c');");
    expect(result.late).toBe("module.exports = { on() {}, };");
    expect(result).not.toHaveProperty("never");
  });
});

describe("#9227 the files that join a program", () => {
  const library = new NodeLibrary(CHECKOUT);
  const rootsName = "bindings/tls/bundled-roots";
  const { [rootsName]: roots, ...local } = RUNTIME;

  it("keeps the WASI overrides addressable by their original Node loader names", () => {
    const names = library.partsIn(WASI_PARTS);
    expect(names).toContain("wasi/process/output");
    expect(names).toEqual(
      Object.keys(RUNTIME)
        .filter((id) => id.startsWith(WASI_PARTS))
        .sort(),
    );
  });

  it("ships the complete roots binding from the pinned Node release", () => {
    // Generated from src/node_root_certs.h, the one runtime input absent in an offline checkout.
    expect([PIN.commit, createHash("sha256").update(roots!).digest("hex")]).toEqual([
      "5ce7963b998f5e944b6f18def1dbe23e7e2e164d",
      "25fbcee42f40cef20f25fffb1b4a057c72f6c7e15e6b3db4bca63ad630060ee2",
    ]);
    if (existsSync(CHECKOUT)) expect(roots).toBe(library.runtime(rootsName));
  });

  it("ships the current runtime scripts and bindings built from the standard library", () => {
    for (const [name, text] of Object.entries(local)) expect(text, name).toBe(library.runtime(name));
    const file = new URL("../src/node/library/generated/node-files.ts", import.meta.url);
    expect(readFileSync(file, "utf8"), "npx tsx scripts/node/build-library.mts").toContain(
      `// scripts/node/lib/runtime/lib SHA-256: ${standInsHash()}`,
    );
  });

  it("leaves a program alone that imports none of them, and an import that something else answers", () => {
    expect(mayImportNodeModule({ "a.js": 'import x from "./path";' })).toBe(false);
    for (const program of [
      { files: { "a.js": 'const path = "path";' } },
      { files: { "a.js": 'import path from "path";', "./path.ts": "export default 1;" } },
      {
        files: { "a.js": 'import path from "path";' },
        resolutions: { "a.js": { path: "node_modules/path/index.js" } },
      },
    ])
      expect(joinNodeModules(program)).toBe(program);
  });

  it("gives an import the members it names, and leaves each place in the program where it was", () => {
    const text = 'import { join as j } from "node:path"; export { sep } from "path";';
    const { files, resolutions } = joinNodeModules({ files: { "a.js": text } });
    expect(files["a.js"]).toBe(text.replace("node:", "node|"));
    const module = "<node-module path>.js";
    expect(resolutions).toEqual({ "a.js": { "node|path": module, path: module } });
    expect(files[module]).toMatch(/nodeModule\.join;\nexport \{ member\d as join \};/);
    expect(files[module]).toMatch(/nodeModule\.sep;\nexport \{ member\d as sep \};/);
    expect(files[module]).not.toContain("dirname }");
  });

  it("leaves the glob matcher out of a program that only joins paths", () => {
    const text = 'import { join } from "node:path"; join("a", "b");';
    const { files } = joinNodeModules({ files: { "a.js": text } });
    expect(files["<node-library>.js"]).not.toContain('"internal/deps/minimatch/index": function');
  });

  it("does not load the library for types alone", () => {
    const types = 'import type { ParsedPath } from "node:path"; import { type PlatformPath } from "path";';
    const names = (text: string) => Object.keys(joinNodeModules({ files: { "a.ts": text } }).files);
    expect(names(types)).toEqual(["a.ts", "<node-module path>.js"]);
    expect(names(`${types} import "path";`)).toContain("<node-library>.js");
  });
});

it("#9227 every kind of import of node:path prints what Node prints", async () => {
  const program = `import path, { join, basename as base, type ParsedPath } from "node:path";
import * as all from "path";
import { relative } from "path/posix";
const parsed: ParsedPath = path.parse("/home/user/file.txt");
console.log(path.join("a", "..", "b"), join("/x", "y"), base("/x/y.txt", ".txt"), relative("/a/b", "/a/c"));
console.log(all.resolve("/a", "../b"), all.win32.join("a", "b"), all.sep, parsed.name, path.format(parsed));
console.log(path.matchesGlob("src/a.js", "src/**"), path.matchesGlob("src/a.ts", "src/*.js"));
try { (path as any).join(1); } catch (error: any) { console.log(error.name, error.code, error.message); }
export function up(name: string): string { return path.dirname(name); }`;
  const { printed, errors } = await runOnIrPath(program);
  expect(errors).toEqual([]);
  const { posix, win32 } = path;
  const parsed = posix.parse("/home/user/file.txt");
  expect(printed.split("\n").filter(Boolean)).toEqual([
    [
      posix.join("a", "..", "b"),
      posix.join("/x", "y"),
      posix.basename("/x/y.txt", ".txt"),
      posix.relative("/a/b", "/a/c"),
    ].join(" "),
    [posix.resolve("/a", "../b"), win32.join("a", "b"), posix.sep, parsed.name, posix.format(parsed)].join(" "),
    [posix.matchesGlob("src/a.js", "src/**"), posix.matchesGlob("src/a.ts", "src/*.js")].join(" "),
    'TypeError ERR_INVALID_ARG_TYPE The "path" argument must be of type string. Received type number (1)',
  ]);
}, 900_000);
