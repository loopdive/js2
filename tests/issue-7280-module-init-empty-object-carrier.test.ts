// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7280 — a script's top-level `var obj = {}` and what the script then does with it. Every script ends in js2 as in Node.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const TARGETS = ["standalone", "wasi"] as const;

/** What becomes of the script: its code runs when the module starts. */
async function verdict(source: string, target: (typeof TARGETS)[number]): Promise<string> {
  const result = await compile(source, { fileName: "issue-7280.js", target });
  expect(result.success, result.errors.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
  // A command ends with a status other than 0 after an uncaught error.
  if (target === "wasi") return (await runWasiModule(result.binary)).status ? "threw" : "completed";
  try {
    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    (instance.exports as Record<string, () => unknown>).__module_init?.();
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

const CASES: Record<string, string> = {
  "an escaped-name write, then an element read": `var obj = {};
obj.def\\u0061ult = 42;
if (obj["default"] !== 42) throw "x";`,
  "element writes, named reads and an absent key": `var obj = {};
obj["a"] = 1;
obj["b"] = "s";
if (obj.a !== 1 || obj.b !== "s") throw "x";
if (typeof obj.c !== "undefined") throw "c";`,
  "typeof the object": `var obj = {};
if (typeof obj !== "object") throw "typeof";`,
  "an inherited method read through the object": `var obj = {};
if (obj.toString === undefined) throw "proto";`,
  "two literals are two objects": `var a = {}, b = {};
if (a === b) throw "id";
a["p"] = 1;
if (b.p !== undefined) throw "shared";`,
  "strict script code": `"use strict";
var obj = {};
obj["x"] = 1;
if (obj.x !== 1) throw "x";`,
  "passed to a function that reads it": `var obj = {};
function f(o) { return o.k; }
obj["k"] = 3;
if (f(obj) !== 3) throw "f";`,
  "an `in` with an Object.prototype key": `var obj = {};
if (!("toString" in obj)) throw "in";`,
  "a for-in over the object": `var obj = {};
obj["a"] = 1;
var keys = "";
for (var k in obj) keys += k;
if (keys !== "a") throw keys;`,
  "a delete": `var obj = {};
obj["a"] = 2;
if (delete obj["a"] !== true) throw "del";
if (obj.a !== undefined) throw "gone";`,
  "Object.defineProperty": `var obj = {};
Object.defineProperty(obj, "length", { value: 3 });
if (obj.length !== 3) throw "len";`,
};

describe.each(TARGETS)("#7280 a top-level `var obj = {}`, target %s", (target) => {
  it.each(Object.entries(CASES))("%s", async (_, source) => {
    expect(await verdict(source, target)).toBe(scriptVerdict(source));
  });
});
