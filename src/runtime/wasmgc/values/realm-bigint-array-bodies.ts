// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8653) The elements of the realm's BigInt64Array and BigUint64Array (§23.2, [[ContentType]] BigInt), beside the
 * Number elements (`realm-typed-array-bodies.ts`): the 64 bits of a realm BigInt carrier. A realm that holds these
 * arrays reads and writes an element through these bodies, which leave a Number element to the Number bodies; the
 * carrier's `value` is its low 64 bits whatever its size, which is ToBigInt64 and ToBigUint64 (§7.1.15-16) of it.
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { BIGINT_ARRAY_ELEMENTS, ELEMENT_SIZE, TYPED_ARRAY_ELEMENTS } from "../../contracts/realm-buffer-family.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { boxBigIntInstrs, boxUnsignedBigIntInstrs } from "./bigint-primitive-bodies.js";
import { i32Const as i32, i32If, ifEmpty, localGet as get, localSet as set } from "./emit-idioms.js";
import {
  bySelector,
  carrierLocal,
  carrierOf,
  readBits,
  slotOf,
  writeBits,
  type CarrierOperands,
  type Definition,
} from "./realm-buffer-bodies.js";
import { elementStart, isValidIndex, type RealmTypedArrayOperands } from "./realm-typed-array-bodies.js";

export interface RealmBigIntArrayOperands extends RealmTypedArrayOperands {
  readonly bigints: BigIntCarrierTypes;
  /** The low 64 bits of a BigInt carrier. */
  readonly lowBits: FuncHandle;
  readonly unboxNumber: FuncHandle;
  /** `js.object.typed-array-set`. */
  readonly numberSet: FuncHandle;
}

const SIZE = ELEMENT_SIZE.BigInt64;
const LITTLE_ENDIAN = [i32(1)];

/** Whether (an i32) the [[ContentType]] of the TypedArray carrier `view` pushes is BigInt. */
const holdsBigInts = (d: CarrierOperands, view: NeutralInstr[]): NeutralInstr[] => [
  ...view,
  slotOf(d, "element"),
  i32(TYPED_ARRAY_ELEMENTS.length),
  { op: "i32.ge_u" },
];

/** Whether (an i32) the value in the local `value` is of the [[ContentType]] of the TypedArray in the local `array`. */
export const isOfContentType = (
  d: CarrierOperands,
  tests: { readonly isNumber: FuncHandle; readonly isBigInt: FuncHandle },
  array: number,
  value: number,
): NeutralInstr[] => [
  ...holdsBigInts(d, carrierOf(d, array)),
  i32If([get(value), { op: "call", funcIdx: tests.isBigInt }], [get(value), { op: "call", funcIdx: tests.isNumber }]),
];

/**
 * `then`, and the function's return, where the TypedArray in the local 0 holds BigInts; `then` runs with the first
 * byte's position of the element at the f64 local 1 in `start`, behind `invalid` and the return where that is no valid
 * index.
 */
function atBigIntElement(
  d: RealmBigIntArrayOperands,
  { view, start }: { readonly view: number; readonly start: number },
  invalid: NeutralInstr[],
  then: NeutralInstr[],
): NeutralInstr[] {
  const index = 1;
  return [
    ...carrierOf(d, 0),
    set(view),
    ...holdsBigInts(d, [get(view)]),
    ifEmpty([
      ...isValidIndex(d, [get(view)], index),
      { op: "i32.eqz" },
      ifEmpty([...invalid, { op: "return" }]),
      ...elementStart(d, [get(view)], index, SIZE),
      set(start),
      ...then,
      { op: "return" },
    ]),
  ];
}

/** The locals of an access to a BigInt element, from the local index `first`. */
const bigIntAccess = (d: CarrierOperands, first: number) => ({
  view: first,
  start: first + 1,
  bits: first + 2,
  locals: [
    carrierLocal(d, "bigintView"),
    { name: "bigintStart", type: { kind: "i32" } },
    { name: "bits", type: { kind: "i64" } },
  ] satisfies LocalDef[],
});

/** `(typedArray, index) -> value`: `numberGet`, the same read of a Number element, behind that of a BigInt element. */
export function buildElementGetDefinition(d: RealmBigIntArrayOperands, numberGet: Definition): Definition {
  const access = bigIntAccess(d, 2 + numberGet.locals.length);
  const { view, start, bits } = access;
  return {
    locals: [...numberGet.locals, ...access.locals],
    body: [
      ...atBigIntElement(d, access, d.undefinedValue, [
        ...readBits(d, view, start, SIZE, LITTLE_ENDIAN),
        set(bits),
        ...bySelector(
          [get(view), slotOf(d, "element"), i32(TYPED_ARRAY_ELEMENTS.length), { op: "i32.sub" }],
          { kind: "val", type: { kind: "externref" } },
          BIGINT_ARRAY_ELEMENTS,
          (element) =>
            element === "BigInt64" ? boxBigIntInstrs(d.bigints.narrow, bits) : boxUnsignedBigIntInstrs(d.bigints, bits),
        ),
      ]),
      ...numberGet.body,
    ],
  };
}

/**
 * `js.object.typed-array-set-converted(typedArray, index, value)`: TypedArraySetElement (§10.4.5.16) of a `value`
 * already converted by the TypedArray's [[ContentType]], a Number or a BigInt carrier.
 */
export function buildConvertedElementSetDefinition(d: RealmBigIntArrayOperands): Definition {
  const value = 2;
  const access = bigIntAccess(d, 3);
  const { view, start, bits } = access;
  return {
    locals: access.locals,
    body: [
      ...atBigIntElement(
        d,
        access,
        [],
        [
          get(value),
          { op: "call", funcIdx: d.lowBits },
          set(bits),
          ...writeBits(d, view, start, SIZE, bits, LITTLE_ENDIAN),
        ],
      ),
      get(0),
      get(1),
      get(value),
      { op: "call", funcIdx: d.unboxNumber },
      { op: "call", funcIdx: d.numberSet },
    ],
  };
}
