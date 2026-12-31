// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9680) A `Uint8Array` over all bytes of a buffer, as nearly every one is, held by a loop as those bytes: an access
 * then asks for no element kind, offset or window.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { TYPED_ARRAY_ELEMENTS } from "../../contracts/realm-buffer-family.js";
import { f64Const, i32Const, ifEmpty, localGet as get, localSet as set } from "./emit-idioms.js";
import {
  carrierLocal,
  carrierOf,
  type Definition,
  type RealmBufferOperands,
  slotOf,
  UINT8,
} from "./realm-buffer-bodies.js";

/**
 * `js.object.typed-array-held-elements(typedArray) -> elements`: what the held accesses take for a TypedArray that
 * `js.object.typed-array-held-length` answered for: its bytes, or where they do not suffice, the array itself.
 */
export function buildHeldElementsDefinition(d: RealmBufferOperands): Definition {
  // The bytes of a shared buffer may lie in a memory with other programs.
  if (d.shared) return { locals: [], body: [get(0)] };
  const view = 1;
  const slot = (name: Parameters<typeof slotOf>[1]): NeutralInstr[] => [get(view), slotOf(d, name)];
  return {
    locals: [carrierLocal(d, "view")],
    body: [
      ...carrierOf(d, 0),
      set(view),
      ...slot("element"),
      i32Const(TYPED_ARRAY_ELEMENTS.indexOf("Uint8")),
      { op: "i32.eq" },
      // A window as long as all bytes begins at the first. One that follows its buffer has another length here.
      ...slot("byteLength"),
      ...slot("data"),
      { op: "sequence.length" },
      { op: "i32.eq" },
      { op: "i32.and" },
      ifEmpty([...slot("data"), { op: "value.from_object" }, { op: "return" }]),
      get(0),
    ],
  };
}

/** The held elements, the first parameter of an access, as bytes. */
const bytesOf = (d: RealmBufferOperands): NeutralInstr[] => [
  get(0),
  { op: "value.to_object" },
  { op: "object.as", type: d.bytesTypeIdx },
];

/** `access` where the held elements are bytes that have one at the i32 index, `none` where they have none. */
const whereBytes = (d: RealmBufferOperands, access: NeutralInstr[], none: NeutralInstr[]): NeutralInstr => {
  const isPlace: NeutralInstr[] = [get(1), ...bytesOf(d), { op: "sequence.length" }, { op: "i32.lt_u" }];
  return ifEmpty([...isPlace, ifEmpty([...access, { op: "return" }]), ...none, { op: "return" }]);
};
const areBytes = (d: RealmBufferOperands): NeutralInstr[] => [
  get(0),
  { op: "value.to_object" },
  { op: "object.is", type: d.bytesTypeIdx },
];

/** The Number at the index of held bytes, NaN where there is none. Any other held elements get past it. */
export const readHeldByte = (d: RealmBufferOperands): NeutralInstr[] => [
  ...areBytes(d),
  whereBytes(
    d,
    [...bytesOf(d), get(1), { op: "sequence.get_unsigned", type: d.bytesTypeIdx }, { op: "f64.convert_i32_u" }],
    [f64Const(Number.NaN)],
  ),
];

/** The write of the Number in the third parameter at the index of held bytes, if there is one. */
export const writeHeldByte = (d: RealmBufferOperands): NeutralInstr[] => [
  ...areBytes(d),
  whereBytes(
    d,
    [...bytesOf(d), get(1), ...UINT8.encode(2), { op: "i32.wrap_i64" }, { op: "sequence.set", type: d.bytesTypeIdx }],
    [],
  ),
];
