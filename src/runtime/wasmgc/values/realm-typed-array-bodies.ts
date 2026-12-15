// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7978) The bodies of the realm's TypedArray constructors (§23.2): a TypedArray is the buffer family's carrier
 * (`realm-buffer-bodies.ts`) with the `typedArray` brand and its element type in {@link BUFFER_FIELD}`.element`, a
 * view of a whole number of elements on its ArrayBuffer. Its elements are its window's bytes in little-endian order,
 * the order every host this compiler targets uses (§25.1.3.10 step 7 leaves it to the implementation).
 *
 * The caller has run every step that can call the program (ToIndex's ToNumber, an element's ToNumber, the source's
 * reads); these bodies own the steps on the slots and throw the RangeErrors of a length or window the buffer cannot
 * hold.
 */
import type { BlockType, Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { REALM_BRAND, TYPED_ARRAY_ELEMENTS } from "../../contracts/native-realm-catalog.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import {
  BUFFER_FIELD,
  MAX_BYTE_LENGTH,
  allocate,
  arrayBufferOf,
  byElement,
  carrierLocal,
  carrierOf,
  elementCount,
  elementSize,
  field,
  readBits,
  writeBits,
  type ElementLayout,
  type RealmBufferOperands,
} from "./realm-buffer-bodies.js";

type Definition = { locals: LocalDef[]; body: Instr[] };

/** The messages these bodies throw: V8's, without the numbers V8 splices in. */
export const REALM_TYPED_ARRAY_LITERALS = Object.freeze({
  length: "Invalid typed array length",
  offsetAlignment: "Start offset of the typed array should be a multiple of its element size",
  lengthAlignment: "Byte length of the typed array should be a multiple of its element size",
  offset: "Start offset is outside the bounds of the buffer",
} as const);

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });
const f64 = (value: number): Instr => ({ op: "f64.const", value });
const empty = { kind: "empty" } as const;
const value = (type: ValType): BlockType => ({ kind: "val", type });
const I32: ValType = { kind: "i32" };
const LITTLE_ENDIAN = [i32(1)];

/** One arm per TypedArray element type, chosen by the selector `selector` pushes. */
const byTypedElement = (selector: Instr[], blockType: BlockType) =>
  byElement(selector, blockType, TYPED_ARRAY_ELEMENTS);

/** The RangeError `message` where the i32 or f64 the instructions `test` push is not zero. */
const rangeErrorIf = (d: RealmBufferOperands, test: Instr[], message: string): Instr[] => [
  ...test,
  { op: "if", blockType: empty, then: d.throwRangeError(message) },
];

/** A fresh TypedArray of `element` (the arg local) on `buffer` (an externref local) from `offset` (an i32). */
const typedArrayOn = (d: RealmBufferOperands, element: number, buffer: number, offset: Instr[], byteLength: Instr[]) =>
  allocate(
    d,
    byTypedElement(
      [get(element)],
      value({ kind: "externref" }),
    )((_, name) => [{ op: "global.get", index: d.prototypes.typedArrays[name] }]),
    REALM_BRAND.typedArray,
    [...carrierOf(d, buffer), field(d, BUFFER_FIELD.data), get(buffer), ...offset, ...byteLength],
    [get(element)],
  );

/**
 * `js.object.create-typed-array(length, element) -> typedArray`: AllocateTypedArray with a length (§23.2.5.1.1), on a
 * fresh zero-filled ArrayBuffer of its byte length, the RangeError past the realm's longest buffer.
 */
export function buildTypedArrayCreateDefinition(d: RealmBufferOperands): Definition {
  const [length, element, byteLength, buffer] = [0, 1, 2, 3];
  return {
    locals: [
      { name: "byteLength", type: I32 },
      { name: "buffer", type: { kind: "externref" } },
    ],
    body: [
      ...rangeErrorIf(
        d,
        [
          get(length),
          ...elementSize([get(element)]),
          { op: "f64.convert_i32_s" },
          { op: "f64.mul" },
          f64(MAX_BYTE_LENGTH),
          { op: "f64.gt" },
        ],
        REALM_TYPED_ARRAY_LITERALS.length,
      ),
      get(length),
      { op: "i32.trunc_sat_f64_s" },
      ...elementSize([get(element)]),
      { op: "i32.mul" },
      set(byteLength),
      ...arrayBufferOf(d, [get(byteLength)]),
      set(buffer),
      ...typedArrayOn(d, element, buffer, [i32(0)], [get(byteLength)]),
    ],
  };
}

