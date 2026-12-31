// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import { analyzeEncoding } from "../src/ir/analysis/encoding.js";
import { assertPreparedIrProgramAllocations } from "../src/ir/program-allocations.js";
import { preparedCallPlan } from "../src/ir/analysis/prepared-call-plan.js";
import { inlineSmall } from "../src/ir/passes/inline-small.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { forEachInstrDeep, irVal, type IrFunction, type IrInstr, type IrValueId } from "../src/ir/core/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("structured-inline");
const f64 = irVal({ kind: "f64" }),
  i32 = irVal({ kind: "i32" });
type Body = (b: IrFunctionBuilder, x: IrValueId) => IrValueId;
function finish(b: IrFunctionBuilder, v: IrValueId) {
  b.terminate({ kind: "return", values: [v] });
  return b.finish();
}
function numeric(name: string, body: Body): IrFunction {
  const b = new IrFunctionBuilder(ids.next(name), [f64]);
  const x = b.addParam("x", f64);
  b.openBlock();
  return finish(b, body(b, x));
}
const lit = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "f64", value }, f64);
const isNegative = (b: IrFunctionBuilder, x: IrValueId) => b.emitBinary("f64.lt", x, lit(b, 0), i32);
const callOf =
  (target: IrFunction, count = 1): Body =>
  (b, x) => {
    for (let i = 0; i < count; i++) x = b.emitCall(irUnitFuncRef(target), [x], f64)!;
    return x;
  };

/** `count` operations; without a profile, a callee of more than sixteen stays a call. */
const adding = (count: number, hasSlot = false) =>
  numeric(`adding${count}`, (b, x) => {
    if (hasSlot) {
      const slot = b.declareSlot("temp", { kind: "f64" });
      const before = b.emitSlotRead(slot);
      b.emitSlotWrite(slot, x);
      x = before;
    }
    for (let i = 1; i <= count; i++) x = b.emitBinary("f64.add", x, lit(b, i), f64);
    return x;
  });
/** The cost of `adding(30)`: the additions, their constants, the block and the parameter. */
const COST = 62;

/** What each of `callers` still calls after the pass, with the profile's hits of the callees. */
function callsLeft(callers: IrFunction[], hits: ReadonlyMap<IrFunction, number>, sharedReadBase?: IrFunction) {
  const functions = [...callers, ...hits.keys()];
  const hotCalls = preparedCallPlan(functions, (_, __, target) => hits.get(target)!);
  const out = inlineSmall({ functions }, undefined, { cfg: true, hotCalls, sharedReadBase: sharedReadBase?.unitId });
  return out.functions.slice(0, callers.length).map((fn) => {
    expect(verifyIrFunction(fn)).toEqual([]);
    const targets: string[] = [];
    const visit = (instr: IrInstr) => void (instr.kind === "call" && targets.push(instr.target.name));
    for (const { instrs } of fn.blocks) for (const instr of instrs) forEachInstrDeep(instr, visit);
    return targets;
  });
}

const PLACES: Record<string, (call: Body) => Body> = {
  "a caller without branches": (call) => call,
  "a caller, next to a branch": (call) => (b, x) => {
    const value = call(b, x);
    const double = () => b.emitBinary("f64.add", value, value, f64);
    return b.emitIfElseValue(isNegative(b, x), double, () => x, f64);
  },
  "an arm": (call) => (b, x) => {
    const sum = () => b.emitBinary("f64.add", call(b, x), x, f64);
    return b.emitIfElseValue(isNegative(b, x), sum, () => x, f64);
  },
  "an arm that throws": (call) => (b, x) => {
    const then = b.collectBodyInstrs(() => b.emitThrow(b.emitCoerceToExternref(call(b, x))));
    b.emitIfStmt({ cond: isNegative(b, x), then, else: [] });
    return x;
  },
};

it.each(Object.keys(PLACES))("copies a larger callee into %s only with enough hits", (place) => {
  const target = adding(30);
  const caller = numeric("caller", PLACES[place]!(callOf(target)));
  const calls = (hits: number, base?: IrFunction) => callsLeft([caller], new Map([[target, hits]]), base)[0]!.length;
  const isStructured = place !== "a caller without branches";
  const enough = isStructured ? 16 * COST : 64;
  expect(calls(enough - 1)).toBe(1);
  expect(calls(enough)).toBe(0);
  // Only in structured callers does the backend look for the calls of the shared read base.
  expect(calls(1e6, target)).toBe(isStructured ? 1 : 0);
});

