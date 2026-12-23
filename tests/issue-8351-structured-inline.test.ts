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
import { irVal, type IrValueId, type IrFunction, type IrInstr } from "../src/ir/core/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("structured-inline");
const f64 = irVal({ kind: "f64" }),
  i32 = irVal({ kind: "i32" });
const lit = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "f64", value }, f64);
function finish(b: IrFunctionBuilder, v: IrValueId) {
  b.terminate({ kind: "return", values: [v] });
  return b.finish();
}
function scenario(nested: boolean, returnInput = false) {
  const b = new IrFunctionBuilder(ids.next("arithmetic"), [f64]);
  const x = b.addParam("x", f64);
  b.openBlock();
  let sum = x;
  for (let i = 1; i <= 8; i++) sum = b.emitBinary("f64.add", sum, lit(b, i), f64);
  const target = finish(b, returnInput ? x : sum);
  const c = new IrFunctionBuilder(ids.next("caller"), [f64]);
  const input = c.addParam("input", f64);
  const cond = c.addParam("cond", i32);
  c.openBlock();
  const call = () => c.emitCall(irUnitFuncRef(target), [input], f64);
  const first = nested ? input : call();
  const value = c.emitIfElseValue(
    cond,
    () => c.emitBinary("f64.add", nested ? call() : first, lit(c, 1)),
    () => lit(c, 7),
    f64,
  );
  const caller = finish(c, value);
  const functions = [caller, target];
  const run = (hits: number, shared = false) =>
    inlineSmall({ functions }, undefined, {
      cfg: true,
      sharedReadBase: shared ? target.unitId : undefined,
      hotCalls: preparedCallPlan(functions, () => hits),
    }).functions[0]!;
  return { caller, run };
}

it.each([false, true])("keeps the original call result in a structured caller (nested=%s)", (nested) => {
  const { caller, run } = scenario(nested);
  expect(verifyIrFunction(caller)).toEqual([]);
  expect(run(63)).toBe(caller);
  expect(run(100)).toBe(caller);
  expect(run(1000, true)).toBe(caller);
  const result = run(1000);
  expect(result).not.toBe(caller);
  expect(verifyIrFunction(result)).toEqual([]);
  const before = caller.blocks[0]!.instrs;
  const after = result.blocks[0]!.instrs;
  const arm = (ops: readonly IrInstr[]) => {
    const branch = ops.find((op) => op.kind === "if");
    if (branch?.kind !== "if") throw Error("missing branch");
    return branch.then;
  };
  const source = nested ? arm(before) : before;
  const dest = nested ? arm(after) : after;
  const call = source.find((op) => op.kind === "call")!;
  expect(call).toBeDefined();
  expect(dest.some((op) => op.kind === "call")).toBe(false);
  expect(dest.filter((op) => op.result === call.result)).toHaveLength(1);
  expect(arm(after).at(-1)).toBe(arm(before).at(-1));
  expect(result.valueCount).toBe(caller.valueCount + 15);
});
it("declines a returned argument with no local definition", () => {
  const { caller, run } = scenario(true, true);
  expect(run(1000)).toBe(caller);
});

it.each([false, true])("keeps a profiled call inside its loop and rejects slot reuse (slots=%s)", (slots) => {
  const b = new IrFunctionBuilder(ids.next("step"), [f64]);
  const x = b.addParam("x", f64);
  const slot = slots ? b.declareSlot("temp", { kind: "f64" }) : undefined;
  b.openBlock();
  let sum = x;
  if (slot !== undefined) {
    b.emitSlotWrite(slot, x);
    sum = b.emitSlotRead(slot);
  }
  for (let i = 1; i <= 8; i++) sum = b.emitBinary("f64.add", sum, lit(b, i), f64);
  const target = finish(b, sum);
  const c = new IrFunctionBuilder(ids.next("loop"), [f64]);
  const input = c.addParam("input", f64);
  const cond = c.addParam("cond", i32);
  c.openBlock();
  const body = c.collectBodyInstrs(() => {
    const a = c.emitCall(irUnitFuncRef(target), [input], f64);
    c.emitBinary("f64.add", a, input, f64);
  });
  c.emitWhileLoop({ cond: [], condValue: cond, body });
  const caller = finish(c, input),
    functions = [caller, target];
  const result = inlineSmall({ functions }, undefined, { cfg: true, hotCalls: preparedCallPlan(functions, () => 1000) })
    .functions[0]!;
  expect(verifyIrFunction(result)).toEqual([]);
  const loop = result.blocks[0]!.instrs[0]!;
  if (loop.kind !== "while.loop") throw Error("loop missing");
  expect(loop.body.some((op) => op.kind === "call")).toBe(slots);
  expect(loop.body.at(-1)).toBe(body.at(-1));
  if (slots) expect(result).toBe(caller);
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
