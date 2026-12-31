// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9680) What a loop that calls nothing asks of a typed array it holds: once its length and its elements, then an element
 * at a time. A `Uint8Array` over all bytes of a buffer, as nearly every one is, is held as those bytes: an access then
 * asks for no element kind, offset or window.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { TYPED_ARRAY_ELEMENTS } from "../../contracts/realm-buffer-family.js";
import {
  f64Const as f64,
  i32Const as i32,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  objectAs,
  objectIs,
} from "./emit-idioms.js";
import {
  carrierLocal,
  carrierOf,
  type Definition,
  type RealmBufferOperands,
  slotOf,
  UINT8,
  viewOutOfBounds,
} from "./realm-buffer-bodies.js";
import { whereViewsImmutable } from "./realm-immutable-buffer-bodies.js";
import {
  BITS,
  type ElementLocals,
  isInWindow,
  readElement,
  type RealmTypedArrayOperands,
  START,
  unlessNumbers,
  unlessValidPlace,
  writeElement,
} from "./realm-typed-array-bodies.js";

export interface HeldLengthOperands extends RealmTypedArrayOperands {
  /** {@link buildTypedArrayReadLengthDefinition}. */
  readonly readLength: FuncHandle;
}

/**
 * `js.object.typed-array-held-length(object) -> length: i32`: what
 * `js.object.typed-array-read-length` answers, or -1 where that is NaN, and for BigInts, a window out of bounds and
 * elements that may not change. A loop that calls nothing keeps such an array: its buffer, its window and its
 * length stay as they are.
 */
export function buildHeldLengthDefinition(d: HeldLengthOperands): Definition {
  const [length, view] = [1, 2];
  const none: NeutralInstr[] = [i32(-1), { op: "return" }];
  return {
    locals: [{ name: "length", type: { kind: "f64" } }, carrierLocal(d, "view")],
    body: [
      get(0),
      { op: "call", funcIdx: d.readLength },
      tee(length),
      get(length),
      { op: "f64.ne" },
      ifEmpty(none),
      ...carrierOf(d, 0),
      set(view),
      ...unlessNumbers(d, view, i32(-1)),
      ...whereViewsImmutable(d, [get(view)], none),
      // A length of 0 is also the answer for a window out of bounds.
      ...viewOutOfBounds(d, [get(view)]),
      ifEmpty(none),
      get(length),
      { op: "i32.trunc_sat_f64_s" },
    ],
  };
}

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
      i32(TYPED_ARRAY_ELEMENTS.indexOf("Uint8")),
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
  objectAs(d.bytesTypeIdx),
];

/** `access` where the held elements are bytes that have one at the i32 index, `none` where they have none. */
const whereBytes = (d: RealmBufferOperands, access: NeutralInstr[], none: NeutralInstr[]): NeutralInstr => {
  const isPlace: NeutralInstr[] = [get(1), ...bytesOf(d), { op: "sequence.length" }, { op: "i32.lt_u" }];
  return ifEmpty([...isPlace, ifEmpty([...access, { op: "return" }]), ...none, { op: "return" }]);
};
const areBytes = (d: RealmBufferOperands): NeutralInstr[] => [
  get(0),
  { op: "value.to_object" },
  objectIs(d.bytesTypeIdx),
];

/** The Number at the index of held bytes, NaN where there is none. Any other held elements get past it. */
const readHeldByte = (d: RealmBufferOperands): NeutralInstr[] => [
  ...areBytes(d),
  whereBytes(
    d,
    [...bytesOf(d), get(1), { op: "sequence.get_unsigned", type: d.bytesTypeIdx }, { op: "f64.convert_i32_u" }],
    [f64(NaN)],
  ),
];

/** The write of the Number in the third parameter at the index of held bytes, if there is one. */
const writeHeldByte = (d: RealmBufferOperands): NeutralInstr[] => [
  ...areBytes(d),
  whereBytes(
    d,
    [...bytesOf(d), get(1), ...UINT8.encode(2), { op: "i32.wrap_i64" }, { op: "sequence.set", type: d.bytesTypeIdx }],
    [],
  ),
];

/**
 * `js.object.typed-array-held-read(elements, index: i32) -> number`: the element of what
 * `js.object.typed-array-held-elements` answered, NaN where it has none at the index.
 */
export function buildHeldReadDefinition(d: RealmTypedArrayOperands): Definition {
  const at: ElementLocals = { place: 1, view: 2, start: 3 };
  return {
    locals: [carrierLocal(d, "view"), START],
    body: [
      ...readHeldByte(d),
      ...carrierOf(d, 0),
      set(at.view),
      ...unlessValidPlace(d, at, [f64(NaN)], isInWindow),
      ...readElement(d, at),
    ],
  };
}

/** `js.object.typed-array-held-write(elements, index: i32, number)`: the write of it, if there is one. */
export function buildHeldWriteDefinition(d: RealmTypedArrayOperands): Definition {
  const at = { place: 1, number: 2, view: 3, start: 4, bits: 5 };
  return {
    locals: [carrierLocal(d, "view"), START, BITS],
    body: [
      ...writeHeldByte(d),
      ...carrierOf(d, 0),
      set(at.view),
      ...unlessValidPlace(d, at, [], isInWindow),
      ...writeElement(d, at),
    ],
  };
}
