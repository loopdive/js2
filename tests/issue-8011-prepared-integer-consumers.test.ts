// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { prepareTypedIrProgram } from "../src/ir/prepared-program/program-prepare-ir.js";
import { requireProgram, sourcePacket, typedOptions } from "./helpers/typed-program-fixtures.js";
import { expect, it } from "vitest";
import { irValueTypes } from "../src/ir/analysis/value-types.js";
import { asAsyncStateId, canonicalPromiseAbi, createIrAsyncPlan } from "../src/ir/async-plan.js";
import { irBool } from "../src/ir/numeric/boolean-brand.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irVal, type IrFunction, type IrType } from "../src/ir/nodes.js";
import { narrowBitwiseResults } from "../src/ir/passes/narrow-bitwise-results.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("narrow-bitwise-results");
const f64 = irVal({ kind: "f64" });
const word = irVal({ kind: "i32" });
const bool = irBool();

function fixture(...results: IrType[]) {
  const b = new IrFunctionBuilder(ids.next("bits"), results);
  const x = b.addParam("x", f64);
  const y = b.addParam("y", f64);
  b.openBlock();
  return { b, x, y };
}

function check(fn: IrFunction) {
  expect(verifyIrFunction(fn)).toEqual([]);
  const after = narrowBitwiseResults(fn);
  expect(verifyIrFunction(after)).toEqual([]);
  return after;
}

it.each(["js.bitand", "js.bitor", "js.bitxor", "js.shl", "js.shr_s", "js.shr_u"] as const)(
  "narrows %s used twice by a shift and leaves the unsigned return value as f64",
  (op) => {
    const { b, x, y } = fixture(f64);
    const bits = b.emitBinary(op, x, y, f64);
    const result = b.emitBinary("js.shr_u", bits, bits, f64);
    b.terminate({ kind: "return", values: [result] });
    const after = check(b.finish());
    expect(after.blocks[0]!.instrs).toMatchObject([
      { op, lhs: x, rhs: y, result: bits, resultType: word },
      { op: "js.shr_u", lhs: bits, rhs: bits, result, resultType: f64 },
    ]);
    expect(narrowBitwiseResults(after)).toBe(after);
  },
);

it("normalizes the nested nonzero test and preserves its boolean type", () => {
  const { b, x, y } = fixture(bool);
  const bits = b.emitBinary("js.shr_u", x, y, f64);
  const cond = b.emitBinary("f64.lt", x, y, bool);
  const zero = b.emitConst({ kind: "f64", value: -0 }, f64);
  const testMask = () => {
    const mask = b.emitBinary("js.bitand", x, bits, f64);
    return b.emitBinary("f64.gt", b.emitUnary("f64.abs", mask, f64), zero, bool);
  };
  const result = b.emitIfElseValue(cond, testMask, () => cond, bool);
  b.terminate({ kind: "return", values: [result] });
  const rows = check(b.finish()).blocks[0]!.instrs;
  expect(rows[0]!.resultType).toEqual(word);
  const branch = rows.at(-1)!;
  if (branch.kind !== "if") throw Error("missing branch");
  const [mask, abs, test] = branch.then;
  expect(mask).toMatchObject({ op: "js.bitand", rhs: bits, resultType: word });
  expect(abs).toMatchObject({ op: "i32.eqz", rand: mask!.result });
  expect(test).toMatchObject({ op: "i32.eqz", rand: abs!.result, result: branch.thenValue, resultType: bool });
});

it("keeps an unsigned shift observed by arithmetic in a sibling arm", () => {
  const { b, x, y } = fixture(f64);
  const bits = b.emitBinary("js.shr_u", x, y, f64);
  const cond = b.emitBinary("f64.lt", x, y, bool);
  const mask = () => b.emitBinary("js.bitor", bits, x, f64);
  const result = b.emitIfElseValue(cond, mask, () => b.emitBinary("f64.add", bits, y, f64), f64);
  b.terminate({ kind: "return", values: [result] });
  const fn = b.finish();
  expect(check(fn)).toBe(fn);
});

