// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7288 — a script's top-level `for (var i = …; …; …)` head declares a variable of the script. Every script ends in js2 as in Node.
import { describe, expect, it } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";
import { instantiateWithRuntime } from "./equivalence/helpers.js";

const LANES: { name: string; options: CompileOptions }[] = [
  { name: "standalone", options: { target: "standalone" } },
  { name: "wasi", options: { target: "wasi" } },
];

const wasiStub = new Proxy({}, { get: () => () => 0 });

async function compileAndRun(source: string, options: CompileOptions, fileName: string) {
  const result = await compile(source, { fileName, ...options });
  const hard = result.errors.filter((e) => e.severity !== "warning");
  expect(result.success, hard.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
  // A script's body runs at instantiation (the start function); its verdict is what it throws.
  try {
    const instance =
      options.target === "standalone"
        ? (await WebAssembly.instantiate(result.binary, {})).instance
        : options.target === "wasi"
          ? (await WebAssembly.instantiate(result.binary, { wasi_snapshot_preview1: wasiStub })).instance
          : await instantiateWithRuntime(result);
    const exports = instance.exports as Record<string, () => unknown>;
    (exports.__module_init ?? exports._start)?.();
    return { result, value: "completed" };
  } catch {
    return { result, value: "threw" };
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
  /** Default `issue-7288.js` (a script); a `.ts` name types an `any` receiver. */
  readonly fileName?: string;
}

const CASES: Record<string, Case> = {
  "a head named like an Object.prototype method": {
    source: `for (var toString = 0; toString < 2; toString++) {}
if (toString !== 2) throw "toString";`,
  },
  "the counter survives the loop": {
    source: `var n = 0;
for (var i = 0; i < 3; i++) { n = n + i; }
if (n !== 3 || i !== 3) throw "for";`,
  },
  "read before the loop is undefined (hoisted)": {
    source: `if (typeof i !== "undefined") throw "pre";
for (var i = 0; i < 3; i++) {}
if (i !== 3) throw "post";`,
  },
  "a redeclared head shares one slot": {
    source: `var n = 0;
for (var i = 0; i < 2; i++) { n++; }
for (var i = 5; i < 7; i++) { n++; }
if (n !== 4 || i !== 7) throw "redecl";`,
  },
  "a labelled loop with continue": {
    source: `var n = 0;
outer: for (var i = 0; i < 3; i++) { if (i === 1) continue outer; n++; }
if (n !== 2 || i !== 3) throw "label";`,
  },
  "several declarators": {
    source: `for (var i = 0, j = 10; i < 3; i++, j--) {}
if (i !== 3 || j !== 7) throw "multi";`,
  },
  "break leaves the counter": {
    source: `for (var i = 0; i < 3; i++) { if (i === 1) break; }
if (i !== 1) throw "break";`,
  },
  "a pattern statement next to a head": {
    source: `var [a, b] = [1, 2];
for (var i = 0; i < 3; i++) {}
if (a !== 1 || b !== 2 || i !== 3) throw "pattern";`,
  },
  "typeof after the loop": {
    source: `for (var x = 0.5; x < 2; x = x * 2) {}
if (typeof x !== "number" || x !== 2) throw "typeof";`,
  },
  "a for-in head": {
    fileName: "issue-7288.ts",
    source: `var o: any = { a: 1 };
var seen = false;
for (var k in o) { seen = true; }
if (!seen) throw "forin";`,
  },
  "a head initialised from a carrier leaf": {
    source: `var [a] = [1];
for (var i = a; i < 3; i++) {}
if (i !== 3) throw "carrier";`,
  },
  "a null head": {
    source: `for (var u = null; false; ) {}
if (u !== null) throw "null";`,
  },
  "a read of the head before its declaration": {
    source: `var pre = i;
for (var i = 0; i < 2; i++) {}
if (i !== 2) throw "pre";`,
  },
  "an ES module head": {
    fileName: "issue-7288.ts",
    source: `let x: any = 0;
x++;
for (var i = 0; i < 2; i++) {}
if (i !== 2) throw "module";
export {};`,
  },
  "a head without an initializer": {
    source: `var n = 0;
for (var i; n < 2; n++) {}
if (i !== undefined) throw "noinit";`,
  },
  "a head that redeclares a top-level var statement": {
    source: `var i = 10;
for (var i = 0; i < 2; i++) {}
if (i !== 2) throw "stmt+head";`,
  },
  "a function reads the counter after the loop": {
    source: `function f() { return i; }
for (var i = 0; i < 3; i++) {}
if (f() !== 3) throw "fn";`,
  },
};

describe("#7288 top-level for-head var in module-init", () => {
  for (const [label, testCase] of Object.entries(CASES)) {
    for (const lane of LANES) {
      it(`${label} (${lane.name})`, async () => {
        const fileName = testCase.fileName ?? "issue-7288.js";
        const { value } = await compileAndRun(testCase.source, lane.options, fileName);
        if (fileName.endsWith(".js")) expect(value).toBe(scriptVerdict(testCase.source));
        else expect(value).toBe("completed");
      });
    }
  }
});

// #8896 gap: refused, "script var i shares its binding with a function declaration"
it.fails("#7288 a head named like a top-level function", async () => {
  await compileAndRun(`function i() {}\nfor (var i = 0; i < 2; i++) {}\nif (i !== 2) throw "fn";`, {}, "issue-7288.js");
});