/**
 * `js.object.create-typed-array-view(buffer, byteOffset, element) -> typedArray`: InitializeTypedArrayFromArrayBuffer
 * (§23.2.5.1.3) to step 7, the RangeError where the index `byteOffset` is not a multiple of the element size. Its
 * window is empty until `js.object.typed-array-length` sets it, once the length is converted.
 */
export function buildTypedArrayViewDefinition(d: RealmBufferOperands): Definition {
  const [buffer, offset, element] = [0, 1, 2];
  const size = (): Instr[] => [...elementSize([get(element)]), { op: "f64.convert_i32_s" }];
  return {
    locals: [],
    body: [
      ...rangeErrorIf(
        d,
        [
          get(offset),
          get(offset),
          ...size(),
          { op: "f64.div" },
          { op: "f64.floor" },
          ...size(),
          { op: "f64.mul" },
          { op: "f64.ne" },
        ],
        REALM_TYPED_ARRAY_LITERALS.offsetAlignment,
      ),
      ...typedArrayOn(d, element, buffer, [get(offset), { op: "i32.trunc_sat_f64_s" }], [i32(0)]),
    ],
  };
}

/**
 * `js.object.typed-array-length(view, length)`: the window of the fresh view (§23.2.5.1.3 steps 10-13), to its
 * buffer's end where `length` is NaN (absent), else of `length` elements, each a RangeError past the buffer.
 */
export function buildTypedArrayLengthDefinition(d: RealmBufferOperands): Definition {
  const [length, view, bufferLength, offset, size] = [1, 2, 3, 4, 5];
  const asF64 = (local: number): Instr[] => [get(local), { op: "f64.convert_i32_u" }];
  return {
    locals: [
      carrierLocal(d, "view"),
      { name: "bufferLength", type: I32 },
      { name: "offset", type: I32 },
      { name: "size", type: I32 },
    ],
    body: [
      ...carrierOf(d, 0),
      set(view),
      ...carrierOf(d, 0),
      field(d, BUFFER_FIELD.buffer),
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: d.bufferTypeIdx },
      field(d, BUFFER_FIELD.byteLength),
      set(bufferLength),
      get(view),
      field(d, BUFFER_FIELD.byteOffset),
      set(offset),
      ...elementSize([get(view), field(d, BUFFER_FIELD.element)]),
      set(size),
      get(view),
      get(length),
      get(length),
      { op: "f64.ne" },
      {
        op: "if",
        blockType: value(I32),
        then: [
          ...rangeErrorIf(
            d,
            [get(bufferLength), get(size), { op: "i32.rem_u" }],
            REALM_TYPED_ARRAY_LITERALS.lengthAlignment,
          ),
          ...rangeErrorIf(d, [get(offset), get(bufferLength), { op: "i32.gt_u" }], REALM_TYPED_ARRAY_LITERALS.offset),
          get(bufferLength),
          get(offset),
          { op: "i32.sub" },
        ],
        else: [
          ...rangeErrorIf(
            d,
            [
              ...asF64(offset),
              get(length),
              ...asF64(size),
              { op: "f64.mul" },
              { op: "f64.add" },
              ...asF64(bufferLength),
              { op: "f64.gt" },
            ],
            REALM_TYPED_ARRAY_LITERALS.length,
          ),
          get(length),
          { op: "i32.trunc_sat_f64_s" },
          get(size),
          { op: "i32.mul" },
        ],
      },
      { op: "struct.set", typeIdx: d.bufferTypeIdx, fieldIdx: BUFFER_FIELD.byteLength },
    ],
  };
}

