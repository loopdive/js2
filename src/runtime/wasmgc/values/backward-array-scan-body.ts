// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `(object, arrayKey, bitsKey, mask, otherMask) -> element`: the last element whose own field `bitsKey` has a bit of the
 * masks, of the dense array in an own data property of an ordinary object. Null where no element has one, and wherever
 * the array, an element or a mask is not that simple. It has no effect, so the caller then takes its own loop.
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { type DenseArrayTypes, denseLocals } from "./dense-array-bodies.js";
import { i32Const, localGet as get, localSet as set, localTee as tee } from "./emit-idioms.js";
import { fullArray, type ObjectOperands, orNull, ownField, ownFieldLocals } from "./one-step-access-bodies.js";

const eqz: NeutralInstr = { op: "i32.eqz" };
const leave = (depth: number): NeutralInstr => ({ op: "br_if", depth });

export function buildBackwardArrayScan(
  d: ObjectOperands,
  arrays: DenseArrayTypes,
  fieldRead: FuncHandle,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const [bitsKey, mask, otherMask] = [2, 3, 4];
  const field = ownFieldLocals(d);
  const value = otherMask + 1;
  const { at, locals } = denseLocals(arrays, value + field.length);
  const [remaining, element] = [at.elements + 1, at.elements + 2];
  /** The integer in the local `value`. Any other value leaves the scan `depth` blocks further out. */
  const integer = (depth: number): NeutralInstr[] => [
    get(value),
    { op: "object.is", type: SMALL_INTEGER },
    eqz,
    leave(depth),
    get(value),
    { op: "object.as", type: SMALL_INTEGER },
    { op: "integer.unbox" },
  ];
  return {
    locals: [
      ...field,
      ...locals,
      { name: "remaining", type: { kind: "i32" } },
      { name: "element", type: { kind: "externref" } },
    ],
    body: orNull([
      ...ownField(d, value),
      ...fullArray(arrays, [get(value)], at, remaining),
      get(otherMask),
      { op: "value.to_object" },
      tee(value),
      { op: "object.is_null" },
      eqz,
      { op: "if", blockType: { kind: "empty" }, then: [...integer(1), get(mask), { op: "i32.or" }, set(mask)] },
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          get(remaining),
          eqz,
          leave(1),
          get(at.elements),
          get(remaining),
          i32Const(1),
          { op: "i32.sub" },
          tee(remaining),
          { op: "sequence.get", type: arrays.elementsTypeIdx },
          tee(element),
          get(bitsKey),
          { op: "call", funcIdx: fieldRead },
          { op: "value.to_object" },
          set(value),
          ...integer(1),
          get(mask),
          { op: "i32.and" },
          eqz,
          leave(0),
          get(element),
          { op: "return" },
        ],
      },
      { op: "value.null" },
    ]),
  };
}
