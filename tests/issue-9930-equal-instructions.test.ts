// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9930 — equal instructions are recognized by numbers, and replacing calls keeps the columns of a function.
import { describe, expect, it } from "vitest";
import { containsDynamic } from "../src/ir/core/types.js";
import { compile } from "../src/index.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../src/ir/callable-bindings.js";
import {
  asAllocSiteId,
  asBlockId,
  asValueId,
  irBoolean,
  irDynamic,
  irString,
  irVal,
  type IrFuncRef,
  type IrFunction,
  type IrInstr,
  type IrType,
} from "../src/ir/nodes.js";
import { FixedParts } from "../src/ir/packed/fixed-parts.js";
import { readFunction } from "../src/ir/packed/read-function.js";
import { readingOf } from "../src/ir/packed/reading.js";
import { ValueNumbers } from "../src/ir/packed/value-numbers.js";
import { functionNamesDynamic, mentionsDynamicDialect } from "../src/ir/program/dynamic-carrier-types.js";
import { retargetCalls } from "../src/ir/program/retarget-calls.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-9930");
const F64: IrType = { kind: "val", val: { kind: "f64" } };
const v = asValueId;

const constant = (id: number, value: number): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result: v(id),
  resultType: F64,
});
const text = (id: number, value: string): IrInstr => ({
  kind: "string.const",
  value,
  result: v(id),
  resultType: { kind: "string" },
});
const targetOf = Object.fromEntries(
  ["g", "h", "old", "new", "other"].map((name) => [name, irUnitFuncRef(identities.next(name))]),
);
const call = (id: number, name: string, args: number[]): IrInstr => ({
  kind: "call",
  target: targetOf[name]!,
  args: args.map(v),
  result: v(id),
  resultType: F64,
});
const branch = (then: IrInstr[]): IrInstr => ({
  kind: "if.stmt",
  cond: v(1),
  then,
  else: [],
  result: null,
  resultType: null,
});

/** `f(p, condition)` that returns `p`. */
const functionOf = (instrs: IrInstr[], type: IrType = F64): IrFunction => ({
  ...identities.next("f"),
  params: [
    { value: v(0), type, name: "p" },
    { value: v(1), type: irBoolean, name: "condition" },
  ],
  resultTypes: [type],
  exported: true,
  valueCount: 20,
  blocks: [
    {
      id: asBlockId(0),
      blockArgs: [],
      blockArgTypes: [],
      instrs,
      terminator: { kind: "return", values: [v(0)] },
    },
  ],
});

describe("the number of a fixed part", () => {
  const parts = new FixedParts();
  const same = (one: IrInstr, other: IrInstr) => parts.numberOf(one) === parts.numberOf(other);

  it("is the same for equal contents in other objects, whatever the operands and the identity are", () => {
    expect(same(constant(2, 1), constant(3, 1))).toBe(true);
    expect(same(call(2, "g", [0, 1]), call(3, "g", [1, 1]))).toBe(true);
    expect(same(text(2, "a"), { ...text(3, "a"), alloc: asAllocSiteId(4) })).toBe(true);
    expect(same(branch([constant(2, 1)]), branch([]))).toBe(true);
  });

  it("differs with a constant, a name, a type or how many operands there are", () => {
    expect(same(constant(2, 1), constant(2, 2))).toBe(false);
    expect(same(constant(2, 0), constant(2, -0))).toBe(false);
    expect(same(constant(2, Number.NaN), constant(2, Number.POSITIVE_INFINITY))).toBe(false);
    expect(same(text(2, "1"), { ...text(2, "1"), value: 1 } as unknown as IrInstr)).toBe(false);
    expect(same(call(2, "g", [0]), call(2, "h", [0]))).toBe(false);
    expect(same(call(2, "g", [0]), call(2, "g", [0, 0]))).toBe(false);
    expect(same(call(2, "g", [0]), { ...call(2, "g", [0]), resultType: irString } as IrInstr)).toBe(false);
  });
});

