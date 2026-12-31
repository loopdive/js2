// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import {
  arePairedIrModuleGlobalBindingIds,
  irModuleGlobalBindingId,
  irModuleGlobalRef,
  irModuleTdzGlobalBindingId,
  irSourceGlobalRef,
} from "../src/ir/abi-bindings.js";
import { constantFold } from "../src/ir/passes/constant-fold.js";
import { foldProgramConstants } from "../src/ir/passes/fold-program-constants.js";
import { FunctionEvaluator } from "../src/ir/analysis/evaluate-function.js";
import { directTargets } from "../src/ir/analysis/prepared-call-effects.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { irVal, type IrFunction, type IrInstrCall } from "../src/ir/nodes.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";

const f64 = irVal({ kind: "f64" });

function chain(size: number, cycle = false) {
  const identities = createTestIrFunctionIdentityFactory("constant-chain");
  const names = Array.from({ length: size }, (_, i) => identities.next("step" + i));
  const functions = names.map((identity, i) => {
    const b = new IrFunctionBuilder(identity, [f64]);
    const input = b.addParam("x", f64);
    b.openBlock();
    const next = names[i + 1] ?? (cycle ? names[0] : undefined);
    const value = next ? b.emitCall(irUnitFuncRef(next), [input], f64) : input;
    const c = b.emitConst({ kind: "f64", value: i + 1 }, f64);
    b.terminate({ kind: "return", values: [b.emitBinary("f64.sub", c, value, f64)] });
    return b.finish();
  });
  const first: IrInstrCall = {
    kind: "call",
    target: irUnitFuncRef(names[0]!),
    args: [functions[0]!.params[0]!.value],
    result: functions[0]!.params[0]!.value,
    resultType: f64,
  };
  return { functions, first };
}

function evaluate(functions: readonly IrFunction[], first: IrInstrCall, value: number) {
  return new FunctionEvaluator(directTargets(functions), () => undefined).answerOf(first, [{ kind: "f64", value }]);
}

it("resumes each caller in reverse order beyond the recursive evaluator's stack limit", () => {
  const { functions, first } = chain(1501);
  expect(evaluate(functions, first, 9)).toEqual({ kind: "f64", value: 742 });
  expect(evaluate(functions.slice(0, -1), first, 9)).toBeUndefined();
  expect(evaluate(functions, first, -1)).toEqual({ kind: "f64", value: 752 });
});

it("leaves a call in the program if retaining the frames would exceed the limit", () => {
  const { functions, first } = chain(4097);
  expect(evaluate(functions, first, 1)).toBeUndefined();
});

it("limits recursion and discards a failed evaluation before answering the next call", () => {
  const { functions, first } = chain(3, true);
  let target = directTargets(functions);
  let entered = 0;
  const evaluator = new FunctionEvaluator(
    (call) => {
      entered++;
      return target(call);
    },
    () => undefined,
  );
  expect(evaluator.answerOf(first, [{ kind: "f64", value: 1 }])).toBeUndefined();
  expect(entered).toBeLessThan(310);
  const single = chain(3);
  target = directTargets(single.functions);
  expect(evaluator.answerOf(single.first, [{ kind: "f64", value: 1 }])).toEqual({ kind: "f64", value: 1 });
});

it("retires the whole chain when constant folding replaces the caller, and keeps a re-export", () => {
  const files = {
    "./math.ts": "export function twice(n:number){return n*2}",
    "./more.ts": 'import { twice } from "./math"; export function plus(n:number){return twice(n)+1}',
    "./entry.ts": 'import { plus } from "./more"; export function main(){return plus(20)}',
  };
  const bodies = (entry: string) =>
    requireProgram(prepareWholeIrProgram(sourceInput({ ...files, "./entry.ts": entry }))).ir.functions;
  const removed = (fn: IrFunction) => fn.blocks[0]!.terminator.kind === "unreachable";
  const plain = bodies(files["./entry.ts"]);
  expect(
    plain
      .filter(removed)
      .map((fn) => fn.name)
      .sort(),
  ).toEqual(["plus", "twice"]);
  expect(plain.find((fn) => fn.name === "main")!.blocks[0]!.instrs).toMatchObject([
    { kind: "const", value: { value: 41 } },
  ]);
  const aliased = bodies(files["./entry.ts"] + ';export { twice as also } from "./math";');
  expect(aliased.filter(removed).map((fn) => fn.name)).toEqual(["plus"]);
});

it("pairs global values with only their exact source and declaration flag", () => {
  const { sourceId } = createTestIrFunctionIdentityFactory("a%3Ab:ä");
  const other = createTestIrFunctionIdentityFactory("a:b:ä");
  const value = irModuleGlobalBindingId(sourceId, 17);
  const flag = irModuleTdzGlobalBindingId(sourceId, 17);
  expect(arePairedIrModuleGlobalBindingIds(value, flag)).toBe(true);
  for (const wrong of [value, irModuleTdzGlobalBindingId(sourceId, 18), irModuleTdzGlobalBindingId(other.sourceId, 17)])
    expect(arePairedIrModuleGlobalBindingIds(value, wrong)).toBe(false);
  expect(arePairedIrModuleGlobalBindingIds(flag, value)).toBe(false);
});

it("follows a newly constant initializer before retiring the last global reader", () => {
  const ids = createTestIrFunctionIdentityFactory("dependent-init");
  const input = irModuleGlobalRef(ids.sourceId, 0, "input");
  const output = irModuleGlobalRef(ids.sourceId, 1, "output");
  const init = new IrFunctionBuilder(ids.next("init"), []);
  init.openBlock();
  const ready = (ordinal: number) =>
    init.emitGlobalSet(
      irSourceGlobalRef(irModuleTdzGlobalBindingId(ids.sourceId, ordinal), "ready"),
      init.emitConst({ kind: "i32", value: 1 }, irVal({ kind: "i32" })),
    );
  init.emitGlobalSet(input, init.emitConst({ kind: "f64", value: 16 }, f64));
  ready(0);
  init.emitGlobalSet(
    output,
    init.emitBinary("f64.add", init.emitGlobalGet(input, f64), init.emitConst({ kind: "f64", value: 3 }, f64), f64),
  );
  ready(1);
  init.terminate({ kind: "return", values: [] });
  const read = new IrFunctionBuilder(ids.next("read"), [f64]);
  read.openBlock();
  read.terminate({ kind: "return", values: [read.emitGlobalGet(output, f64)] });
  const functions = [read.finish(), init.finish()];
  const finished = new WeakSet(functions);
  const full = foldProgramConstants(functions, new Set(), (fn, answers) =>
    constantFold(fn, undefined, "take-arm", answers),
  );
  const result = foldProgramConstants(
    functions,
    new Set(),
    (fn, answers) => {
      const after = constantFold(fn, undefined, "take-arm", answers);
      finished.add(after);
      return after;
    },
    { finished },
  );
  expect(result).toStrictEqual(full);
  expect(result[0]!.blocks[0]!.instrs).toMatchObject([{ kind: "const", value: { value: 19 } }]);
});
