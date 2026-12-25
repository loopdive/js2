// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9227 — `import … from "node:path"` in an ordinary compile, and what is left of Node's files for it.

import { execFile } from "node:child_process";
import path from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { cutFiles } from "../src/node-library/cut-files.js";
import { STAND_INS, RUNTIME } from "../src/node-library/generated/node-files.js";
import { libraryFacts } from "../src/node-library/library-file.js";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { mayImportNodeModule } from "../src/node-library/shipped-modules.js";

describe("#9227 what is left of a file of lib/", () => {
  /** The text of each file that a program with the module `main` keeps, without empty lines. */
  const kept = (files: Record<string, string>, own: Record<string, string> = {}) =>
    Object.fromEntries(
      cutFiles(
        Object.entries(files).map(([id, text]) => libraryFacts(id, text)),
        ["main"],
        Object.entries(own).map(([name, text]) => ({ name, text })),
      ).map(({ id, text }) => [id, text.replace(/\s+/g, " ").trim()]),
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
  it("ships js2's part of Node as it is in scripts/node-lib/runtime", () => {
    const runtime = fileURLToPath(new URL("../scripts/node-lib/runtime/", import.meta.url));
    const read = (name: string) => readFileSync(`${runtime}${name}.js`, "utf8");
    for (const [name, text] of Object.entries(RUNTIME)) expect(text, name).toBe(read(name));
    const standIns = readdirSync(`${runtime}lib`, { recursive: true, encoding: "utf8" });
    for (const id of Object.keys(STAND_INS)) expect(standIns).toContain(`${id}.js`);
  });

  it("leaves a program alone that imports none of them, and an import that a package graph answers", () => {
    expect(mayImportNodeModule({ "a.js": 'import x from "./path";' })).toBe(false);
    for (const [text, resolutions] of [
      ['const path = "path";', {}],
      ['import path from "path";', { "a.js": { path: "node_modules/path/index.js" } }],
    ] as const)
      expect(joinNodeModules({ "a.js": text }, resolutions)).toEqual({ "a.js": text });
  });

  it("gives an import the members it names", () => {
    const files = joinNodeModules({ "a.js": 'import { join as j } from "node:path";\nexport { sep } from "path";' });
    expect(files["a.js"]).toBe(
      'import { join as j } from "<node-module path>.js";\nexport { sep } from "<node-module path>.js";',
    );
    expect(files["<node-module path>.js"]).toContain("export { member1 as join };");
    expect(files["<node-module path>.js"]).toContain("export { member0 as sep };");
    expect(files["<node-module path>.js"]).not.toContain("dirname }");
  });
});

it("#9227 every kind of import of node:path prints what Node prints", async () => {
  const program = `import path, { join, basename as base, type ParsedPath } from "node:path";
import * as all from "path";
import { relative } from "path/posix";
const parsed: ParsedPath = path.parse("/home/user/file.txt");
console.log(path.join("a", "..", "b"), join("/x", "y"), base("/x/y.txt", ".txt"), relative("/a/b", "/a/c"));
console.log(all.resolve("/a", "../b"), all.win32.join("a", "b"), all.sep, parsed.name, path.format(parsed));
try { (path as any).join(1); } catch (error: any) { console.log(error.name, error.code, error.message); }
export function up(name: string): string { return path.dirname(name); }`;
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--max-old-space-size=4096",
    ...["--import", "tsx", fileURLToPath(new URL("helpers/run-on-ir-path.ts", import.meta.url)), program],
  ]);
  const { printed, errors } = JSON.parse(stdout) as { printed: string; errors: unknown[] };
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
    'TypeError ERR_INVALID_ARG_TYPE The "path" argument must be of type string. Received type number (1)',
  ]);
}, 900_000);
