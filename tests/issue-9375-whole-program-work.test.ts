// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { irVal } from "../src/ir/nodes.js";
import { guessParameters } from "../src/ir/passes/guess-parameters.js";
import { specializePreparedKindTests } from "../src/ir/program/dynamic-value-chains.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { physicalValueTypes, preparedValueTypes } from "../src/ir/program/prepared-value-types.js";
import * as receivers from "../src/ir/functions/receiverless-calls.js";
import { requireProgram, sourceInput, sourcePacket } from "./helpers/typed-program-fixtures.js";
import * as flow from "../src/ir/program/prepared-value-flow.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("program-work");
const f64 = irVal({ kind: "f64" });

it("leaves the kind graph unbuilt until a pass needs it", () => {
  const b = new IrFunctionBuilder(ids.next("number"), [f64]);
  const x = b.addParam("x", f64);
  b.openBlock();
  b.terminate({ kind: "return", values: [b.emitBinary("f64.add", x, x, f64)] });
  const functions = [b.finish()];
  const solve = vi.spyOn(flow, "mapPreparedValues");
  try {
    expect(guessParameters(functions, (f) => f).functions).toBe(functions);
    expect(specializePreparedKindTests(functions, true)).toBe(functions);
    expect(solve).not.toHaveBeenCalled();
    const finish = vi.fn(() => undefined);
    specializePreparedKindTests(functions, true, finish);
    expect(finish).toHaveBeenCalledTimes(1);
  } finally {
    solve.mockRestore();
  }
});

it("uses the return of a function without tests when its caller tests a nested value", () => {
  const ref = irVal({ kind: "externref" }),
    i32 = irVal({ kind: "i32" });
  const b = new IrFunctionBuilder(ids.next("producer"), [ref]);
  const x = b.addParam("x", f64);
  b.openBlock();
  const boxed = b.emitIntrinsic("js.number.box", [x]);
  b.terminate({ kind: "return", values: [boxed] });
  const producer = b.finish();
  const c = new IrFunctionBuilder(ids.next("caller"), [i32]);
  const input = c.addParam("input", f64);
  const flag = c.addParam("flag", i32);
  c.openBlock();
  const value = c.emitCall(irUnitFuncRef(producer), [input], ref);
  const test = c.emitIfElseValue(
    flag,
    () => c.emitIntrinsic("js.value.is_number", [value]),
    () => flag,
    i32,
  );
  c.terminate({ kind: "return", values: [test] });
  const [, caller] = specializePreparedKindTests([producer, c.finish()], true);
  const branch = caller!.blocks[0]!.instrs.find((i) => i.kind === "if");
  expect(branch?.then).toMatchObject([{ kind: "const", value: { kind: "i32", value: 1 } }]);
});

it("checks conflicting types even in an unused body of a foreign projection", () => {
  const program = requireProgram(prepareWholeIrProgram(sourceInput()));
  const projection = program.runtime[0]!;
  const functions = projection.prepared.functions;
  const fn = functions.find((body) => body.params.length > 0)!;
  const types = physicalValueTypes(program, projection);
  expect(types(fn.unitId)).toEqual(preparedValueTypes(fn));
  expect(types(fn.unitId)).toBe(types(fn.unitId));
  const param = fn.params[0]!;
  const invalid = { ...fn, params: [...fn.params, { ...param, type: irVal({ kind: "i32" }) }] };
  const foreign = {
    ...projection,
    prepared: { ...projection.prepared, functions: functions.map((body) => (body === fn ? invalid : body)) },
  };
  expect(() => physicalValueTypes(program, foreign)).toThrow(/conflicting SSA type/);
});

it("plans each module's own globals and calls without surveying receivers for scalar declarations", () => {
  const files = {
    "./base.ts": "export let a: number = 4; export function add(n: number): number { return n + a; }",
    "./second.ts": 'import { add } from "./base"; let b: number = add(3); export function read(): number { return b; }',
    "./entry.ts":
      'import { read } from "./second"; let c: number = read(); export function result(): number { return c; }',
  };
  const survey = vi.spyOn(receivers, "declarationsCalledByName");
  try {
    for (const reverse of [false, true]) {
      const { source } = sourcePacket(files, reverse);
      expect(source.startup.map((plan) => plan.bindings.flatMap((binding) => binding.names)).sort()).toEqual([
        ["a"],
        ["b"],
        ["c"],
      ]);
      expect(source.globals).toHaveLength(3);
    }
    expect(survey).not.toHaveBeenCalled();
  } finally {
    survey.mockRestore();
  }
});
