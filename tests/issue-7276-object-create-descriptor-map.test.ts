// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7276 — `Object.create({}, { <key>: { <data descriptor> } })`, also where the
// program has an `Object` of its own. Every script ends (completes or throws) as
// it does in Node, on standalone and on WASI.
import { describe, expect, it } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";

const LANES: { name: string; options: CompileOptions }[] = [
  { name: "standalone", options: { target: "standalone" } },
  { name: "wasi", options: { target: "wasi" } },
];

const wasiStub = new Proxy({}, { get: () => () => 0 });

async function compileAndRun(source: string, options: CompileOptions) {
  const result = await compile(source, { fileName: "issue-7276.js", ...options });
  const hard = result.errors.filter((e) => e.severity !== "warning");
  expect(result.success, hard.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
  // A script's body runs at instantiation (the start function); its verdict is what it throws.
  try {
    const imports = options.target === "wasi" ? { wasi_snapshot_preview1: wasiStub } : result.importObject;
    const { instance } = await WebAssembly.instantiate(result.binary, imports);
    const exports = instance.exports as Record<string, () => unknown>;
    (exports.__module_init ?? exports._start)?.();
    return "completed";
  } catch {
    return "threw";
  }
}

function scriptVerdict(source: string): string {
  try {
    new Function(source)();
    return "completed";
  } catch {
    return "threw";
  }
}

interface Case {
  readonly source: string;
  /** The flag types are deliberately outside the lib's `PropertyDescriptor`. */
  readonly skipSemanticDiagnostics?: boolean;
  /** What the IR path cannot do yet. */
  readonly gap?: true;
}

// A string throw keeps the checks themselves.
const CASES: Record<string, Case> = {
  "a value descriptor reads back, and an absent key is undefined": {
    source: `var o = Object.create({}, { prop: { value: 100 } });
if (o.prop !== 100) throw "value";
if (typeof o.missing !== "undefined") throw "missing";`,
  },
  "an empty descriptor defines an undefined own key": {
    source: `var o = Object.create({}, { prop: {} });
if (typeof o.prop !== "undefined") throw "empty";`,
  },
  "several keys with string-literal names and every flag": {
    source: `var o = Object.create({}, {
  a: { value: "s", writable: true, enumerable: true, configurable: true },
  "b c": { value: 2, writable: false, enumerable: false, configurable: false },
  toString: { value: 7 }
});
if (o.a !== "s") throw "a";
if (o["b c"] !== 2) throw "b c";
if (o.toString !== 7) throw "toString";`,
  },
  // A statement-position member call enters from-ast through the method-call path, not `lowerCall`.
  "a statement-position call": {
    source: `Object.create({}, { p: { value: 1 } });`,
  },
  // Deletes and for-in on the result are their own arms: whatever route they take, the verdict holds.
  // A write follows PutValue's rule for the script's own strictness: sloppy ignores a failed
  // [[Set]], strict throws. `<module-init>` is told that strictness, as a function is (#7260).
  "non-writable in sloppy mode": {
    source: `var o = Object.create({}, { p: { value: 1 } });
o.p = 2;
var r = (o.q = 3);
if (o.p !== 1 || o.q !== 3 || r !== 3) throw "write";`,
  },
  "non-writable element write in sloppy mode": {
    source: `var o = Object.create({}, { p: { value: 1 } });
o["p"] = 2;
if (o.p !== 1) throw "write";`,
  },
  "non-writable in strict mode": {
    source: `"use strict";
var o = Object.create({}, { p: { value: 1 } });
var threw = false;
try { o.p = 2; } catch (e) { threw = true; }
if (!threw) throw "strict";`,
  },
  "non-writable element write in strict mode": {
    source: `"use strict";
var o = Object.create({}, { p: { value: 1 } });
o["p"] = 2;`,
  },
  "writable, ToBoolean of literal flags": {
    skipSemanticDiagnostics: true,
    source: `var o = Object.create({}, { p: { value: 1, writable: "false", enumerable: 0, configurable: "" } });
o.p = 9;
if (o.p !== 9) throw "writable";`,
  },
  "enumerable false hides the key from for-in": {
    source: `var o = Object.create({}, { a: { value: 1, enumerable: true }, b: { value: 2 }, c: { value: 3, enumerable: true } });
var keys = "";
for (var k in o) keys += k;
if (keys !== "ac") throw keys;`,
  },
  "configurable false survives delete": {
    source: `var o = Object.create({}, { p: { value: 1 } });
delete o.p;
if (o.p !== 1) throw "kept";
var q = Object.create({}, { p: { value: 1, configurable: true } });
delete q.p;
if (q.p !== undefined) throw "deleted";`,
  },
  "an inherited method read through the carrier": {
    source: `var o = Object.create({}, { p: { value: 1 } });
if (typeof o.hasOwnProperty !== "function") throw "inherited";
if (!o.hasOwnProperty("p")) throw "own";`,
  },
  "in: own and absent keys": {
    source: `var o = Object.create({}, { p: { value: 1 } });
if (!("p" in o)) throw "own";
if ("q" in o) throw "absent";`,
  },
  "in: the names of Object.prototype": {
    source: `var o = Object.create({}, { p: { value: 1 } });
if (!("toString" in o) || !("valueOf" in o) || !("hasOwnProperty" in o)) throw "inherited";`,
  },
  // #8896 gap: `in` with a key in a script's variable stops the program when the name is one of Object.prototype.
  "in: a key in a variable": {
    gap: true,
    source: `var o = Object.create({}, { p: { value: 1 } });
var k = "toString";
if (!(k in o)) throw "computed";`,
  },
  "an accessor descriptor": {
    source: `var o = Object.create({}, { p: { get: function () { return 2; } } });
if (o.p !== 2) throw "get";`,
  },
  "value and get together throw a TypeError": {
    source: `var threw = false;
try { Object.create({}, { p: { value: 1, get: function () { return 2; } } }); } catch (e) { threw = e instanceof TypeError; }
if (!threw) throw "TypeError";`,
  },
  "a null proto": {
    source: `var o = Object.create(null, { p: { value: 1 } });
if (o.p !== 1) throw "null";`,
  },
  "a non-empty proto": {
    source: `var o = Object.create({ q: 2 }, { p: { value: 1 } });
if (o.q !== 2) throw "proto";`,
  },
  "a duplicate key": {
    source: `var o = Object.create({}, { p: { value: 1 }, p: { value: 2 } });
if (o.p !== 2) throw "last wins";`,
  },
  "an index key": {
    source: `var o = Object.create({}, { b: { value: 1, enumerable: true }, 1: { value: 2, enumerable: true } });
var keys = "";
for (var k in o) keys += k;
if (keys !== "1b") throw keys;`,
  },
  "a __proto__ key": {
    source: `var o = Object.create({}, { __proto__: { p: { value: 1 } } });
if (o.p !== 1) throw "inherited map";`,
  },
  "a non-literal flag": {
    source: `var flag = true;
var o = Object.create({}, { p: { value: 1, enumerable: flag } });
if (o.p !== 1) throw "flag";`,
  },
  // Every source binding of the name keeps its own call.
  // #8896 gap: a script's function with the name of a built-in is "not in scope".
  "a script function Object": {
    gap: true,
    source: `function Object() {}
Object.create = function () { return 7; };
if (Object.create({}, { p: { value: 1 } }) !== 7) throw 0;`,
  },
  "a script var Object": {
    source: `var Object = { create: function () { return 7; } };
if (Object.create({}, { p: { value: 1 } }) !== 7) throw 0;`,
  },
  "an inner-scope Object": {
    source: `function f() { var Object = { create: function () { return 7; } }; return Object.create({}, { p: { value: 1 } }); }
if (f() !== 7) throw 0;`,
  },
};

// `in` for an object without a prototype.
const REVIEW_SOURCE = `function h(p) { return "toString" in p; }
function G() { this.x = 1; }
G.prototype = Object.create(null);
export function a() { var q = (function () { var q = { x: 1 }; Object.setPrototypeOf(q, null); return q; })(); return h(q) ? 1 : 0; }
export function b() { return h(new G()) ? 1 : 0; }
export function d() { return h(Object.create(null)) ? 1 : 0; }`;

describe("#7276 `in` over objects without a prototype", () => {
  for (const lane of LANES) {
    it(lane.name, async () => {
      const result = await compile(REVIEW_SOURCE, { fileName: "issue-7276-review.js", ...lane.options });
      expect(result.success).toBe(true);
      const imports = lane.options.target === "wasi" ? { wasi_snapshot_preview1: wasiStub } : result.importObject;
      const { exports } = (await WebAssembly.instantiate(result.binary, imports)).instance as unknown as {
        exports: Record<string, () => number>;
      };
      expect([exports.a!(), exports.b!(), exports.d!()]).toEqual([0, 0, 0]);
    });
  }
});

describe("#7276 Object.create with a literal descriptor map", () => {
  for (const [label, testCase] of Object.entries(CASES)) {
    for (const lane of LANES) {
      const test = testCase.gap ? it.fails : it;
      test(`${label} (${lane.name})`, async () => {
        const options = testCase.skipSemanticDiagnostics
          ? { ...lane.options, skipSemanticDiagnostics: true }
          : lane.options;
        expect(await compileAndRun(testCase.source, options)).toBe(scriptVerdict(testCase.source));
      });
    }
  }
});
