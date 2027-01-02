// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10768) Node's `console` as a module and for a program that names what js2's own lacks, and the other public modules. */
import { describe, expect, it } from "vitest";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { LIBRARY_FILE } from "../src/shared/contracts/node-library-files.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const CONSOLE = `
import { Console } from "node:console";
import { Writable } from "node:stream";
console.log("plain", { a: 1 });
console.table([{ a: 1, b: "x" }]);
console.table([[1, 2]], ["0"]);
console.group("G");
console.log("in\\ntwo");
console.warn("w");
console.groupEnd();
console.log("%s:%d %o", "a", 1, [2]);
console.count(), console.count("x"), console.countReset(), console.count();
console.dir({ a: { b: 1 } }, { depth: 0 });
console.assert(1 === 2, "is %s", "wrong");
console.timeLog("none");
if (console.timeStamp) console.timeStamp();
console.log(console.log.name, Object.prototype.toString.call(console), globalThis.console === console);
const { log } = console;
log("free", console instanceof Console);
let written = "";
const stdout = new Writable({ write: (chunk, encoding, done) => { written += chunk; done(); } });
const own = new Console({ stdout, inspectOptions: { depth: 0 } });
own.group("g"), own.log({ a: { b: 1 } }), own.groupEnd(), own.error("bad");
console.log(JSON.stringify(written));
`;

const OTHERS = `
import { ReadableStream } from "node:stream/web";
import Readable from "_stream_readable";
console.log(typeof Readable.from);
for await (const part of new ReadableStream({ start(it) { it.enqueue("a"); it.close(); } })) console.log(part);
console.log(/^\\d+$/.test(process.versions.modules), /^\\d+\\.\\d+/.test(process.versions.v8));
`;

const withoutId = (errors: string): string => errors.replace(/\(node:\d+\)/g, "(node)");

it("prints with Node's console what Node prints", { timeout: 600_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(CONSOLE);
  expect(wasi.lines).toEqual(node.lines);
  expect(withoutId(wasi.errors)).toBe(withoutId(node.errors));
});

it("prints with the other modules what Node prints", { timeout: 600_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(OTHERS);
  expect(wasi.lines).toEqual(node.lines);
  // Node 25 itself warns of the older names.
  expect(wasi.errors).toBe("");
});

describe("the choice of the console", () => {
  const isNodes = (text: string, name = "a.ts"): boolean =>
    LIBRARY_FILE in
    joinNodeModules({ files: { [name]: text, "b.js": "console.log(1);" } }, { provided: () => undefined }).files;

  it.each([
    "const keep = { console };",
    "const keep = { console: console };",
    'const keep = { "console": console };',
    'const keep = { ["console"]: console };',
    'const keep = {}; keep["console"] = console;',
    "const keep = {}; keep.console = console;",
    'const k = "console"; const keep = {}; keep[k] = console;',
    'const k = "console"; const keep = { [k]: console };',
  ])("follows a stored console in %s", (store) => {
    for (const read of ["keep.console", 'keep["console"]']) {
      expect(isNodes(`${store} ${read}.count();`)).toBe(true);
      expect(isNodes(`${store} ${read}.log(1);`)).toBe(false);
    }
  });

  it("follows a stored console through a renamed import", () => {
    const files = {
      "a.ts": 'export const holder = { "logger": console };',
      "b.ts": 'import { holder as renamed } from "./a.js"; renamed["logger"].count();',
    };
    expect(LIBRARY_FILE in joinNodeModules({ files }, { provided: () => undefined }).files).toBe(true);
  });

  it("uses a constant key only in its declaring scope", () => {
    const stored = 'const k = "console"; const keep = { [k]: console };';
    expect(isNodes(`${stored} keep[k].count();`)).toBe(true);
    expect(isNodes(`${stored} keep[k].log(1); obj.unrelated.count();`)).toBe(false);
    expect(isNodes(`${stored} function put(k) { keep[k] = console; keep.logger.count(); } put("logger");`)).toBe(true);
  });

  it.each([
    "console.table([]);",
    "globalThis.console.table([]);",
    "const { console: c } = globalThis; c.table([]);",
    "const { log, time } = console;",
    "export const profile = console.profile && ((name) => console.profile(name));",
    "const c = console; c.group();",
    "class Logger { out = console; open() { this.out.group(); } }",
    "const keep = { console }; export const has = () => !!keep.console.profile;",
    'import { Console } from "node:console";',
    "function forward({ count }) { count(); } forward(console);",
    "function forwardTo(anyConsole) { return Object.keys(anyConsole); } forwardTo(console);",
    "console.log(Object.entries(globalThis.console).length);",
    "const print = (console) => { for (const name in console) name; }; print(console);",
    "const copy = { ...globalThis.console }; copy;",
    "function wrap(target) { return Object.keys(target).length; } wrap(console);",
    "const keep = { logger: console }; for (const name in keep.logger) name;",
    "class Log { constructor(to) { this.to = to; } has(name) { return !!this.to[name]; } } new Log(console);",
    "const named = ['log'].map((name) => typeof console[name]); named;",
    "Object.keys(console || {}); Object.keys(console as any);",
    "const { console: { log, trace } } = globalThis; log(trace);",
  ])("is Node's for %s", (text) => expect(isNodes(text)).toBe(true));

  it.each([
    "console.error(1); const all = console;",
    "const all = console; all.log(Object.keys({ a: 1 }));",
    "const keep = { console }; keep.console.log(1);",
    "const console = { table() {} }; console.table();",
    "console = { table() {} }; console.table();",
    "// Object.keys(console)\nconst all = console; all.log(1);",
    "const all = Object.assign({}, { console }); all.console['log'](1);",
    "function one() { var it; it = console; it.log(1); } function other(key) { var it; it = {}; return it[key]; } one(other);",
    "const log = console.log.bind(console); function bind(to, key) { to[key]; } bind({}, log);",
    "function wrap(to) { to.log(1); } wrap(console); function other(to) { return Object.keys(to); } other({});",
    "typeof console; console.log(new Map().clear()); console.toString();",
    'import type { Console } from "node:console"; console.log(1);',
  ])("is js2's own for %s", (text) => expect(isNodes(text)).toBe(false));
});