/**
 * The element at the in-range i32 index in the local `index` of the TypedArray in the carrier local `view`: `arm` is
 * given the element's layout once the first byte's position in the byte array is in the i32 local `start`.
 */
function atElement(
  d: RealmBufferOperands,
  view: number,
  index: number,
  start: number,
  blockType: BlockType,
  arm: (layout: ElementLayout) => Instr[],
): Instr[] {
  return byTypedElement(
    [get(view), field(d, BUFFER_FIELD.element)],
    blockType,
  )((layout) => [
    get(view),
    field(d, BUFFER_FIELD.byteOffset),
    get(index),
    i32(layout.size),
    { op: "i32.mul" },
    { op: "i32.add" },
    set(start),
    ...arm(layout),
  ]);
}

/** Whether (an i32) the f64 local `index` is an integer below the element count of the carrier local `view`. */
const validIndex = (d: RealmBufferOperands, view: number, index: number): Instr[] => [
  get(index),
  ...elementCount(d, view),
  { op: "f64.convert_i32_u" },
  { op: "f64.lt" },
  get(index),
  { op: "f64.trunc" },
  get(index),
  { op: "f64.eq" },
  { op: "i32.and" },
];

/**
 * `(typedArray, index) -> value`: TypedArrayGetElement (§10.4.5.15) of the realm TypedArray `typedArray` at the f64
 * `index`, a non-negative integer: the boxed Number of its element, `undefined` past its length.
 */
export function buildTypedArrayGetDefinition(d: RealmBufferOperands): Definition {
  const [index, view, at, start] = [1, 2, 3, 4];
  return {
    locals: [carrierLocal(d, "view"), { name: "at", type: I32 }, { name: "start", type: I32 }],
    body: [
      ...carrierOf(d, 0),
      set(view),
      ...validIndex(d, view, index),
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: [...d.undefinedValue, { op: "return" }] },
      get(index),
      { op: "i32.trunc_sat_f64_u" },
      set(at),
      ...atElement(d, view, at, start, value({ kind: "f64" }), ({ size, decode }) => [
        ...readBits(d, view, start, size, LITTLE_ENDIAN),
        ...decode,
      ]),
      { op: "call", funcIdx: d.boxNumber },
    ],
  };
}

/**
 * `js.object.typed-array-set(typedArray, index, number)`: TypedArraySetElement (§10.4.5.16) of a Number already
 * converted: the element's bytes where the f64 `index` is a valid integer index, else nothing.
 */
export function buildTypedArraySetDefinition(d: RealmBufferOperands): Definition {
  const [index, number, view, at, start, bits] = [1, 2, 3, 4, 5, 6];
  return {
    locals: [
      carrierLocal(d, "view"),
      { name: "at", type: I32 },
      { name: "start", type: I32 },
      { name: "bits", type: { kind: "i64" } },
    ],
    body: [
      ...carrierOf(d, 0),
      set(view),
      ...validIndex(d, view, index),
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: [{ op: "return" }] },
      get(index),
      { op: "i32.trunc_sat_f64_u" },
      set(at),
      ...atElement(d, view, at, start, empty, ({ size, encode }) => [
        ...encode(number),
        set(bits),
        ...writeBits(d, view, start, size, bits, LITTLE_ENDIAN),
      ]),
    ],
  };
}

/**
 * `(receiver, key) -> index`: the f64 array index `key` names where `receiver` is a realm TypedArray, else -1. The
 * integer-indexed [[Get]] and [[Set]] (§10.4.5.4-5) of `js.object.get` and `js.object.set` ask it first.
 */
export function buildTypedArrayIndexDefinition(d: RealmBufferOperands): Definition {
  const miss = [f64(-1), { op: "return" }] satisfies Instr[];
  return {
    locals: [],
    body: [
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.test", typeIdx: d.bufferTypeIdx },
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: miss },
      ...carrierOf(d, 0),
      field(d, OBJECT_FIELD.flags),
      i32(REALM_BRAND.typedArray),
      { op: "i32.and" },
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: miss },
      get(1),
      { op: "call", funcIdx: d.arrayIndex },
      { op: "f64.convert_i64_s" },
    ],
  };
}
