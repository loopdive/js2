// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8802 — Node's own modules as program text: what a file of `lib/` needs, the generated primordials, the loader and
// js2's bindings, a CommonJS program as one script, and the census of what refuses those files. No checkout of Node and
// no network: the library here is a few lines, and the programs run in the Node that runs the tests. That js2 passes a
// CommonJS program of its own files is in issue-8549's "against Node".

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import vm from "node:vm";
import { types as nodeTypes } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gapKind } from "../scripts/ir-census/gap-kind.mjs";
import { commonJsProgram, END, type RequireTarget } from "../scripts/node-lib/commonjs.mts";
import { checkMembers } from "../scripts/node-lib/program.mts";
import { libraryFacts, NodeLibrary } from "../scripts/node-lib/lib-source.mts";
import { libraryFiles, libraryText, missingParts, wholeModules } from "../src/node-library/library-text.js";
import { primordialsText } from "../src/node-library/primordials.js";
import { TOP_LEVEL, variantsOf, WHOLE } from "../scripts/node-lib/variants.mts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function directory(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "js2-node-lib-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

/** The shape of Node's `primordials.js`: helpers, copies in loops, and names written by hand. */
const PRIMORDIALS = `'use strict';
const { apply, bind, call } = Function.prototype;
const uncurryThis = bind.bind(call);
primordials.uncurryThis = uncurryThis;
const applyBind = bind.bind(apply);
primordials.applyBind = applyBind;
const varargsMethods = ['ArrayPrototypePush', 'MathMax'];
[ 'Map', 'String' ].forEach((name) => {});
const { Map, MapPrototypeGet, ObjectFreeze } = primordials;
primordials.SafeMap = ObjectFreeze(class SafeMap extends Map {});
primordials.unusedHere = nothingDefinesThis;
`;

const library = (files: Record<string, string>): NodeLibrary =>
  new NodeLibrary(
    directory({
      "lib/internal/per_context/primordials.js": PRIMORDIALS,
      ...Object.fromEntries(Object.entries(files).map(([id, text]) => [`lib/${id}.js`, text])),
    }),
  );

/** What `require(id)` of a library of `files` answers, and what it asked for in vain. */
function load(files: Record<string, string>, id: string) {
  const gaps: string[] = [];
  const text = libraryText(library(files), wholeModules([id]));
  const require = (vm.runInThisContext(`(${text})`) as (gaps: string[], cwd: string) => (id: string) => any)(
    gaps,
    "/w",
  );
  return { gaps, require };
}

describe("#8802 what a file of lib/ needs", () => {
  it("tells what loading takes from what a function takes, and names the members read", () => {
    const file = libraryFacts(
      "x",
      `const { ArrayFrom, SafeMap: M } = primordials;
let a;
({ a } = internalBinding('util'));
const { isDate } = internalBinding('types');
const errno = internalBinding('uv').errname;
const { d: { e } } = internalBinding('g').h;
const { b } = require('internal/b');
function f() { require('internal/b'); require('internal/c'); internalBinding('fs'); getOptionValue('--x'); }
if (internalBinding('config').hasIntl) internalBinding('icu');
`,
    );
    expect(file.primordials).toEqual(["ArrayFrom", "SafeMap"]);
    expect(file.requires).toEqual([
      { name: "internal/b", lazy: false },
      { name: "internal/c", lazy: true },
    ]);
    expect(file.bindings).toEqual([
      { name: "util", lazy: false, members: ["a"] },
      { name: "types", lazy: false, members: ["isDate"] },
      { name: "uv", lazy: false, members: ["errname"] },
      { name: "g", lazy: false, members: ["h", "h.d", "h.d.e"] },
      { name: "fs", lazy: true, members: [] },
      { name: "config", lazy: false, members: ["hasIntl"] },
      { name: "icu", lazy: true, members: [] },
    ]);
    expect(file.options).toEqual(["--x"]);
  });

  it("closes over what loads, cycles included", () => {
    const lib = library({ a: "require('b');", b: "require('a'); () => require('c');", c: "internalBinding('nope');" });
    expect(lib.loadClosure(["a"]).map(({ id }) => id)).toEqual(["a", "b"]);
    expect(missingParts(lib, "a")).toEqual([]);
    expect(missingParts(lib, "c")).toEqual(["internalBinding('nope')"]);
    expect(missingParts(lib, "d")).toEqual(["d"]);
    const computed = library({ a: "require(`internal/${x}`);", b: "() => require(x);" });
    expect(missingParts(computed, "a")).toEqual(["(computed specifier)"]);
    expect(missingParts(computed, "b")).toEqual([]);
    expect(() => lib.loadClosure(["d"])).toThrow("no module d");
  });
});

