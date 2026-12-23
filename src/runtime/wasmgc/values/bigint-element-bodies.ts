// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8734) A BigInt element of a buffer (`BIGINT_ELEMENTS`) between its 64 raw bits and the canonical carrier: the
 * BigInt conversions of RawBytesToNumeric and NumericToRawBytes (§25.1.3.14, §25.1.3.16), and the DataView accessors
 * over them. The bytes themselves are `realm-buffer-bodies.ts`'s, as for the Number elements.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { ELEMENT_SIZE } from "../../contracts/realm-buffer-family.js";
import { buildReadBigIntCarrierBody, type BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { boxBigIntInstrs } from "./bigint-primitive-bodies.js";
import { i32Const, i64Const, localGet, localSet } from "./emit-idioms.js";
import {
  carrierLocal,
  readBits,
  viewWindow,
  writeBits,
  type Definition,
  type RealmBufferOperands,
} from "./realm-buffer-bodies.js";

/** The bytes of a BigInt element, of either type. */
export const BIGINT_ELEMENT_SIZE = ELEMENT_SIZE.BigInt64;

/**
 * The carrier (an externref) of the 64 bits in the i64 local `bits`, for the element type `element` pushes (0 is
 * signed): the narrow one but for an unsigned value of 2^63 or more, whose two limbs are the bits.
 */
export function carrierOfBits(types: BigIntCarrierTypes, bits: number, element: NeutralInstr[]): NeutralInstr[] {
  return [
    ...element,
    { op: "i32.eqz" },
    localGet(bits),
    i64Const(0n),
    { op: "i64.ge_s" },
    { op: "i32.or" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: boxBigIntInstrs(types.narrow, bits),
      else: [
        localGet(bits),
        i32Const(1),
        localGet(bits),
        { op: "i32.wrap_i64" },
        localGet(bits),
        i64Const(32n),
        { op: "i64.shr_u" },
        { op: "i32.wrap_i64" },
        { op: "sequence.new_fixed", type: types.limbs, length: 2 },
        { op: "record.new", type: types.wide },
        { op: "value.from_object" },
      ],
    },
  ];
}

const viewLocals = (d: RealmBufferOperands): LocalDef[] => [
  carrierLocal(d, "view"),
  { name: "start", type: { kind: "i32" } },
  { name: "bits", type: { kind: "i64" } },
];

/** `js.object.data-view-get-bigint(view, index, littleEndian, element) -> BigInt`: `data-view-get` of a BigInt element. */
export function buildDataViewGetBigIntDefinition(d: RealmBufferOperands, types: BigIntCarrierTypes): Definition {
  const [index, little, element, view, start, bits] = [1, 2, 3, 4, 5, 6];
  return {
    locals: viewLocals(d),
    body: [
      ...viewWindow(d, index, BIGINT_ELEMENT_SIZE, view, start),
      ...readBits(d, view, start, BIGINT_ELEMENT_SIZE, [localGet(little)]),
      localSet(bits),
      ...carrierOfBits(types, bits, [localGet(element)]),
    ],
  };
}

/**
 * `js.object.data-view-set-bigint(view, index, bigint, littleEndian, element)`: `data-view-set` of a BigInt element.
 * ToBigInt64 and ToBigUint64 (§7.1.15-16) have the same bits, the carrier's low 64.
 */
export function buildDataViewSetBigIntDefinition(d: RealmBufferOperands, types: BigIntCarrierTypes): Definition {
  const [index, bigint, little, view, start, bits] = [1, 2, 3, 5, 6, 7];
  return {
    locals: viewLocals(d),
    body: [
      ...viewWindow(d, index, BIGINT_ELEMENT_SIZE, view, start),
      ...buildReadBigIntCarrierBody(types.narrow, bigint),
      localSet(bits),
      ...writeBits(d, view, start, BIGINT_ELEMENT_SIZE, bits, [localGet(little)]),
    ],
  };
}