it("a callee that reads what a slot starts with stays a call in a loop and leaves the budget to the next callee", () => {
  const slotted = adding(50, true),
    plain = adding(20);
  const caller = numeric("caller", (b, x) => {
    const condValue = isNegative(b, x);
    const body = b.collectBodyInstrs(() => callOf(plain)(b, callOf(slotted, 3)(b, x)));
    b.emitWhileLoop({ cond: [], condValue, body });
    return callOf(slotted)(b, x);
  });
  const hits = new Map([
    [slotted, 1e6],
    [plain, 1e5],
  ]);
  expect(callsLeft([caller], hits)).toEqual([Array(3).fill(slotted.name)]);
});

it("a callee with a loop stays a call, whatever its hits", () => {
  const target = numeric("looping", (b, x) => {
    b.emitWhileLoop({ cond: [], condValue: isNegative(b, x), body: [] });
    for (let i = 1; i <= 30; i++) x = b.emitBinary("f64.add", x, lit(b, i), f64);
    return x;
  });
  expect(callsLeft([numeric("caller", callOf(target))], new Map([[target, 1e6]]))).toEqual([["looping"]]);
});

it("stops at the growth allowed for a caller and for the program", () => {
  const target = adding(30);
  const copies = Math.floor(320 / COST);
  // Seven callers use up the 2200 of the program.
  const callers = Array.from({ length: 8 }, () => numeric("caller", callOf(target, copies + 1)));
  const left = callsLeft(callers, new Map([[target, 1e6]])).map((targets) => targets.length);
  expect(left).toEqual([...Array(7).fill(1), copies + 1]);
});

it.each([false, true])("forks live call allocations before retirement (outer first=%s)", (outerFirst) => {
  const registry = new AllocSiteRegistry();
  const string = { kind: "string" } as const;
  const a = new IrFunctionBuilder(ids.next("leaf"), [string], false, registry);
  const x = a.addParam("x", string);
  a.openBlock();
  const leaf = finish(a, a.emitStringConcat(x, x));

  const b = new IrFunctionBuilder(ids.next("middle"), [string], false, registry);
  const y = b.addParam("y", string);
  b.openBlock();
  let value = b.emitCall(irUnitFuncRef(leaf), [y], string);
  for (let i = 0; i < 11; i++) value = b.emitStringConcat(value, y);
  const middle = finish(b, value);

  const c = new IrFunctionBuilder(ids.next("outer"), [string], true, registry);
  const z = c.addParam("z", string);
  const cond = c.addParam("cond", i32);
  c.openBlock();
  const arm = c.emitIfElseValue(
    cond,
    () => c.emitCall(irUnitFuncRef(middle), [z], string),
    () => c.emitStringConst("x"),
    string,
  );
  const outer = finish(c, arm);
  const functions = outerFirst ? [outer, middle, leaf] : [leaf, middle, outer];
  for (const fn of functions) analyzeEncoding(fn, registry);
  assertPreparedIrProgramAllocations({ ir: { functions }, allocations: registry.snapshot() });
  const ir = inlineSmall({ functions }, registry, { cfg: true, hotCalls: preparedCallPlan(functions, () => 1000) });
  const updated = ir.functions.find((fn) => fn.unitId === middle.unitId)!;
  expect(updated.blocks[0]!.instrs.some((op) => op.kind === "call")).toBe(false);
  const branch = ir.functions.find((fn) => fn.unitId === outer.unitId)!.blocks[0]!.instrs[0]!;
  if (branch.kind !== "if") throw Error("missing outer branch");
  const copied = branch.then[0]!;
  if (copied.kind !== "call") throw Error("missing copied leaf call");
  expect(copied.target.binding).toEqual(irUnitFuncRef(leaf).binding);
  const original = middle.blocks[0]!.instrs[0]!.alloc!;
  expect(registry.resolve(original)).toBeNull();
  expect(copied.alloc).toBeDefined();
  expect(copied.alloc).not.toBe(original);
  expect(registry.resolve(copied.alloc!)).not.toBeNull();
  for (const fn of ir.functions) analyzeEncoding(fn, registry);
  assertPreparedIrProgramAllocations({ ir, allocations: registry.snapshot() });
});