describe("#8802 generated primordials", () => {
  const define = (needed: string[]) => {
    const { text, unknown } = primordialsText(PRIMORDIALS, needed);
    const primordials: Record<string, any> = {};
    new Function("primordials", text)(primordials);
    return { primordials, unknown, text };
  };

  it("copies methods, getters and hidden prototypes the way Node does", () => {
    const { primordials, unknown } = define([
      "ArrayPrototypePushApply",
      "MapPrototypeGetSize",
      "MathMaxApply",
      "NumberMAX_SAFE_INTEGER",
      "PromiseResolve",
      "StringPrototypeSlice",
      "SymbolIterator",
      "TypedArrayPrototypeGetLength",
      "ArrayIteratorPrototypeNext",
    ]);
    expect(unknown).toEqual([]);
    expect(primordials.StringPrototypeSlice("abc", 1)).toBe("bc");
    expect(primordials.MapPrototypeGetSize(new Map([[1, 2]]))).toBe(1);
    expect(primordials.MathMaxApply([1, 3, 2])).toBe(3);
    expect(primordials.NumberMAX_SAFE_INTEGER).toBe(Number.MAX_SAFE_INTEGER);
    expect(primordials.PromiseResolve(1)).toBeInstanceOf(Promise);
    expect(primordials.SymbolIterator).toBe(Symbol.iterator);
    expect(primordials.TypedArrayPrototypeGetLength(new Uint8Array(3))).toBe(3);
    expect(primordials.ArrayIteratorPrototypeNext([7][Symbol.iterator]())).toEqual({ value: 7, done: false });
    const list = [1];
    primordials.ArrayPrototypePushApply(list, [2, 3]);
    expect(list).toEqual([1, 2, 3]);
  });

  it("is strict, frozen and without a prototype, as Node's", () => {
    const { primordials, text } = define(["SafeMap"]);
    expect(text.startsWith('"use strict";')).toBe(true);
    expect(Object.isFrozen(primordials)).toBe(true);
    expect(load({ a: "module.exports = Reflect.getPrototypeOf(primordials);" }, "a").require("a")).toBeNull();
  });

  it("makes an Apply only for Node's varargsMethods, and knows every hidden prototype", () => {
    expect(define(["StringPrototypeSliceApply", "MathMinApply"]).unknown).toEqual([
      "StringPrototypeSliceApply",
      "MathMinApply",
    ]);
    const { primordials, unknown } = define(["IteratorHelperPrototypeNext", "WrapForValidIteratorPrototypeNext"]);
    expect(unknown).toEqual([]);
    expect(primordials.IteratorHelperPrototypeNext([7].values().map((x) => x + 1))).toEqual({ value: 8, done: false });
    const wrapped = Iterator.from({ next: () => ({ value: 7, done: false }) });
    expect(primordials.WrapForValidIteratorPrototypeNext(wrapped)).toEqual({ value: 7, done: false });
  });

  it("keeps Node's text for what it writes by hand, and only what is asked for", () => {
    const { primordials, text } = define(["SafeMap"]);
    expect(new primordials.SafeMap([[1, 2]]).get(1)).toBe(2);
    expect(Object.isFrozen(primordials.SafeMap)).toBe(true);
    expect(text).toContain("class SafeMap extends Map {}");
    expect(text).not.toContain("nothingDefinesThis");
    expect(primordials).not.toHaveProperty("MapPrototypeGet");
  });

  it("names what nothing defines, and the program is then not built", () => {
    expect(define(["StringPrototypeNope"]).unknown).toEqual(["StringPrototypeNope"]);
    const lib = library({ a: "const { StringPrototypeNope } = primordials; StringPrototypeNope();" });
    expect(() => libraryText(lib, wholeModules(["a"]))).toThrow(
      "no definition for the primordials StringPrototypeNope",
    );
  });
});

/** What a program with `util` also holds: the files a deprecated function loads (#9079). */
const WARNING_FILES = { events: "", "internal/events/symbols": "", path: "", "internal/process/warning": "" };

