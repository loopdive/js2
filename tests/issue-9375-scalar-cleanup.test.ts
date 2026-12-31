// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it } from "vitest";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import { irModuleGlobalRef, irModuleTdzGlobalBindingId, irSourceGlobalRef } from "../src/ir/abi-bindings.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import type { IrFunction } from "../src/ir/core/nodes.js";
import { irVal } from "../src/ir/core/types.js";
import { useFunctionStore } from "../src/ir/function-objects/function-stage.js";
import { createGvnCounters, type IrGvnMode } from "../src/ir/passes/gvn-core.js";
import { functionPasses } from "../src/ir/prepared-program/function-passes.js";
import { cleanScalarBody } from "../src/ir/prepared-program/scalar-cleanup.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

afterEach(() => useFunctionStore(undefined));
const f64 = irVal({ kind: "f64" });
const ids = createTestIrFunctionIdentityFactory("scalar-cleanup");
const ref = irModuleGlobalRef(ids.sourceId, 0, "number");

function run(fn: IrFunction, validatesSteps: boolean, gvnMode: IrGvnMode, value?: number) {
  const counters = createGvnCounters();
  const finished = new WeakSet<IrFunction>();
  const passes = functionPasses(
    {
      standalone: true,
      nativeNumbers: true,
      nativeBoolean: true,
      gvnMode,
      groupsIterations: true,
      widensLoops: true,
      searchesInRuns: true,
      bulkElements: undefined,
      batch: "native",
      verifyDominanceNaive: false,
      verifyIntermediateAllocations: false,
      validatesSteps,
    },
    { allocations: new AllocSiteRegistry(), counters, finished },
  );
  if (fn.blocks[0]!.terminator.kind === "unreachable") {
    const before = passes.hygiene(fn);
    const after = passes.hygiene(before);
    expect(finished.has(after)).toBe(true);
    return { before, after, counters };
  }
  const before = passes.beforeInlining(fn);
  const after = passes.foldAnswers(before, (instr) =>
    instr.kind === "global.get" && value !== undefined ? { kind: "f64", value } : undefined,
  );
  expect(finished.has(before) && finished.has(after)).toBe(true);
  return { before, after, counters };
}

function expression() {
  const id = new IrFunctionBuilder(ids.next("id"), [f64]);
  const input = id.addParam("input", f64);
  id.openBlock();
  id.terminate({ kind: "return", values: [input] });
  const b = new IrFunctionBuilder(ids.next("calc"), [f64]);
  const arg = b.addParam("x", f64);
  b.openBlock();
  const called = b.emitCall(irUnitFuncRef(id.finish()), [arg], f64);
  const read = b.emitGlobalGet(ref, f64);
  b.terminate({ kind: "return", values: [b.emitBinary("f64.add", called, read, f64)] });
  return b.finish();
}

it.each(["on", "off", "poison"] as const)("matches the full passes including GVN counters (%s)", (mode) => {
  const fn = expression();
  const init = new IrFunctionBuilder(ids.next("init"), []);
  init.openBlock();
  init.emitGlobalSet(ref, init.emitConst({ kind: "f64", value: 7 }, f64));
  const ready = irSourceGlobalRef(irModuleTdzGlobalBindingId(ids.sourceId, 0), "ready");
  init.emitGlobalSet(ready, init.emitConst({ kind: "i32", value: 1 }, irVal({ kind: "i32" })));
  init.terminate({ kind: "return", values: [] });
  const initializer = init.finish();
  const expected = run(initializer, true, mode);
  expect(run(initializer, false, mode)).toStrictEqual(expected);
  for (const value of [undefined, 0, -0, 7, Infinity, NaN]) {
    const result = run(fn, false, mode, value);
    expect(result).toStrictEqual(run(fn, true, mode, value));
    expect(result.before).toBe(fn);
    expect(result.after === fn).toBe(value === undefined);
  }
  useFunctionStore({
    read() {
      throw Error("unexpected lookup");
    },
    write() {
      throw Error("unexpected write");
    },
  });
  run(initializer, false, mode);
  run(fn, false, mode, 12);
});

