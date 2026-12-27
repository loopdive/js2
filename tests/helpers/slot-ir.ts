// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7683, #9053) Hand-built IR functions that keep numbers in slots. Value 90 is the parameter of the function. */
import {
  asBlockId,
  asValueId,
  irVal,
  type IrBinop,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
} from "../../src/ir/index.js";
import { createTestIrFunctionIdentityFactory } from "./ir-identities.js";

const irIdentities = createTestIrFunctionIdentityFactory("slot-ir");
export const F64 = irVal({ kind: "f64" });
export const BOOL = irVal({ kind: "i32" });
export const LOOP = 0 as IrLabelId;

export const num = (id: number, value: number): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result: asValueId(id),
  resultType: F64,
});
export const read = (id: number, slotIndex = 0): IrInstr => ({
  kind: "slot.read",
  slotIndex,
  result: asValueId(id),
  resultType: F64,
});
export const write = (value: number, slotIndex = 0): IrInstr => ({
  kind: "slot.write",
  slotIndex,
  value: asValueId(value),
  result: null,
  resultType: null,
});
export const bin = (id: number, op: IrBinop, lhs: number, rhs: number): IrInstr => ({
  kind: "binary",
  op,
  lhs: asValueId(lhs),
  rhs: asValueId(rhs),
  result: asValueId(id),
  resultType: op === "f64.add" || op === "f64.sub" ? F64 : BOOL,
});
export const ifStmt = (cond: number, then: IrInstr[], otherwise: IrInstr[] = []): IrInstr => ({
  kind: "if.stmt",
  cond: asValueId(cond),
  then,
  else: otherwise,
  result: null,
  resultType: null,
});
export const jump = (mode: "break" | "continue"): IrInstr => ({
  kind: "br.label",
  label: LOOP,
  mode,
  result: null,
  resultType: null,
});
export const whileLoop = (cond: IrInstr[], condValue: number, body: IrInstr[], postCond = false): IrInstr => ({
  kind: "while.loop",
  cond,
  condValue: asValueId(condValue),
  body,
  postCond,
  loopLabel: LOOP,
  result: null,
  resultType: null,
});
export const forLoop = (cond: IrInstr[], condValue: number, body: IrInstr[], update: IrInstr[]): IrInstr => ({
  kind: "for.loop",
  cond,
  condValue: asValueId(condValue),
  body,
  update,
  loopLabel: LOOP,
  result: null,
  resultType: null,
});

/** A `try`, whose `handler` and `finallyBody` it has only where they are given. */
export const inTry = (body: IrInstr[], handler?: IrInstr[], finallyBody?: IrInstr[], payloadSlot = -1): IrInstr[] => [
  {
    kind: "try",
    body,
    ...(handler ? { catchClause: { payloadSlot, body: handler } } : {}),
    ...(finallyBody ? { finallyBody } : {}),
    result: null,
    resultType: null,
  } as IrInstr,
];
/** A loop over the values of an iterator, which the view does not model. Its own state is in the slots 1 to 3. */
export const inForOf = (body: IrInstr[]): IrInstr[] => [
  {
    kind: "forof.iter",
    iterable: asValueId(90),
    iterSlot: 1,
    resultSlot: 2,
    elementSlot: 3,
    body,
    result: null,
    resultType: null,
  } as IrInstr,
];
/** A `switch` that keeps its discriminant in `discSlot`. */
export const switchOn = (discSlot: number, body: IrInstr[]): IrInstr =>
  ({
    kind: "switch",
    disc: asValueId(90),
    discSlot,
    tests: [null],
    bodies: [body],
    breakLabel: 7 as IrLabelId,
    result: null,
    resultType: null,
  }) as IrInstr;

export function fn(instrs: IrInstr[], slotCount = 1): IrFunction {
  return {
    ...irIdentities.next("f"),
    params: [{ value: asValueId(90), type: F64, name: "n" }],
    resultTypes: [],
    slots: Array.from({ length: slotCount }, (_, index) => ({ index, name: `s${index}`, type: { kind: "f64" } })),
    blocks: [
      { id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs, terminator: { kind: "return", values: [] } },
    ],
    exported: false,
    valueCount: 100,
  } as IrFunction;
}