describe("#8802 Node's modules behind js2's loader", () => {
  it("runs each file once in Node's wrapper, also through a cycle", () => {
    const { require, gaps } = load(
      {
        a: "exports.early = 1; const b = require('internal/b'); exports.seen = b.seen; exports.id = module.id;",
        "internal/b":
          "const { StringPrototypeSlice: s } = primordials; exports.seen = [require('a').early, s('xy', 1)];",
      },
      "a",
    );
    expect(require("a")).toEqual({ early: 1, seen: [1, "y"], id: "a" });
    expect(require("a")).toBe(require("a"));
    expect(gaps).toEqual([]);
  });

  it.each([
    ["the use of a module outside the program", "() => require('internal/lazy')()", "the module 'internal/lazy'"],
    ["a binding js2 lacks", "() => internalBinding('nope')", "internalBinding('nope')"],
    ["a function of a binding", "internalBinding('util').sleep", "internalBinding('util').sleep"],
    ["a value of a binding", "() => internalBinding('options').types", "internalBinding('options').types"],
    ["a value of process", "() => process.title", "process.title"],
    ["an assignment to process", "() => { process.title = 1; }", "process.title"],
    ["a version of process", "() => process.versions.uv", "process.versions.uv"],
    ["a method of process", "() => process.cpuUsage()", "process.cpuUsage"],
  ])("throws for %s, and records it", (_what, use, name) => {
    const { require, gaps } = load({ a: `module.exports = ${use};` }, "a");
    const ask = require("a");
    expect(gaps).toEqual([]);
    expect(() => ask()).toThrow(`js2 does not provide ${name}`);
    expect(gaps).toEqual([name]);
  });

  it("throws at once for a module outside a program that names the members it takes (#11058)", () => {
    const text = libraryText(
      library({ a: "exports.b = () => require('internal/lazy');" }),
      new Map([["a", new Set(["b"])]]),
    );
    const gaps: string[] = [];
    const { b } = vm.runInThisContext(`(${text})`)(gaps, "/w")("a");
    expect(() => b()).toThrow("js2 does not provide the module 'internal/lazy'");
    expect(gaps).toEqual(["the module 'internal/lazy'"]);
  });

  it("has no versions of ICU, as a Node that was built without it", () => {
    const names = "['cldr', 'icu', 'tz', 'unicode']";
    const { require, gaps } = load({ a: `module.exports = ${names}.map((name) => process.versions[name]);` }, "a");
    expect(require("a")).toEqual([undefined, undefined, undefined, undefined]);
    expect(gaps).toEqual([]);
  });

  it("puts js2's own file in the place of one that needs more than there is", () => {
    const files = {
      a: `const { isURL } = require("internal/url"); module.exports = [isURL({}), isURL({ href: "h", protocol: "p" })];`,
      b: `module.exports = require("internal/url").URLParse;`,
      "internal/url": `internalBinding("nope"); require("nowhere");`,
    };
    expect(missingParts(library(files), "a")).toEqual([]);
    expect(load(files, "a").require("a")).toEqual([false, true]);
    const { gaps, require } = load(files, "b");
    expect(() => require("b")).toThrow("js2 does not provide internal/url.URLParse");
    expect(gaps).toEqual(["internal/url.URLParse"]);
  });

  it("takes Node's `internal/url` only for a program with `url`", () => {
    const files = {
      inspect: "module.exports = require('internal/url').isURL({ href: 'a:b', protocol: 'a:' });",
      url: "module.exports = [require('internal/url').isURL(), require('inspect')];",
      "internal/url": "module.exports.isURL = () => 'own';",
    };
    expect(load(files, "inspect").require("inspect")).toBe(true);
    expect(load(files, "url").require("url")).toEqual(["own", "own"]);
  });

  it("holds what a module of the program loads at its first use, and starts `debuglog` as Node does", () => {
    const files = {
      ...WARNING_FILES,
      "a/strict": `module.exports = require("util").equal();`,
      util: `exports.equal = () => require("internal/util/comparisons").equal;`,
      "internal/util/comparisons": `exports.equal = require("internal/util/debuglog").enabled();`,
      "internal/util/debuglog": `let on; exports.initializeDebugEnv = (v) => { on = v; }; exports.enabled = () => String(on);`,
    };
    expect(load(files, "a/strict").require("a/strict")).toBe("undefined");
    const { "internal/util/comparisons": _comparisons, ...without } = files;
    expect(missingParts(library(without), "a/strict")).toEqual(["internal/util/comparisons"]);
  });

  it("makes `process` an emitter at its first listener, and warns through Node's own file", async () => {
    const files = {
      a: `module.exports = { warn: () => process.emitWarning("old"), hear: (f) => process.on("warning", f), process };`,
      events: `const E = module.exports = function EventEmitter() { this.heard = {}; };
E.prototype.on = function (name, f) { (this.heard[name] ??= []).push(f); return this; };
E.prototype.emit = function (name, ...args) { for (const f of this.heard[name] ?? []) f(...args); };`,
      "internal/events/symbols": "",
      path: "",
      "internal/process/warning": `const { error } = require("internal/console/global");
exports.onWarning = (warning) => error("shown " + warning);
exports.emitWarning = (warning) => process.nextTick((...args) => process.emit("warning", ...args), warning);`,
    };
    const shown = vi.spyOn(console, "error").mockImplementation(() => {});
    const { require, gaps } = load(files, "a");
    const { warn, hear, process: own } = require("a");
    expect(Object.hasOwn(own, "on")).toBe(true);
    const heard: unknown[] = [];
    expect(hear((warning: unknown) => heard.push(warning))).toBe(own);
    expect(Object.hasOwn(own, "on")).toBe(false);
    warn();
    expect(heard).toEqual([]);
    await Promise.resolve();
    expect(heard).toEqual(["old"]);
    expect(shown.mock.calls).toEqual([["shown old"]]);
    expect(gaps).toEqual([]);
  });

  it("holds the module of a lazy export where the program names that export, if js2 has what it needs", () => {
    const files = {
      util: `const defineLazyProperties = () => {};
defineLazyProperties(module.exports, 'internal/encoding', ['TextDecoder', 'TextEncoder']);
defineLazyProperties(module.exports, 'internal/lacking', ['Lacking']);`,
      "internal/encoding": "() => require('string_decoder');",
      "internal/lacking": "internalBinding('nope');",
      string_decoder: "",
      "internal/util/comparisons": "",
      ...WARNING_FILES,
    };
    const held = (...words: string[]) =>
      libraryFiles(library(files), ["util"], (name) => words.includes(name)).map(({ id }) => id);
    expect(held()).not.toContain("internal/encoding");
    expect(held("TextEncoder")).toEqual(expect.arrayContaining(["internal/encoding", "string_decoder"]));
    expect(held("Lacking")).toEqual(held());
  });

  it("does not build a module that would read an undefined member or option", () => {
    const check = (files: Record<string, string>) => {
      const lib = library(files);
      checkMembers(lib, libraryFiles(lib, ["a"]));
    };
    expect(() => check({ a: "const { gone } = internalBinding('util');" })).toThrow(
      "say nothing about a: internalBinding('util').gone",
    );
    const nested = "const { privateSymbols: { gone } } = internalBinding('util');";
    expect(() => check({ a: nested })).toThrow("internalBinding('util').privateSymbols.gone");
    expect(() => check({ a: "() => getOptionValue('--gone');" })).toThrow("the option --gone");
    expect(() => check({ a: "() => process.gone;" })).toThrow("a: process.gone");
    expect(() => check({ a: "() => process.env.ANY;" })).not.toThrow();
  });
});

