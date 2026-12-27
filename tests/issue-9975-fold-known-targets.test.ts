// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9975) The program-wide folder asks about arguments only for a call it could evaluate.
import { expect, it, vi } from "vitest";
import { FunctionEvaluator } from "../src/ir/analysis/evaluate-function.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irRuntimeFuncRef, irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { asValueId, irVal, type IrConst, type IrFunction, type IrInstrCall } from "../src/ir/nodes.js";
import type { ProgramAnswers } from "../src/ir/passes/constant-fold.js";
import { foldProgramConstants } from "../src/ir/passes/fold-program-constants.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("fold-known-targets");
const f64 = irVal({ kind: "f64" });
const number = (value: number): IrConst => ({ kind: "f64", value });
const runtime = irRuntimeFuncRef("unknown");

function sumOfTwo(): IrFunction {
  const b = new IrFunctionBuilder(ids.next("sum"), [f64]);
  const left = b.addParam("left", f64);
  const right = b.addParam("right", f64);
  b.openBlock();
  b.terminate({ kind: "return", values: [b.emitBinary("f64.add", left, right, f64)] });
  return b.finish();
}

const sum = sumOfTwo();
const call: IrInstrCall = {
  kind: "call",
  target: irUnitFuncRef(sum),
  args: [asValueId(1), asValueId(2)],
  result: asValueId(3),
  resultType: f64,
};

function answersFor(...functions: IrFunction[]): ProgramAnswers {
  let answer!: ProgramAnswers;
  foldProgramConstants(functions, new Set(), (fn, answers) => {
    answer = answers;
    return fn;
  });
  return answer;
}

it("does not ask for operands of calls without a unique direct target and a result", () => {
  const ask = answersFor(sum);
  const lookup = vi.fn(number);
  expect(ask({ ...call, target: runtime }, lookup)).toBeUndefined();
  expect(ask({ ...call, target: irUnitFuncRef(ids.next("sum")) }, lookup)).toBeUndefined();
  expect(ask({ ...call, args: [asValueId(1)] }, lookup)).toBeUndefined();
  expect(ask({ ...call, sharedMethodArity: 0 }, lookup)).toBeUndefined();
  expect(ask({ ...call, result: null, resultType: null }, lookup)).toBeUndefined();
  expect(answersFor(sum, sum)(call, lookup)).toBeUndefined();
  expect(lookup).not.toHaveBeenCalled();
  expect(ask(call, lookup)).toEqual(number(3));
  expect(lookup.mock.calls).toEqual([[1], [2]]);
});

it("stops at the first missing operand and leaves suspended functions alone", () => {
  const lookup = vi.fn(() => undefined);
  expect(answersFor(sum)(call, lookup)).toBeUndefined();
  expect(lookup.mock.calls).toEqual([[1]]);
  expect(answersFor({ ...sum, funcKind: "generator" })(call, number)).toBeUndefined();
});

it("a failed nested call does not prevent folding the next call with no arguments", () => {
  const b = new IrFunctionBuilder(ids.next("nested"), [f64]);
  b.openBlock();
  b.terminate({ kind: "return", values: [b.emitCall(runtime, [], f64)] });
  const nested = b.finish();
  const c = new IrFunctionBuilder(ids.next("zero"), [f64]);
  c.openBlock();
  c.terminate({ kind: "return", values: [c.emitConst(number(-0), f64)] });
  const zero = c.finish();
  const ask = answersFor(nested, zero);
  expect(ask({ ...call, target: irUnitFuncRef(nested), args: [] }, number)).toBeUndefined();
  expect(ask({ ...call, target: irUnitFuncRef(zero), args: [] }, number)).toEqual(number(-0));
});

it("propagates unexpected exceptions even when the message matches an evaluator miss", () => {
  const failure = new Error("Unknown constant");
  const evaluator = new FunctionEvaluator(
    () => {
      throw failure;
    },
    () => undefined,
  );
  expect(() => evaluator.answerOf(call, [number(1), number(2)])).toThrow(failure);
});