describe("a class that refers to itself", () => {
  it("compiles", async () => {
    const source = `
      class N { v: number; next: N | null = null; constructor() { this.v = 1; } me(): N { return this; } }
      export function f(): number { return new N().me().v; }`;
    const result = await compile(source);
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(result.success).toBe(true);
  });

  it("does not name the dynamic value unless a field does", () => {
    const shape = (field: IrType) => {
      const fields: { name: string; type: unknown }[] = [{ name: "v", type: field }];
      fields.push({ name: "next", type: { kind: "class", shape: fields } });
      return fields;
    };
    expect(containsDynamic(shape(F64))).toBe(false);
    expect(containsDynamic(shape(irDynamic()))).toBe(true);
  });
});

describe("numbers of lists", () => {
  it("are found again among more lists than there were buckets for", () => {
    const numbers = new ValueNumbers();
    const setKey = (entry: number, middle = entry % 7, last = -1) => {
      numbers.key.length = 0;
      numbers.key.push(entry);
      numbers.key.push(middle);
      numbers.key.push(last);
    };
    for (let entry = 0; entry < 10_000; entry++) {
      setKey(entry);
      expect(numbers.find()).toBeUndefined();
      numbers.add(entry + 5);
    }
    for (let entry = 0; entry < 10_000; entry++) {
      setKey(entry);
      expect(numbers.find()).toBe(entry + 5);
    }
    setKey(10, 4);
    expect(numbers.find()).toBeUndefined();
    setKey(10, 3, 0);
    expect(numbers.find()).toBeUndefined();
  });
});

describe("types", () => {
  it("are one object for each content, and leave the caller's object as it is", () => {
    const own = { kind: "f64" } as const;
    expect(irVal(own)).toBe(irVal({ kind: "f64" }));
    expect(Object.isFrozen(own)).toBe(false);
    expect(irDynamic()).toBe(irDynamic());
    expect(irVal({ kind: "i32", boolean: true })).toBe(irBoolean);
    expect(irIntrinsicFuncRef("__box_number")).toBe(irIntrinsicFuncRef("__box_number"));
  });
});

describe("retargetCalls", () => {
  const retarget = (target: IrFuncRef) => (target === targetOf.old ? targetOf.new : undefined);

  it("changes the calls at any depth and keeps the columns right", () => {
    const fn = functionOf([call(2, "old", [0, 1]), branch([call(3, "old", [2]), call(4, "other", [0])])]);
    const after = retargetCalls(fn, retarget);
    expect(after.blocks[0]!.instrs).toEqual([
      call(2, "new", [0, 1]),
      branch([call(3, "new", [2]), call(4, "other", [0])]),
    ]);
    expect(fn.blocks[0]!.instrs[0]).toEqual(call(2, "old", [0, 1]));

    const kept = readingOf(after);
    const fresh = readFunction(after, kept.parts);
    const rowsOf = (packed: typeof kept) => {
      const rows: unknown[] = [];
      packed.forEachInstruction((instr) => {
        const operands: number[] = [];
        packed.forEachOperand(instr, (value) => operands.push(value));
        rows.push([packed.part[instr], packed.result[instr], operands]);
      });
      return rows;
    };
    expect(rowsOf(kept)).toEqual(rowsOf(fresh));
  });

  it("answers the function itself if no call has such a target", () => {
    const fn = functionOf([call(2, "other", [0])]);
    expect(retargetCalls(fn, retarget)).toBe(fn);
  });
});

describe("whether a function names the dynamic value", () => {
  const dynamicCall = { ...call(3, "g", [0]), resultType: irDynamic() } as IrInstr;
  const plainOperation = { kind: "dyn.truthy", value: v(0), result: v(3), resultType: irBoolean } as unknown as IrInstr;

  it("counts parameters and instructions inside of others", () => {
    expect(functionNamesDynamic(functionOf([branch([constant(3, 1)])]))).toBe(false);
    expect(functionNamesDynamic(functionOf([branch([dynamicCall])]))).toBe(true);
    expect(functionNamesDynamic(functionOf([], irDynamic()))).toBe(true);
  });

  it("tells an operation of the dialect from a type", () => {
    const fn = functionOf([branch([plainOperation])]);
    expect(functionNamesDynamic(fn)).toBe(false);
    expect(mentionsDynamicDialect(fn)).toBe(true);
    expect(mentionsDynamicDialect(functionOf([constant(3, 1)]))).toBe(false);
  });
});
