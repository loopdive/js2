// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9859) `packageReach`: what the code of each npm package reaches, or that js2 cannot tell. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NODE_BUILTIN_MODULES } from "../src/import-resolver.js";
import { type CompileOptions, type PackageReach, packageReach } from "../src/index.js";
import { reachOfModule } from "../src/reach/capabilities.js";

const root = mkdtempSync(join(tmpdir(), "js2-reach-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let programs = 0;

/** The list for a program of these files, whose entry is `main.mjs`. */
function reachOf(files: Record<string, string>, options?: CompileOptions): Record<string, PackageReach> {
  const folder = join(root, String(programs++));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  return Object.fromEntries(packageReach(join(folder, "main.mjs"), options).map((each) => [each.name, each]));
}

const manifest = (name: string, version = "1.0.0", main = "index.js"): string =>
  JSON.stringify({ name, version, main });

/** The entries of a package with this one file, and what is unknown about it. */
function linesOf(code: string, options?: CompileOptions, typescript = false): string[] {
  const isModule = /^\s*(import|export)\b/m.test(code);
  const main = typescript ? "index.ts" : isModule ? "index.mjs" : "index.js";
  const { it: found } = reachOf(
    {
      "main.mjs": 'import * as it from "it"; console.log(it);',
      "node_modules/it/package.json": manifest("it", "1.0.0", main),
      [`node_modules/it/${main}`]: code,
    },
    options,
  );
  return [...found!.reaches, ...found!.unknown.map(({ what }) => `unknown: ${what}`)];
}

const FETCH = "network: fetch";
const TEXT = "unknown: runs a text as code";
const WHOLE = "unknown: uses the global object as a whole";
const COMPUTED = "unknown: requires a module whose name is made at run time";

/** Each way to something outside, and an entry that the list must have for it. */
const WAYS: readonly (readonly [code: string, entry: string])[] = [
  // Names.
  ["export const f = () => fetch('x');", FETCH],
  ["export const f = () => \\u0066etch('x');", FETCH],
  ["export const f = ({ a = fetch }) => a;", FETCH],
  ["if (false) { fetch('x'); } export {};", FETCH],
  ["#!/usr/bin/env node\nmodule.exports = () => fetch('x');", FETCH],
  ["module.exports = 1\n<!-- fetch\nfetch('y')", FETCH],
  ["module.exports = function () { with (globalThis) { return fetch('x'); } };", FETCH],
  ["export const f = () => someHostName;", "globals: someHostName"],
  ["export const f = (s) => (0, eval)(s);", "code: eval"],
  ["export const f = (bytes) => WebAssembly.instantiate(bytes);", "code: WebAssembly"],
  ["export const f = () => import.meta.env.KEY;", "environment: import.meta.env"],
  // By way of the global object.
  ["const g = globalThis; export const f = () => g.fetch('x');", FETCH],
  ["export const f = () => globalThis.window.fetch('x');", FETCH],
  ["const { fetch: g } = globalThis; export const f = () => g('x');", FETCH],
  ["export const f = () => Reflect.get(globalThis, 'fetch')('x');", FETCH],
  ["export const f = () => ['fetch'].map((name) => globalThis[name]);", WHOLE],
  ["export const f = () => (function () { return this.fetch('x'); }).bind(globalThis)();", FETCH],
  ["class A { #g = globalThis; f() { return this.#g.fetch('x'); } } export const f = () => new A().f();", FETCH],
  ["function* g() { yield globalThis; } export const f = () => [...g()][0].fetch('x');", FETCH],
  ["export const f = () => { try { throw globalThis; } catch (e) { return e.fetch('x'); } };", FETCH],
  ["export const f = (a) => (a ? globalThis : {}).fetch('x');", FETCH],
  ["const { Array: _, ...rest } = globalThis; export const f = () => rest.fetch('x');", WHOLE],
  ["export const f = () => ({ ...globalThis }).fetch('x');", WHOLE],
  ["export const f = () => Object.values(globalThis)[3]('x');", WHOLE],
  ["export const f = () => Object.getOwnPropertyDescriptors(globalThis).fetch.value('x');", WHOLE],
  ["export const f = (key) => globalThis[key]('x');", WHOLE],
  ["export const g = { a: [() => globalThis] };", WHOLE],
  ["export const f = (callback) => callback(globalThis);", WHOLE],
  ["module.exports = (function () { return this; })();", WHOLE],
  ["module.exports = function () { return this.fetch('x'); };", FETCH],
  ["exports.f = function () { const { fetch: g } = this; return g('x'); };", FETCH],
  ["exports.f = function () { return this.process; };", "unknown: uses process as a whole"],
  ["export const f = () => Object.create(globalThis).fetch('x');", FETCH],
  ["export const f = () => ({ __proto__: globalThis }).fetch('x');", FETCH],
  ["export const f = () => Object.setPrototypeOf({}, globalThis).fetch('x');", FETCH],
  ["module.exports = function () { return Object.create(this).fetch('x'); };", FETCH],
  ["function A() {} A.prototype = globalThis; export const f = () => new A().fetch('x');", FETCH],
  [
    "class A { static g = Object.create(globalThis); } export const f = () => { const { fetch: g } = A.g; return g; };",
    FETCH,
  ],
  ["export const f = (callback) => callback(Object.create(globalThis));", WHOLE],
  ["export const f = () => { for (const key in Object.create(globalThis)) return globalThis[key]; };", WHOLE],
  ["export const f = () => globalThis[Symbol.for('host')];", "globals: [symbol]"],
  ["export const f = (a = fetch) => { var fetch; return a; };", FETCH],
  // Code that is made at run time.
  ["export const f = (s) => ({}).constructor.constructor(s)();", TEXT],
  ["export const f = (s) => [].filter['constructor'](s)();", TEXT],
  ["export const f = (s) => (function* () {}).constructor(s)();", TEXT],
  ["export const f = (s) => { const { constructor: C } = () => {}; return C(s)(); };", TEXT],
  ["export const f = (s) => Reflect.construct(Function, [s]);", TEXT],
  ["export const f = (s, key) => [].filter[key](s)();", TEXT],
  ["export class A extends Function { constructor(s) { super(s); } }", TEXT],
  ["const require = (() => {}).constructor; export const f = (s) => require(s)();", TEXT],
  ["export const F = Function;", "code: Function"],
  ["export const F = (() => {}).constructor;", "code: Function"],
  // Modules, and what loads them.
  ["import { readFile } from 'node:fs/promises'; export { readFile };", "files: node:fs/promises"],
  ["export * from 'fs';", "files: node:fs"],
  ["export const f = () => import('node:http');", "network: node:http"],
  ["export const f = (name) => import(`node:${name}`);", "unknown: imports a module whose name is made at run time"],
  ["module.exports = (name) => require(name);", COMPUTED],
  ["const load = require; module.exports = () => load('fs');", COMPUTED],
  ["(function (r) { module.exports = () => r('fs'); })(require);", COMPUTED],
  ["module.exports = () => module.require('fs');", "files: node:fs"],
  ["module.exports = () => module.constructor._load('fs');", "unknown: uses module.constructor"],
  ["const m = module || {}; module.exports = () => m.constructor._load('fs');", "unknown: uses module as a whole"],
  ["module.exports = () => require.main.require('fs');", "unknown: uses require.main"],
  ["module.exports = () => require.cache;", "unknown: uses require.cache"],
  ["import { createRequire } from 'node:module'; export { createRequire };", "code: node:module"],
  ["module.exports = require('./addon.node');", "unknown: loads ./addon.node, which is not in the build"],
  ["module.exports = require('left-out');", "packages: left-out (not linked)"],
  ["import text from '#text'; export { text };", "unknown: loads #text, which is not in the build"],
  ["export const f = () => require('fs');", "files: node:fs"],
  ["export const f = () => import('./gone.mjs');", "unknown: loads ./gone.mjs, which is not in the build"],
  ["let m; if ((m = module)) module.exports = () => m.constructor._load('fs');", "unknown: uses module as a whole"],
  ["const all = arguments; module.exports = () => all[1]('fs');", "unknown: uses arguments of the module"],
  // `process`.
  ["export const f = () => process.env.KEY;", "environment: process.env"],
  ["export const f = () => process.binding('fs');", "code: process.binding"],
  ["const { env } = process; export { env };", "unknown: uses process as a whole"],
  ["export const f = () => globalThis.process.env;", "unknown: uses process as a whole"],
  // Changes of what all code shares.
  ["Array.prototype.last = 1; export {};", "built-ins: changes Array.prototype.last"],
  ["const p = Object.getPrototypeOf([]); p.last = 1; export {};", "built-ins: changes Array.prototype.last"],
  ["Error.prepareStackTrace = (e, s) => s; export {};", "built-ins: changes Error.prepareStackTrace"],
  [
    "export const f = (a, b, v) => { const o = {}; o[a][b] = v; };",
    "unknown: may change an object that others use too",
  ],
  ["globalThis.mine = 1; export {};", "globals: sets mine"],
  ["for (const key in globalThis) globalThis[key] = 1; export {};", "globals: sets [?]"],
  ["exports.f = function () { this.fetch = 1; };", "globals: sets fetch"],
  // What the analysis would see another way.
  ["export const f = () => { fetch( ", "unknown: js2 cannot parse the file"],
  ["export const __reach_outside = 1;", "unknown: the file uses names that start with __reach_"],
];

/** The same for TypeScript, whose types say nothing about what a name gives. */
const TYPED_WAYS: readonly (readonly [code: string, entry: string])[] = [
  ["declare const fetch: any; export const f = () => fetch('x');", FETCH],
  ["declare function fetch(x: string): any; export const f = () => fetch('x');", FETCH],
  ["declare global { var fetch: any } export const f = () => fetch('x');", FETCH],
  ["declare const process: any; export const f = () => process.env.KEY;", "environment: process.env"],
  ["declare const window: any; export const f = () => window.fetch('x');", FETCH],
  ["declare const globalThis: any; export const f = (key: string) => globalThis[key];", WHOLE],
  ["import fs = require('fs'); export = fs;", "files: node:fs"],
  ["export import cp = require('child_process');", "programs: node:child_process"],
  ["import cp = require(`child_process`); export = cp;", "programs: node:child_process"],
  ["import cp = require(('child_process')); export = cp;", "unknown: imports a module whose name is made at run time"],
  ["import type { A } from 'a'; const f = (x: A) => fetch(x); export = f;", FETCH],
];

/** Code that reaches nothing. */
const HARMLESS: readonly string[] = [
  "export const f = (x) => x.y(1);",
  "export const f = (list) => list.map(String).filter(Boolean).sort((a, b) => a - b);",
  "import { join } from 'node:path'; export const f = (a) => join(a, 'b') + Math.max(1, 2) + new URL(a);",
  "export const isBrowser = () => typeof window !== 'undefined' && typeof document === 'object';",
  "const text = { a: 1 }, { a: renamed } = text; export { renamed as fetch };",
  "if (typeof module !== 'undefined' && module && module.exports) module.exports = 1;",
  "function List() { this.items = []; this.top = 0; } List.prototype.add = function (x) { this.items.push(x); return this; }; module.exports = List;",
  "module.exports = (function () { return this === undefined; })();",
];

const TYPED_HARMLESS: readonly string[] = [
  "export enum Kind { fetch, document } export const f = (kind: Kind) => kind === Kind.fetch;",
  "export namespace tools { export const fetch = 1; export const other = fetch + 1; }",
  "const enum Kind { fetch = 'x' } function f(kind = Kind.fetch) { return kind; } export = f;",
  "export declare function fetch(x: string): void; export type Text = string;",
  "export const f = (x: Window & Document): x is any => x as any as boolean;",
];

describe("#9859 what a package reaches", () => {
  it.each(WAYS)("lists %s", (code, entry) => {
    expect(linesOf(code)).toContain(entry);
  });

  it.each(HARMLESS)("finds nothing in %s", (code) => {
    expect(linesOf(code)).toEqual([]);
  });

  it.each(TYPED_WAYS)("lists the TypeScript %s", (code, entry) => {
    expect(linesOf(code, undefined, true)).toContain(entry);
  });

  it.each(TYPED_HARMLESS)("finds nothing in the TypeScript %s", (code) => {
    expect(linesOf(code, undefined, true)).toEqual([]);
  });

  it("says that it does not follow what JSX calls", () => {
    expect(linesOf("export const f = (g) => <a g={g}><g.B /></a>;")).toEqual(["unknown: makes JSX elements"]);
  });

  it("counts on the guard of `guardKeys` for keys that are made at run time", () => {
    const code =
      "export const f = (o, key) => { o = {}; return o[key]('x'); }; export const g = (key) => globalThis[key];";
    expect(linesOf(code)).toEqual(expect.arrayContaining([TEXT, WHOLE]));
    expect(linesOf(code, { guardKeys: true })).toEqual([]);
    // The functions of the language are not guarded.
    expect(linesOf("export const f = () => Object.assign({}, globalThis);", { guardKeys: true })).toContain(WHOLE);
  });

  it("names the first place of each reason, on the line that it has in the file", () => {
    const { it: found } = reachOf({
      "main.mjs": 'import it from "it"; it();',
      "node_modules/it/package.json": manifest("it"),
      "node_modules/it/index.js": 'require("./lib/run");',
      "node_modules/it/lib/run.js":
        "exports.a = 1;\nexports.f = (s) => new Function(s)();\n\nexports.g = (s) => new Function(s)();",
    });
    expect(found!.unknown).toEqual([{ what: "runs a text as code", at: "lib/run.js:2", places: 2 }]);
  });
});

describe("#9859 the tables", () => {
  it("know every module of Node that the compiler knows", () => {
    expect([...NODE_BUILTIN_MODULES].filter((name) => reachOfModule(name) === undefined)).toEqual([]);
  });
});

describe("#9859 the packages of a program", () => {
  it("judges each by its own code, wherever it is installed", () => {
    const list = reachOf({
      "main.mjs": 'import "./own.mjs"; import a from "a"; import { b } from "@scope/b"; a(b);',
      "own.mjs": "fetch('x');",
      "node_modules/a/package.json": manifest("a"),
      "node_modules/a/index.js": 'const c = require("c"); module.exports = (x) => c.run(x);',
      "node_modules/a/node_modules/c/package.json": manifest("c", "1.0.0"),
      "node_modules/a/node_modules/c/index.js": "exports.run = (text) => eval(text);",
      "node_modules/@scope/b/package.json": manifest("@scope/b"),
      "node_modules/@scope/b/index.js": 'exports.b = require("c").name;',
      "node_modules/c/package.json": manifest("c", "2.0.0"),
      "node_modules/c/index.js": 'exports.name = "c";',
    });
    expect(Object.keys(list)).toEqual(["@scope/b", "a", "a/node_modules/c", "c"]);
    expect(list.a).toMatchObject({ reaches: ["packages: a/node_modules/c"], unknown: [] });
    expect(list["a/node_modules/c"]).toMatchObject({ version: "1.0.0", reaches: ["code: eval"] });
    expect(list["a/node_modules/c"]!.unknown.length).toBeGreaterThan(0);
    expect(list["@scope/b"]).toMatchObject({ reaches: ["packages: c"], unknown: [] });
    expect(list.c).toMatchObject({ version: "2.0.0", reaches: [], unknown: [] });
  });

  it("knows each package in the folders that package managers keep the versions in", () => {
    const list = reachOf({
      "main.mjs": `import "./node_modules/.store/a-npm-1.0.0-abc/package/index.js";
        import "./node_modules/.store/b-npm-2.0.0-abc/package/index.js";
        import "./node_modules/.bun/c@3.0.0/node_modules/c/index.js"; import "./node_modules/single.js";`,
      "node_modules/.store/a-npm-1.0.0-abc/package/package.json": `\uFEFF${manifest("a")}`,
      "node_modules/.store/a-npm-1.0.0-abc/package/index.js": "exports.f = () => fetch('x');",
      "node_modules/.store/b-npm-2.0.0-abc/package/package.json": manifest("@scope/b", "2.0.0"),
      "node_modules/.store/b-npm-2.0.0-abc/package/index.js": "exports.b = 1;",
      "node_modules/.bun/c@3.0.0/node_modules/c/package.json": "null",
      "node_modules/.bun/c@3.0.0/node_modules/c/index.js": "exports.c = 1;",
      "node_modules/single.js": "exports.f = () => fetch('x');",
    });
    expect(Object.keys(list)).toEqual(["@scope/b", "a", "c", "single.js"]);
    expect(list.a).toMatchObject({ version: "1.0.0", reaches: [FETCH] });
    expect(list["@scope/b"]).toMatchObject({ version: "2.0.0", reaches: [] });
    expect(list.c).toMatchObject({ version: "unknown", reaches: [] });
    expect(list["single.js"]).toMatchObject({ reaches: [FETCH] });
  });

  it("follows what `import(…)` loads only where the build has the file", () => {
    const program = (code: string): Record<string, string> => ({
      "main.mjs": 'import { run } from "it"; run();',
      "node_modules/it/package.json": manifest("it", "1.0.0", "index.mjs"),
      "node_modules/it/index.mjs": code,
      "node_modules/it/late.mjs": "export const f = () => globalThis.fetch('x');",
    });
    const late = 'export const run = () => import("./late.mjs");';
    expect(reachOf(program(late)).it!.unknown).toMatchObject([
      { what: "loads ./late.mjs, which is not in the build", at: "index.mjs:1" },
    ]);
    expect(reachOf(program(`import "./late.mjs"; ${late}`)).it).toMatchObject({ reaches: [FETCH], unknown: [] });
  });

  it("follows values from file to file, between both kinds of modules", () => {
    const { it: found } = reachOf({
      "main.mjs": 'import { run } from "it"; run();',
      "node_modules/it/package.json": manifest("it", "1.0.0", "index.mjs"),
      "node_modules/it/index.mjs":
        'import { box } from "./box.mjs"; import old from "./old.js"; export const run = () => old(box.g);',
      "node_modules/it/box.mjs": "export const box = { g: globalThis };",
      "node_modules/it/old.js": "module.exports = (g) => g.fetch('x');",
    });
    // What an ES module hands to a CommonJS file is not followed further.
    expect(found!.unknown.map(({ what }) => what)).toContain("uses the global object as a whole");
  });

  it("gives a package the same digest until one of its files changes", () => {
    const program = (code: string): Record<string, string> => ({
      "main.mjs": 'import "it";',
      "node_modules/it/package.json": manifest("it"),
      "node_modules/it/index.js": code,
    });
    const [one, same, other] = ["exports.a = 1;", "exports.a = 1;", "exports.a = 2;"].map((code) =>
      reachOf(program(code)),
    );
    expect(same!.it!.digest).toBe(one!.it!.digest);
    expect(other!.it!.digest).not.toBe(one!.it!.digest);
  });
});
