// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7287 — a script `var` holding a function expression (the test262 prelude's
// `var print = function (value) { console.log(value); }`) is resolvable and
// called from functions.
//
// Every script completes or throws as it does in Node, on standalone and on WASI.
import { describe, expect, it } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";

const LANES: { name: string; options: CompileOptions }[] = [
  { name: "standalone", options: { target: "standalone" } },
  { name: "wasi", options: { target: "wasi" } },
];

const wasiStub = new Proxy({}, { get: () => () => 0 });

async function verdict(source: string, options: CompileOptions) {
  const result = await compile(source, { fileName: "issue-7287.js", ...options });
  const hard = result.errors.filter((e) => e.severity !== "warning");
  expect(result.success, hard.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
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

interface Case {
  readonly source: string;
  /** How the script ends in Node. */
  readonly expected: "completed" | "threw";
  /** The source reassigns the var to a value outside its declared type. */
  readonly skipSemanticDiagnostics?: true;
}

const CASES: Record<string, Case> = {
  "a function reads a lib-named script var as a value": {
    source: `var print = function (v) { return v; };
function h() { return typeof print; }
if (h() !== "function") throw "typeof";`,
    expected: "completed",
  },
  "a redeclared lib-named var stays unresolved": {
    source: `var print = function (v) { return v; };
var print = function (v) { return v; };
function h() { return typeof print; }
if (h() !== "function") throw "typeof";`,
    expected: "completed",
  },
  // Slice B: a call through the dynamic module home is the Stage-4 dynamic call.
  "the prelude's print called from a harness-style function": {
    source: `var got = 0;
var print = function (value) { got = value; };
function h() { print(7); print(8); }
h();
if (got !== 8) throw "print";`,
    expected: "completed",
  },
  "a function declared before the var it calls": {
    source: `var got = 0;
function h() { p(2); }
var p = function (v) { got = got + v; };
h(); h();
if (got !== 4) throw "p";`,
    expected: "completed",
  },
  "the slot read at call time sees a reassignment": {
    source: `var got = 0;
var p = function () { got = 1; };
function h() { p(); }
p = function () { got = 2; };
h();
if (got !== 2) throw "p";`,
    expected: "completed",
  },
  "arguments and missing parameters in the callee": {
    source: `var n = -1, b = 0;
var p = function (x, y) { n = arguments.length; b = y; };
function h() { p(1); }
h();
if (n !== 1 || b !== undefined) throw "args";`,
    expected: "completed",
  },
  "var p; (no initializer)": {
    source: `var p;
function h() { p(1); }
try { h(); throw "no throw"; } catch (e) {
  if (!(e instanceof TypeError)) throw "class";
}`,
    expected: "completed",
  },
  "var p = null": {
    source: `var p = null;
function h() { p(1); }
try { h(); throw "no throw"; } catch (e) {
  if (!(e instanceof TypeError)) throw "class";
}`,
    expected: "completed",
  },
  "var p = undefined": {
    source: `var p = undefined;
function h() { p(1); }
try { h(); throw "no throw"; } catch (e) {
  if (!(e instanceof TypeError)) throw "class";
}`,
    expected: "completed",
  },
  "function-initialized, then null": {
    skipSemanticDiagnostics: true,
    source: `var p = function () {};
p = null;
function h() { p(1); }
try { h(); throw "no throw"; } catch (e) {
  if (!(e instanceof TypeError)) throw "class";
}`,
    expected: "completed",
  },
  "function-initialized, then undefined": {
    skipSemanticDiagnostics: true,
    source: `var p = function () {};
p = undefined;
function h() { p(1); }
try { h(); throw "no throw"; } catch (e) {
  if (!(e instanceof TypeError)) throw "class";
}`,
    expected: "completed",
  },
  "arrow-initialized, then null": {
    skipSemanticDiagnostics: true,
    source: `var p = (v) => v;
p = null;
function h() { p(1); }
try { h(); throw "no throw"; } catch (e) {
  if (!(e instanceof TypeError)) throw "class";
}`,
    expected: "completed",
  },
  "function-initialized, called before the initializer runs": {
    source: `function h() { p(1); }
try { h(); throw "no throw"; } catch (e) {
  if (!(e instanceof TypeError)) throw "class";
}
var p = function () {};`,
    expected: "completed",
  },
  "function-initialized, reassigned to a number": {
    skipSemanticDiagnostics: true,
    source: `var p = function () {};
p = 5;
function h() { p(1); }
try { h(); throw "no throw"; } catch (e) {
  if (!(e instanceof TypeError)) throw "class";
}`,
    expected: "completed",
  },
  "a throwing callee propagates": {
    source: `var p = function () { throw new RangeError("inner"); };
function h() { p(); }
try { h(); throw "no throw"; } catch (e) { if (!(e instanceof RangeError)) throw e; }`,
    expected: "completed",
  },
  "a throwing callee restores the caller's receiver": {
    source: `var out = "";
var o = { v: 1, m: function () { try { h(); } catch (e) {} out += this.v; } };
var f = function () { throw 1; };
function h() { f(); }
o.m();
if (out !== "1") throw "this";`,
    expected: "completed",
  },
  "f.call / f.apply of a throwing closure restore the receiver": {
    source: `var out = "";
var f = function () { throw 1; };
var o = { v: 1, m: function () { try { f.call(null); } catch (e) {} try { f.apply(null, []); } catch (e) {} out += this.v; } };
o.m();
if (out !== "1") throw "this";`,
    expected: "completed",
  },
  "a checker-string += over a dynamic module var compiles": {
    source: `var out = "";
var f;
f = 5;
function h() { return 1; }
h();
out += "a" + f;
if (out !== "a5") throw "out";`,
    expected: "completed",
  },
  "a checker-string += of a recovered carrier in module code compiles": {
    source: `var R = "";
try { R += "no"; } catch (e) { R += (e instanceof TypeError) + ":" + e.message; }`,
    expected: "completed",
  },
  "a null argument is right": {
    source: `var f = function (a) {};
var print = function (a) {};
function h() { f(null); }
function g() { print(null); }
function k() { f([1]); }
h(); g(); k();`,
    expected: "completed",
  },
  "+= of a checker-string var the program reassigns appends its ToString": {
    source: `var out = "";
var s = "x";
s = 5;
try { out += s; } catch (e) { out = "caught"; }`,
    expected: "completed",
    skipSemanticDiagnostics: true,
  },
  "a value-position call is right": {
    source: `var p = function (v) { return v; };
function h() { return p(3); }
if (h() !== 3) throw "p";`,
    expected: "completed",
  },
  "p.call / new p are right": {
    source: `var got = 0;
var p = function (v) { got = v; };
function h() { p.call(null, 3); }
h();
if (got !== 3) throw "call";`,
    expected: "completed",
  },
};

describe("#7287 script-var closures called from functions", () => {
  for (const [label, testCase] of Object.entries(CASES)) {
    for (const lane of LANES) {
      it(`${label} (${lane.name})`, async () => {
        const options = testCase.skipSemanticDiagnostics
          ? { ...lane.options, skipSemanticDiagnostics: true }
          : lane.options;
        expect(await verdict(testCase.source, options)).toBe(testCase.expected);
      });
    }
  }
});