it("keeps a bitwise result also passed to a block argument", () => {
  const { b, x, y } = fixture(f64);
  const bits = b.emitBinary("js.bitor", x, y, f64);
  const masked = b.emitBinary("js.bitand", bits, y, f64);
  const join = b.reserveBlockId();
  b.terminate({
    kind: "br_if",
    condition: b.emitBinary("f64.lt", x, y, bool),
    ifTrue: { target: join, args: [masked] },
    ifFalse: { target: join, args: [bits] },
  });
  b.openReservedBlock(join, [f64]);
  b.terminate({ kind: "return", values: [b.blockArg(0)] });
  const fn = b.finish();
  expect(check(fn)).toBe(fn);
});

function magnitude(mode: "zero" | "nonzero" | "reversed" | "returned" | "added" | "plain") {
  const { b, x, y } = fixture(bool, f64);
  const bits = mode === "plain" ? x : b.emitBinary("js.bitxor", x, y, f64);
  const abs = b.emitUnary("f64.abs", bits, f64);
  const bound = b.emitConst({ kind: "f64", value: mode === "nonzero" ? 1 : 0 }, f64);
  const test =
    mode === "reversed" ? b.emitBinary("f64.gt", bound, abs, bool) : b.emitBinary("f64.gt", abs, bound, bool);
  const other = mode === "added" ? b.emitBinary("f64.add", abs, y, f64) : mode === "returned" ? abs : y;
  b.terminate({ kind: "return", values: [test, other] });
  return b.finish();
}

it.each(["nonzero", "reversed", "returned", "added", "plain"] as const)("preserves abs for %s", (mode) => {
  const fn = magnitude(mode);
  expect(check(fn)).toBe(fn);
});

it.each([0, 1, 2, 3])("leaves a missing result at instruction %i visible to verification", (index) => {
  const fn = magnitude("zero");
  expect(check(fn)).not.toBe(fn);
  const block = fn.blocks[0]!;
  const instrs = block.instrs.map((i, n) => (n === index ? { ...i, result: null } : i));
  const invalid = { ...fn, blocks: [{ ...block, instrs }] };
  expect(verifyIrFunction(invalid).length).toBeGreaterThan(0);
  expect(narrowBitwiseResults(invalid)).toBe(invalid);
});

it("leaves a function with an async plan and its value table unchanged", () => {
  const { b, x, y } = fixture(f64);
  const result = b.emitBinary("js.bitand", b.emitBinary("js.bitor", x, y, f64), y, f64);
  b.terminate({ kind: "return", values: [result] });
  const fn = b.finish();
  expect(check(fn)).not.toBe(fn);
  const entry = asAsyncStateId(0);
  const asyncPlan = createIrAsyncPlan({
    schemaVersion: 1,
    ownerUnitId: fn.unitId,
    kind: "async-function",
    abi: canonicalPromiseAbi(f64),
    entry,
    params: fn.params,
    values: Array.from(irValueTypes(fn), ([value, type]) => ({ value, type })),
    states: [{ id: entry, body: fn.blocks[0]!.instrs, terminator: { kind: "resolve", value: result } }],
    handlers: [],
    spills: [],
    runtimeIntents: ["promise.capability.create", "promise.settle.fulfill"],
  });
  const planned = { ...fn, funcKind: "async" as const, asyncPlan };
  expect(check(planned)).toBe(planned);
});

it("keeps the original operands in a shared host projection", () => {
  const { packet } = sourcePacket({ "./entry.ts": "export function main(x: number): number { return x; }" });
  const fn = packet.ir.functions[0]!;
  const b = new IrFunctionBuilder(fn, fn.resultTypes, fn.exported);
  const x = b.addParam("x", f64);
  b.openBlock();
  const mask = b.emitBinary("js.bitor", x, b.emitConst({ kind: "f64", value: 8 }, f64), f64);
  const result = b.emitBinary("js.bitand", mask, x, f64);
  b.terminate({ kind: "return", values: [result] });
  const input = { ...packet, ir: { ...packet.ir, functions: [b.finish()] } };
  const policy = { ...typedOptions.policy, numberBoundary: { box: "native", unbox: "native" } } as const;
  const host = { backend: "wasmgc", target: "host", numberBoundary: { box: "host", unbox: "host" } } as const;
  const maskType = (runtimePolicies: typeof typedOptions.runtimePolicies) => {
    const program = requireProgram(prepareTypedIrProgram(input, { ...typedOptions, policy, runtimePolicies }));
    return irValueTypes(program.ir.functions[0]!).get(mask);
  };
  expect(maskType([policy])).toEqual(word);
  expect(maskType([policy, host])).toEqual(f64);
});
