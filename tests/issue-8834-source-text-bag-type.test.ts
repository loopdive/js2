// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8834 — a closed Prepared program keeps its values on the GC heap (#7769) also where its realm holds both a function's
// source text and the primitive wrappers. The bag of the source text and the BigInt object had one type after the
// projection, so the projection, and every read and call specialization behind it, gave up on the whole program.
import { expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const CONVERSION = /(?:extern\.convert_any|any\.convert_extern)/;

it.each([
  [
    "a function's text beside a Number object",
    ["$SourceFunctionBag", "$BigIntObject"],
    `var n = new Number(3);
var f = function () { return 1; };
if (n + f() !== 4 || String(f) !== "function () { return 1; }") throw 99;`,
  ],
  [
    "and a derived class, whose bag links its parent",
    ["$SourceFunctionBag", "$BigIntObject", "$DerivedConstructorBag"],
    `class A { constructor() { this.a = 1; } }
class B extends A { constructor() { super(); this.b = new Number(2); } }
var f = function () { return 1; };
var b = new B();
if (b.a + b.b !== 3 || String(f) !== "function () { return 1; }" || Object.getPrototypeOf(B) !== A) throw 99;`,
  ],
])("%s", async (_, types, source) => {
  await yieldToRpc();
  const result = await compile(source, { ...runnerOptions(), emitWat: true }, undefined, "refuse");
  expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
  for (const type of types) expect(result.wat).toContain(type);
  expect(result.wat).not.toMatch(CONVERSION);
  const { __module_init } = new WebAssembly.Instance(new WebAssembly.Module(result.binary)).exports;
  expect(__module_init as () => void).not.toThrow();
});
