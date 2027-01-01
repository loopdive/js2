// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import { SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const source = [
  "var calls = 0;",
  "function compare(a: any, b: any): number {",
  "  calls++; return +(a === b) * 2 + +Object.is(a, b);",
  "}",
  "function concat(a: string, b: string): string { return a + b; }",
  "export function run(which: number): number {",
  '  var left = concat("x", "😀");',
  '  if (which === 0) return compare(left, concat("x", "😀"));',
  '  if (which === 1) return compare(left, concat("y", "😀"));',
  '  if (which === 2) return compare(left, "x😀");',
  '  return compare(left, "x");',
  "}",
  "export function runNumbers(a: number, b: number): number { return compare(a, b); }",
].join("\n");

it("uses the Prepared equality helpers for composed strings and native i31 numbers", async () => {
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileMulti({ "driver.ts": source }, "driver.ts", {
      backend: "wasmgc",
      target: "standalone",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      optimize: false,
      sourceMap: false,
      skipSemanticDiagnostics: true,
      deferTopLevelInit: true,
    });
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = lastEmitted(spy);
    if (!mod) throw new Error("Missing Wasm emission");

    for (const [name, expectedFlatten] of [
      ["__js_strict_eq", 0],
      ["__object_is", 0],
      ["__str_equals", 0],
      ["__str_equals_rest", 2],
    ] as const) {
      const fn = mod.functions.find((candidate) => candidate.name === name);
      if (!fn) throw new Error("Missing " + name);
      const calls: string[] = [];
      walkInstructionDag(fn.body, (op) => {
        if (op.op === "call") calls.push(mod.functions[absoluteFuncIndex(mod, op.funcIdx)]!.name);
      });
      expect(calls.filter((target) => target === "__str_flatten")).toHaveLength(expectedFlatten);
      if (name === "__str_equals") expect(calls).toEqual(["__str_equals_rest"]);
      else if (name !== "__str_equals_rest") expect(calls).toContain("__str_equals");
      if (name === "__js_strict_eq") {
        const i31Test = fn.body.findIndex((op) => op.op === "ref.test" && op.typeIdx === SMALL_INTEGER);
        expect(i31Test).toBeGreaterThan(0);
        expect(fn.body.slice(i31Test - 1, i31Test + 4)).toEqual([
          { op: "local.get", index: 2 },
          { op: "ref.test", typeIdx: SMALL_INTEGER },
          { op: "local.get", index: 3 },
          { op: "ref.test", typeIdx: SMALL_INTEGER },
          { op: "i32.and" },
        ]);
        const direct = fn.body[i31Test + 4];
        if (direct?.op !== "if") throw new Error("Missing guarded i31 comparison");
        // One reference was equal before.
        expect(direct.then).toEqual([{ op: "i32.const", value: 0 }, { op: "return" }]);
        let projectedComparisons = 0;
        walkInstructionDag(fn.body.slice(i31Test + 5), (op) => {
          if (op.op === "f64.eq") projectedComparisons++;
        });
        expect(projectedComparisons).toBe(1);
      }
    }

    const wasm = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.imports(wasm)).toEqual([]);
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    const run = exports.run as (which: number) => number;
    expect([0, 1, 2, 3].map(run)).toEqual([3, 0, 3, 0]);
    const runNumbers = exports.runNumbers as (a: number, b: number) => number;
    for (const [left, right] of [
      [0, -0],
      [-0, 0],
      [-0, -0],
      [1073741823, 1073741823],
      [-1073741824, -1073741824],
      [1073741823, 1073741822],
      [1073741823, 1073741824],
      [-1073741824, -1073741825],
      [1073741824, 1073741824],
      [12, 12.5],
      [12.5, 12],
      [NaN, NaN],
      [Infinity, Infinity],
    ] as const) {
      expect(runNumbers(left, right)).toBe(Number(left === right) * 2 + Number(Object.is(left, right)));
    }
  } finally {
    spy.mockRestore();
  }
}, 90_000);