describe("#8802 js2's bindings", () => {
  const binding = (name: string) => load({ a: `module.exports = internalBinding('${name}');` }, "a").require("a");

  // js2's own two functions, as Node can answer them.
  const { isPromise, isProxy } = nodeTypes;
  beforeEach(() => {
    vi.stubGlobal("__js2wasm_has_slot", (value: unknown, slot: string) =>
      slot === "promise" ? isPromise(value) : slot === "proxy" && isProxy(value),
    );
    vi.stubGlobal("__js2wasm_slot", (value: { slots?: Record<string, unknown> }, slot: string) => value.slots?.[slot]);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("tells the kind of a function, a namespace object and a promise", async () => {
    const types = binding("types");
    // Vitest hands a test a copy of a namespace object.
    const importModuleDynamically = vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER;
    const namespace = await vm.runInThisContext("import('node:path')", { importModuleDynamically });
    const functions = [() => 0, async () => 0, function* () {}, async function* () {}, (async () => 0).bind(null)];
    expect(functions.map(types.isAsyncFunction)).toEqual([false, true, false, true, false]);
    expect(functions.map(types.isGeneratorFunction)).toEqual([false, false, true, true, false]);
    const objects = [namespace, { __proto__: null }, {}, 1];
    expect(objects.map(types.isModuleNamespaceObject)).toEqual([true, false, false, false]);
    expect([Promise.resolve(), Object.create(Promise.prototype)].map(types.isPromise)).toEqual([true, false]);
  });

  it("gives the details of proxies and promises as Node's C++ does", () => {
    const { getProxyDetails, getPromiseDetails } = binding("util");
    // The slots of the stubbed `__js2wasm_slot` come through the proxy from its target.
    const proxy = (slots: object) => new Proxy({ slots }, {});
    expect(getProxyDetails({}, true)).toBe(undefined);
    expect(getProxyDetails(proxy({ proxyTarget: "t", proxyHandler: "h" }))).toEqual(["t", "h"]);
    expect(getProxyDetails(proxy({ proxyTarget: "t", proxyHandler: "h" }), false)).toBe("t");
    expect(getProxyDetails(proxy({ proxyTarget: "t" }), true)).toEqual([null, null]);
    expect(getProxyDetails(proxy({ proxyTarget: "t" }), false)).toBe(null);
    const promise = (slots: object) => Object.assign(Promise.resolve(), { slots });
    expect(getPromiseDetails(1)).toBe(undefined);
    expect(getPromiseDetails(promise({ promiseState: 0, promiseResult: "r" }))).toEqual([0]);
    expect(getPromiseDetails(promise({ promiseState: 2, promiseResult: "r" }))).toEqual([2, "r"]);
  });

  it("lists what an iterator of a Map or Set still holds", () => {
    vi.stubGlobal("nodeTypes", nodeTypes);
    const files = {
      a: `require("internal/util/types"); module.exports = internalBinding("util").previewEntries;`,
      "internal/util/types": "module.exports = nodeTypes;",
    };
    const { gaps, require } = load(files, "a");
    const preview = require("a") as (value: unknown, isIterator?: boolean) => unknown;
    const iterator = (iteratorCopy: unknown[], iteratorKind: number) => ({ slots: { iteratorCopy, iteratorKind } });
    // The answers of Node 24's own binding.
    expect(preview(iterator([[1, ["a"]]], 2), true)).toEqual([[1, ["a"]], true]);
    expect(preview(iterator([[1, 2]], 1), true)).toEqual([[[1, 2]], false]);
    expect(preview(iterator([1], 0))).toEqual([1]);
    expect([preview({}, true), preview(1)]).toEqual([undefined, undefined]);
    expect(() => preview(new WeakSet())).toThrow("previewEntries of a WeakMap or WeakSet");
    expect(gaps).toHaveLength(1);
  });

  it("runs the callbacks of `nextTick` and the timers when Node's C++ does", async () => {
    const log: string[] = [];
    vi.stubGlobal("log", log);
    const later: (() => void)[] = [];
    vi.stubGlobal("later", later);
    // As js2 without a host that tells the time.
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    vi.stubGlobal("__js2wasm_run_jobs", () => {});
    const files = {
      a: `const { tickInfo, setTickCallback } = internalBinding("task_queue");
exports.timers = internalBinding("timers");
exports.nextTick = (text) => { ticks.push(text); tickInfo[0] = 1; };
const ticks = [];
setTickCallback(() => { tickInfo[0] = 0; log.push(...ticks.splice(0)); later.pop()?.(); });
exports.end = () => require.library.enter(() => {});
require("internal/process/task_queues"); require("timers");`,
      // Node's file answers when the next list is due: negative where nothing waits for it, 0 for none.
      "internal/timers": `const due = [-20, 20, 0, 20, 0, 0];
exports.immediateInfoFields = { kCount: 0, kRefCount: 1, kHasOutstanding: 2 };
exports.getTimerCallbacks = () => ({
  processTimers() {
    log.push("timers");
    if (later.length > 0) internalBinding("task_queue").tickInfo[0] = 1;
    return due.shift();
  },
  processImmediate() {
    log.push("immediates");
    internalBinding("timers").immediateInfo[1] = 0;
  },
});`,
      "internal/perf/utils": `exports.now = internalBinding("performance").now;`,
      "internal/process/task_queues": `exports.setupTaskQueue = () => ({});`,
      timers: "",
    };
    const { gaps, require } = load({ ...files, a: `require("internal/timers"); ${files.a}` }, "a");
    const { timers, nextTick, end } = require("a");
    const quiet = () => new Promise((done) => setTimeout(done, 60));
    nextTick("script");
    void Promise.resolve().then(() => log.push("job"));
    end();
    expect(log.splice(0)).toEqual(["script"]);
    await quiet();
    expect(log.splice(0)).toEqual(["job"]);
    // Scheduled by a reaction: after those that are due.
    void Promise.resolve()
      .then(() => nextTick("late"))
      .then(() => log.push("job"));
    await quiet();
    expect(log.splice(0)).toEqual(["job", "late"]);

    timers.toggleTimerRef(true);
    timers.scheduleTimer(1);
    timers.immediateInfo[1] = 1;
    timers.toggleImmediateRef(true);
    await quiet();
    // The program does not wait for the second and the third, but goes on for the timer of `quiet`.
    expect(log.splice(0).sort()).toEqual(["immediates", "timers", "timers", "timers"]);
    // Without a reference no immediate runs.
    timers.toggleImmediateRef(true);
    await quiet();
    expect(log.splice(0)).toEqual([]);
    // What a callback of the queues starts, after the last list was done.
    const start = () => {
      timers.scheduleTimer(1);
      timers.toggleTimerRef(true);
    };
    later.push(start, () => {});
    start();
    await quiet();
    expect(log.splice(0)).toEqual(["timers", "timers", "timers"]);
    expect(timers.getLibuvNow()).toBe(21);
    clock.mockRestore();
    expect(gaps).toEqual([]);
  });

  it("keeps the ids of nested resources when Node's own stack of them is full", () => {
    const { async_hook_fields, async_id_fields, constants, ...binding_ } = binding("async_wrap");
    const { kExecutionAsyncId, kStackLength, kTriggerAsyncId } = constants;
    async_hook_fields[kStackLength] = 16;
    async_id_fields.set([7, 6], kExecutionAsyncId);
    binding_.pushAsyncContext(9, 8);
    expect([async_id_fields[kExecutionAsyncId], async_id_fields[kTriggerAsyncId]]).toEqual([9, 8]);
    expect(async_hook_fields[kStackLength]).toBe(17);
    expect([...binding("async_wrap").async_ids_stack]).toHaveLength(32);
  });

  it("names what made an object whose prototypes do not tell", () => {
    vi.stubGlobal("nodeTypes", { isFloat16Array: () => false, ...nodeTypes });
    const files = {
      a: `require("internal/util/types"); module.exports = internalBinding("util").getConstructorName;`,
      "internal/util/types": "module.exports = nodeTypes;",
    };
    const nameOf = load(files, "a").require("a") as (value: object) => string;
    function argumentsObject() {
      // biome-ignore lint/style/noArguments: the object itself is asked for
      return arguments;
    }
    const named = {
      Object: [{}, new Proxy([], {})],
      Array: [[]],
      Function: [() => 0, class {}],
      Error: [new Error("e")],
      Arguments: [argumentsObject()],
      Generator: [(function* () {})()],
      Map: [new Map()],
      MapIterator: [new Map().keys()],
      Uint8Array: [new Uint8Array(1)],
      SharedArrayBuffer: [new SharedArrayBuffer(1)],
      Number: [Object(1)],
      Symbol: [Object(Symbol())],
    };
    for (const [name, values] of Object.entries(named))
      for (const value of values) {
        if (!nodeTypes.isProxy(value)) Object.setPrototypeOf(value, null);
        expect(nameOf(value)).toBe(name);
      }
  });

  it("encodes and decodes UTF-8 as TextEncoder and TextDecoder do", () => {
    vi.stubGlobal("nodeTypes", nodeTypes);
    const files = {
      a: `internalBinding("buffer"); require("internal/errors"); require("internal/util/types");
module.exports = internalBinding("encoding_binding");`,
      "internal/util/types": "module.exports = nodeTypes;",
      "internal/errors": `const code = (name) => class extends TypeError { code = name; };
exports.codes = {
  ERR_INVALID_ARG_TYPE: code("ERR_INVALID_ARG_TYPE"),
  ERR_ENCODING_INVALID_ENCODED_DATA: code("ERR_ENCODING_INVALID_ENCODED_DATA"),
};`,
      "internal/v8/startup_snapshot": "",
    };
    const { decodeUTF8, encodeInto, encodeIntoResults, encodeUtf8String } = load(files, "a").require("a");
    for (const text of ["", "aé€😀z", "\ud800x\udc00", "\ufeffb"]) {
      const bytes = new TextEncoder().encode(text);
      expect(encodeUtf8String(text)).toEqual(bytes);
      for (let size = 0; size <= bytes.length + 1; size++) {
        const [ours, node] = [new Uint8Array(size), new Uint8Array(size)];
        const { read, written } = new TextEncoder().encodeInto(text, node);
        encodeInto(text, ours);
        expect([...encodeIntoResults]).toEqual([read, written]);
        expect(ours).toEqual(node);
        const cut = bytes.slice(0, size);
        for (const ignoreBOM of [true, false]) {
          expect(decodeUTF8(cut, ignoreBOM, false)).toBe(new TextDecoder("utf-8", { ignoreBOM }).decode(cut));
          expect(decodeUTF8(cut.buffer, ignoreBOM, false)).toBe(decodeUTF8(cut, ignoreBOM, false));
        }
      }
    }
    const thrown = (input: unknown): unknown => {
      try {
        return decodeUTF8(input, false, true);
      } catch (error) {
        return (error as { code: string }).code;
      }
    };
    expect(thrown(new Uint8Array([97]))).toBe("a");
    expect(thrown(new Uint8Array([255]))).toBe("ERR_ENCODING_INVALID_ENCODED_DATA");
    expect(thrown("a")).toBe("ERR_INVALID_ARG_TYPE");
  });

  it("tells objects by their internal slots", () => {
    const types = binding("types");
    expect(types.isDate(new Date())).toBe(true);
    expect(types.isDate(Object.create(Date.prototype))).toBe(false);
    expect(types.isMap(new Map())).toBe(true);
    expect(types.isMap(new Set())).toBe(false);
    expect(types.isNumberObject(Object(1))).toBe(true);
    expect(types.isNumberObject(1)).toBe(false);
  });

  it("does not ask what the program put in place of a method", () => {
    const types = binding("types");
    const { has } = WeakMap.prototype;
    WeakMap.prototype.has = () => true;
    try {
      expect(types.isWeakMap({})).toBe(false);
      expect(types.isWeakMap(new WeakMap())).toBe(true);
      expect(types.isWeakSet(new WeakMap())).toBe(false);
    } finally {
      WeakMap.prototype.has = has;
    }
  });

  it("answers for the system what `process` names, and nothing it cannot know", () => {
    const os = binding("os");
    const [type, version, release, machine] = os.getOSInformation({});
    expect([type, version, release, machine]).toEqual(["Linux", "", "", "x86_64"]);
    expect([os.isBigEndian, os.getAvailableParallelism(), os.getCPUs()]).toEqual([false, 1, undefined]);
    expect(binding("credentials").getTempDir()).toBe("/tmp");
  });

  it("parses a URL as Node does, whole and by its offsets", () => {
    const { parse, canParse, urlComponents } = binding("url");
    const bases = [undefined, "http://u:p@h:81/a/b?q#f", "file:///C:/x/y", "foo://h/a/b", "mailto:x"];
    // prettier-ignore
    const inputs = [
      "HTTP://User:p@ss@EXAMPLE.com:80/a/./b/../c d?q='x'#fr ag", "https://h:65536/", "//h2/p", "/p", "p?x", "?y", "#z", "",
      "..\\..\\up", "file:c|/dir/..", "file://localhost/%2e%2E/x", "D:/x", "http://0x7f.1/", "http://1.2.3.4.5/", "http://256/",
      "http://[1:0:0:4::8]/", "http://[::1.2.3.4]:8080", "http://[::1", "http://a b/", "http:///h", "foo:/.//p",
      "foo://[::1]:0/", "\t java\nscript:alert(1) ", "http://%41.com/%zz\ud800é", "ws://h:80", "http://@/", "http://a:b@h:/",
      "http://é.com", "https://例え。テスト:8443/path?q=1#frag", "http://xn--bcher-kva.de/", "foo://é.com/",
      "https://%C3%B1.test/", "http://ü＠b.de/", "file://BÜCHER.DE/share", "http://a\u200d.de/",
    ];
    for (const base of bases)
      for (const input of inputs) {
        const node = URL.canParse(input, base) ? new URL(input, base) : undefined;
        expect([input, base, canParse(input, base)]).toEqual([input, base, node !== undefined]);
        expect([input, base, parse(input, base, false)]).toEqual([input, base, node?.href]);
        if (node === undefined) continue;
        const [protocolEnd, , , , port, pathStart, searchStart, hashStart] = urlComponents;
        const end = [searchStart, hashStart].find((offset) => offset !== 0xffffffff);
        expect(node.href.slice(0, protocolEnd)).toBe(node.protocol);
        expect(node.href.slice(pathStart, end)).toBe(node.pathname);
        expect(port === 0xffffffff ? "" : String(port)).toBe(node.port);
      }
  });

  it("applies Ada's 16 KiB IDNA limit to decoded UTF-8 bytes", () => {
    const { domainToASCII, domainToUnicode } = binding("url");
    const atLimit = "é".repeat(8192);
    expect(domainToASCII(atLimit)).toBe(new URL(`http://${atLimit}/`).hostname);
    expect(domainToASCII(atLimit + "a")).toBe("");
    expect(domainToASCII("%78".repeat(16385))).toBe("");
    const plain = "a".repeat(16385);
    expect(domainToASCII(plain)).toBe(plain);
    expect(domainToUnicode("xn--a.xn--bcher-kva.de")).toBe("xn--a.bücher.de");
  });

  it("changes a part of a URL as Node 24's setters do", () => {
    const { update } = binding("url");
    // By the numbers of `updateActions` in Node's `internal/url`. The answers are Node 24.24's; other versions differ.
    const names = ["protocol", "host", "hostname", "port", "username", "password", "pathname", "search", "hash"];
    const cases = [
      ["http://u:p@h:443/a?q#f", "protocol", "https", "https://u:p@h/a?q#f"],
      ["http://h/", "protocol", "foo", "http://h/"],
      ["http://h:81/a", "host", "h2:99x", "http://h2:99/a"],
      ["http://h:81/a", "host", "h2/p", "http://h2:81/a"],
      ["http://h:81/a", "host", "", "http://h:81/a"],
      ["foo:/a", "host", "", "foo:///a"],
      ["file://h/x", "host", "localhost", "file:///x"],
      ["http://h:81/a", "hostname", "h2:99", "http://h:81/a"],
      ["http://h:81/a", "hostname", "españa.es", "http://xn--espaa-rta.es:81/a"],
      ["http://h:81/a", "host", "a\u200d.de:90", "http://h:81/a"],
      ["http://h:81/a", "port", "8a", "http://h:8/a"],
      ["http://h:81/a", "port", "x", "http://h:81/a"],
      ["http://h:81/a", "port", "70000", "http://h:81/a"],
      ["http://h/", "username", "a b:", "http://a%20b%3A@h/"],
      ["file:///x", "password", "p", "file:///x"],
      ["http://h/a?q", "pathname", "/x/../y?z#w", "http://h/y%3Fz%23w?q"],
      ["foo:/a", "pathname", "", "foo:/"],
      ["mailto:x", "pathname", "y", "mailto:x"],
      ["http://h/?q", "search", "", "http://h/"],
      ["mailto:x", "search", "?a b", "mailto:x?a%20b"],
      ["http://h/", "hash", "#a`", "http://h/#a%60"],
    ];
    for (const [href, name, value, expected] of cases)
      expect([href, name, value, update(href, names.indexOf(name!), value) || href]).toEqual([
        href,
        name,
        value,
        expected,
      ]);
  });

  it("leaves array indices out of own keys", () => {
    const { getOwnNonIndexProperties, constants } = binding("util");
    const list = Object.assign([1, 2], { x: 1, "01": 1, "4294967295": 1 });
    expect(getOwnNonIndexProperties(list, constants.ALL_PROPERTIES)).toEqual(["length", "x", "01", "4294967295"]);
    expect(getOwnNonIndexProperties(list, constants.ONLY_ENUMERABLE)).toEqual(["x", "01", "4294967295"]);
  });

  it("encodes, decodes and searches bytes as Buffer does", () => {
    const buffer = binding("buffer");
    const text = "aé€😀\ud800b";
    const written = new Uint8Array(20);
    expect(buffer.utf8WriteStatic(written, text, 0, 20)).toBe(Buffer.byteLength(text));
    expect([...written.subarray(0, Buffer.byteLength(text))]).toEqual([...Buffer.from(text)]);
    expect(buffer.byteLengthUtf8(text)).toBe(Buffer.byteLength(text));
    const invalid = Buffer.from([0x61, 0xc3, 0x28, 0xf0, 0x9f, 0x98, 0xe2, 0x82, 0xff]);
    expect(buffer.utf8Slice(new Uint8Array(invalid), 0, invalid.length)).toBe(invalid.toString("utf8"));
    const bytes = Buffer.from("abcabcab");
    const view = new Uint8Array(bytes);
    for (const forward of [true, false])
      for (const offset of [-9, -3, 0, 1, 4, 8, 99]) {
        const real = forward ? bytes.indexOf("cab", offset) : bytes.lastIndexOf("cab", offset);
        expect(buffer.indexOfString(view, "cab", offset, 1, forward, view.length)).toBe(real);
      }
  });

  it("decodes characters that a chunk cuts, in every encoding, as Node's string_decoder does", () => {
    const files = { a: `internalBinding('buffer'); module.exports = internalBinding('string_decoder');` };
    const { decode, flush, encodings, kSize, kEncodingField, kMissingBytes } = load(files, "a").require("a");
    const bytes = [0x61, 0x80, 0xc2, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80, 0xd8, 0x3d, 0xde, 0xff, 0x00];
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
    for (const encoding of ["utf8", "utf16le", "base64", "base64url", "hex", "latin1", "ascii"] as const)
      for (let round = 0; round < 200; round++) {
        const node = new StringDecoder(encoding);
        const state = Buffer.alloc(kSize);
        state[kEncodingField] = encodings.indexOf(encoding);
        for (let chunks = 1 + random(5); chunks > 0; chunks--) {
          const chunk = Buffer.from(Array.from({ length: random(7) }, () => bytes[random(bytes.length)]!));
          expect(decode(state, chunk)).toBe(node.write(chunk));
          expect(state[kMissingBytes]).toBe((node as unknown as { lastNeed: number }).lastNeed);
        }
        expect(flush(state)).toBe(node.end());
      }
  });
});

describe("#8802 a CommonJS program as one script", () => {
  /** Runs `main.js` of `files`, whose specifiers name `targets`; what the program puts on `out` is the answer. */
  function run(files: Record<string, string>, targets: Record<string, Record<string, RequireTarget | undefined>>) {
    const root = directory(files);
    const graph = new Map(
      Object.keys(files).map((name) => [
        join(root, name),
        new Map(
          Object.entries(targets[name] ?? {}).map(([specifier, target]) => [
            specifier,
            target && "file" in target ? { file: join(root, target.file) } : target!,
          ]),
        ),
      ]),
    );
    const lib = library({
      greet: "module.exports = (x) => process.cwd() + x; module.exports.bad = () => process.cpuUsage();",
    });
    const lines: string[] = [];
    const context = vm.createContext({
      out: [] as unknown[],
      console: { log: (line: string) => lines.push(line) },
      __js2wasm_run_jobs: () => {},
    });
    const program = commonJsProgram(lib, graph, join(root, "main.js"), "/w/");
    vm.runInContext(program, context);
    const [ending] = lines.flatMap((line) =>
      line.startsWith(END) ? [JSON.parse(line.slice(END.length)) as unknown] : [],
    );
    return { out: context.out as unknown[], ending, root };
  }

  it("gives a file what Node gives it", () => {
    const { out, ending, root } = run(
      {
        "main.js": `#!/usr/bin/env node
const dep = require('./dep'); undeclared = 1;
out.push(this === module.exports, require.main === module, module.id, __filename, __dirname);
out.push(dep.main, require('./dep') === dep, require('./d.json').a, require('node:greet')('x'));`,
        "dep.js": "exports.main = require.main.exports === require('./main');",
        "d.json": '{ "a": [1] }',
      },
      {
        "main.js": { "./dep": { file: "dep.js" }, "./d.json": { file: "d.json" }, "node:greet": { builtin: "greet" } },
        "dep.js": { "./main": { file: "main.js" } },
      },
    );
    expect(ending).toBeNull();
    expect(JSON.stringify(out)).toBe(
      JSON.stringify([true, true, ".", join(root, "main.js"), root, true, true, [1], "/w/x"]),
    );
  });

  it("runs a file again that threw while it loaded", () => {
    const { out } = run(
      {
        "main.js": "for (const _ of [1, 2]) try { require('./bad') } catch (e) { out.push(e) }",
        "bad.js": "out.push(0); throw 1;",
      },
      { "main.js": { "./bad": { file: "bad.js" } } },
    );
    expect([...out]).toEqual([0, 1, 0, 1]);
  });

  it("ends with an error where the program asked for more than there is, also where it caught that", () => {
    const { out, ending } = run(
      { "main.js": "try { require('greet').bad() } catch {}\ntry { require('fs') } catch {}\nout.push('end');" },
      { "main.js": { greet: { builtin: "greet" } } },
    );
    expect([...out]).toEqual(["end"]);
    expect(ending).toBe("not provided: process.cpuUsage, the module 'fs'");
  });
});

describe("#8802 census", () => {
  it("cuts a file into its top-level code and one statement's functions at a time, line by line", () => {
    const text = "const a = 1;\nfunction f() {\n  return a;\n}\nclass C {\n  x = 1;\n}\nconst g = () => a;\n";
    const variants = variantsOf(text);
    expect(variants.map(({ unit }) => unit)).toEqual([WHOLE, TOP_LEVEL, "function f", "class C", "line 8"]);
    expect(variants[1]!.text).toBe("const a = 1;\nfunction f() {\n\n}\nclass C {\n\n}\nconst g = () => (0);\n");
    expect(variants[2]!.text).toContain("return a;");
    for (const variant of variants) expect(variant.text.split("\n")).toHaveLength(9);
  });

  it("counts one refusal under one name", () => {
    expect(gapKind('ir/from-ast: identifier "a" is not in scope in <module-init>__closure_1')).toBe(
      gapKind('ir/from-ast: identifier "b" is not in scope in <module-init>__closure_2__closure_3'),
    );
    expect(gapKind('ir/from-ast: unknown class "A" in f')).not.toBe(gapKind("array literal with a spread"));
  });
});
