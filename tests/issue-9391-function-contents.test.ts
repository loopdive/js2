// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9391 — what a function holds, read once: order, places and a function that is changed in place.
import { afterEach, describe, expect, it } from "vitest";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { irRuntimeFuncRef } from "../src/ir/core/callable-bindings.js";
import type { IrFunction, IrInstr } from "../src/ir/core/nodes.js";
import { irNumberFormatDemandOwners } from "../src/ir/program/runtime-support.js";
import type { IrUnitInventory } from "../src/shared/contracts/ir-unit-inventory.js";
import {
  NATIVE_ASYNC_CALLABLE_DECLARATIONS,
  NUMBER_TO_STRING_RUNTIME_FEATURE,
} from "../src/ir/runtime/native-async-callables.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const instr = (fields: object): IrInstr => ({ result: null, resultType: null, ...fields }) as unknown as IrInstr;
const call = (name: string): IrInstr => instr({ kind: "call", target: irRuntimeFuncRef(name), args: [] });
const closure = (name: string): IrInstr =>
  instr({ kind: "closure.new", liftedFunc: irRuntimeFuncRef(name), captures: [] });
const constant = (value: number): IrInstr => instr({ kind: "const", value: { kind: "f64", value } });
const branch = (then: IrInstr[], otherwise: IrInstr[]): IrInstr =>
  instr({ kind: "if.stmt", cond: 0, then, else: otherwise });

const holding = (blocks: IrInstr[][], states: Record<number, IrInstr[]> = {}): IrFunction =>
  ({
    name: "probe",
    blocks: blocks.map((instrs) => ({ instrs })),
    asyncPlan: { states: Object.entries(states).map(([id, body]) => ({ id: Number(id), body })) },
  }) as unknown as IrFunction;

const places = (fn: IrFunction): string[] =>
  functionContents(fn).callables.map(({ ref, region, ordinal }) => `${ref.name} ${region} ${ordinal}`);

describe("#9391 function contents", () => {
  const validation = preparedValidationEnabled();
  afterEach(() => setPreparedValidation(validation));

  it("names every callable in program order, with its place", () => {
    const fn = holding([[constant(1), branch([call("a")], [constant(2), closure("b")])], [call("c")]], {
      7: [constant(3), call("d")],
    });
    expect(places(fn)).toEqual(["a block:0 2", "b block:0 4", "c block:1 0", "d state:7 1"]);
  });

  it("keeps the editable position separate from the deep ordinal and from async states", () => {
    const fn = holding([[branch([call("a")], [closure("b")]), call("c")], [call("d")]], { 0: [call("e")] });
    const contents = functionContents(fn);
    expect(contents.blockSize).toBe(5);
    expect(contents.callables.map(({ blockIdx, instrIdx }) => [blockIdx, instrIdx])).toEqual([
      [0, undefined],
      [0, undefined],
      [0, 1],
      [1, 0],
      [undefined, undefined],
    ]);
  });

  it("answers the instructions of one kind, nested ones and those of async states included", () => {
    const [first, second, third] = [constant(1), constant(2), constant(3)];
    const contents = functionContents(holding([[first, branch([second], [])]], { 0: [third] }));
    expect(contents.ofKind("const")).toEqual([first, second, third]);
    expect(contents.ofKind("closure.new")).toEqual([]);
  });

  it("reads a function once", () => {
    setPreparedValidation(false);
    const fn = holding([[call("a")]]);
    expect(functionContents(fn)).toBe(functionContents(fn));
  });

  it.each<[string, (body: IrInstr[], next: IrInstr[]) => void]>([
    ["another call", (body) => void (body[0] = call("b"))],
    ["a call in another place", (body) => void body.reverse()],
    ["a call in another block", (body, next) => void next.push(body.shift()!)],
    ["another callee", ([first]) => void Object.assign(first!, { target: irRuntimeFuncRef("b") })],
  ])("the self-checks find a function that is changed in place: %s", (_, change) => {
    setPreparedValidation(true);
    const [body, next] = [[call("a"), constant(1)], [] as IrInstr[]];
    const fn = holding([body, next]);
    functionContents(fn);
    expect(() => functionContents(fn)).not.toThrow();
    change(body, next);
    expect(() => functionContents(fn)).toThrow("function contents: probe changed in place");
  });

  it("the self-checks find bodies that cannot run", () => {
    setPreparedValidation(true);
    const owners = (...bodies: IrInstr[][]): readonly unknown[] =>
      irNumberFormatDemandOwners(
        bodies.map((body) => ({ ...holding([body]), unitId: "one" }) as unknown as IrFunction),
        {} as IrUnitInventory,
      );
    expect(owners([constant(1)])).toEqual([]);
    expect(() => owners([], [])).toThrow("missing or duplicate primary owner");
    expect(() => owners([undefined as unknown as IrInstr])).toThrow("sparse executable instructions");
    const cycle: IrInstr[] = [];
    cycle.push(branch(cycle, []));
    expect(() => owners(cycle)).toThrow("cyclic executable buffer");
  });

  it("the number formatter may be called, not closed over", () => {
    const { ref } = NATIVE_ASYNC_CALLABLE_DECLARATIONS.find(
      ({ feature }) => feature === NUMBER_TO_STRING_RUNTIME_FEATURE,
    )!;
    const owners = (use: object) =>
      irNumberFormatDemandOwners([{ ...holding([[instr(use)]]), unitId: "one" } as unknown as IrFunction], {} as never);
    expect(owners({ kind: "call", target: ref })).toEqual(["one"]);
    expect(() => owners({ kind: "closure.new", liftedFunc: ref })).toThrow("requires a direct canonical call");
  });
});