it("leaves dead operands, repeated reads, writes and calls with constant arguments to the full passes", () => {
  const id = new IrFunctionBuilder(ids.next("id"), [f64]);
  const input = id.addParam("input", f64);
  id.openBlock();
  id.terminate({ kind: "return", values: [input] });
  const target = irUnitFuncRef(id.finish());
  for (const kind of ["dead", "repeated", "write", "call", "duplicate"]) {
    const b = new IrFunctionBuilder(ids.next(kind), [f64]);
    b.openBlock();
    const x = b.emitGlobalGet(ref, f64);
    if (kind === "dead") b.emitConst({ kind: "f64", value: 4 }, f64);
    if (kind === "write") b.emitGlobalSet(ref, x);
    const result =
      kind === "call"
        ? b.emitCall(target, [x], f64)
        : kind === "repeated" || kind === "duplicate"
          ? b.emitBinary("f64.mul", x, kind === "duplicate" ? x : b.emitGlobalGet(ref, f64), f64)
          : x;
    b.terminate({ kind: "return", values: [result] });
    expect(cleanScalarBody(b.finish())).toBeUndefined();
  }
});

it("checks all uses in an arithmetic tree and keeps the original instructions immutable", () => {
  for (const literal of [-0, 3, Infinity, NaN]) {
    const b = new IrFunctionBuilder(ids.next("arithmetic"), [f64]);
    const x = b.addParam("x", f64);
    const y = b.addParam("y", f64);
    const z = b.addParam("z", f64);
    b.openBlock();
    const c = b.emitConst({ kind: "f64", value: literal }, f64);
    const a = b.emitBinary("f64.mul", x, c, f64);
    const d = b.emitBinary("f64.sub", z, y, f64);
    b.terminate({ kind: "return", values: [b.emitBinary("f64.add", d, a, f64)] });
    const fn = b.finish();
    expect(cleanScalarBody(fn)).toBe(Number.isNaN(literal) ? undefined : fn);
    const original = structuredClone(fn.blocks);
    expect(run(fn, false, "on")).toStrictEqual(run(fn, true, "on"));
    expect(fn.blocks).toStrictEqual(original);
  }
});

it("leaves a zero-argument call in the program evaluator's work list", () => {
  const value = new IrFunctionBuilder(ids.next("value"), [f64]);
  value.openBlock();
  value.terminate({ kind: "return", values: [value.emitConst({ kind: "f64", value: 7 }, f64)] });
  const caller = new IrFunctionBuilder(ids.next("caller"), [f64]);
  caller.openBlock();
  caller.terminate({ kind: "return", values: [caller.emitCall(irUnitFuncRef(value.finish()), [], f64)] });
  expect(cleanScalarBody(caller.finish())).toBeUndefined();
});

it.each(["on", "off", "poison"] as const)("counts a retired scalar body once after inlining (%s)", (mode) => {
  const b = new IrFunctionBuilder(ids.next("retired"), [f64]);
  b.addParam("x", f64);
  b.openBlock();
  b.terminate({ kind: "unreachable" });
  const fn = b.finish();
  expect(cleanScalarBody(fn)).toBe(fn);
  const fast = run(fn, false, mode);
  expect(fast).toStrictEqual(run(fn, true, mode));
  expect(fast.counters.functions).toBe(mode === "off" ? 0 : 1);
  expect(cleanScalarBody({ ...fn, blocks: [...fn.blocks, ...fn.blocks] })).toBeUndefined();
  const live = new IrFunctionBuilder(ids.next("write"), [f64]);
  live.openBlock();
  live.emitGlobalSet(ref, live.emitConst({ kind: "f64", value: 7 }, f64));
  live.terminate({ kind: "unreachable" });
  expect(cleanScalarBody(live.finish())).toBeUndefined();
});
