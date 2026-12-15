// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7932) The bodies of the realm's buffer family (§25.1, §25.3). An ArrayBuffer, a DataView and (#7978) a TypedArray
 * are one carrier, an ordinary object with five more fields ({@link BUFFER_FIELD}): the bytes, the viewed ArrayBuffer
 * (null for an ArrayBuffer itself), the view's window on the bytes and a TypedArray's element type. No buffer is
 * detached or resized on this path, so a view shares its buffer's byte array for its lifetime. The brand in the
 * object's flags tells the three apart. A TypedArray's own bodies are `realm-typed-array-bodies.ts`.
 *
 * The caller has run every step that can call the program (ToNumber, ToBoolean, RequireInternalSlot of a method's
 * receiver); these bodies own the steps on the slots, and throw the RangeErrors of ToIndex and of a window past its
 * buffer.
 */
import type { BlockType, FuncHandle, Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import {
  DATA_VIEW_ELEMENTS,
  REALM_BRAND,
  TYPED_ARRAY_ELEMENTS,
  type DataViewElement,
  type TypedArrayElement,
} from "../../contracts/native-realm-catalog.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { asOrdinaryObject } from "./ordinary-object-descriptor-common.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY, ordinaryObjectStorageFields } from "./ordinary-object-storage-bodies.js";

type Definition = { locals: LocalDef[]; body: Instr[] };

/** The carrier's fields after the ordinary object's. */
export const BUFFER_FIELD = Object.freeze({
  data: OBJECT_FIELD.nextSeq + 1,
  buffer: OBJECT_FIELD.nextSeq + 2,
  byteOffset: OBJECT_FIELD.nextSeq + 3,
  byteLength: OBJECT_FIELD.nextSeq + 4,
  /** (#7978) A TypedArray's element type, its position in `TYPED_ARRAY_ELEMENTS`; 0 for the other two. */
  element: OBJECT_FIELD.nextSeq + 5,
} as const);

/**
 * The messages these bodies throw, which the realm's literal plan reserves where it holds the family: V8's, but for
 * `index` and `receiver`, whose V8 text names the argument or the method.
 */
export const REALM_BUFFER_LITERALS = Object.freeze({
  index: "Invalid index",
  allocation: "Array buffer allocation failed",
  viewOffset: "Start offset is outside the bounds of the buffer",
  viewLength: "Invalid DataView length",
  access: "Offset is outside the bounds of the DataView",
  receiver: "Receiver is not a buffer of the getter's kind",
} as const);

/** The longest byte array the realm allocates: a longer one is the allocation's RangeError (§6.2.9.1 step 2). */
export const MAX_BYTE_LENGTH = 2 ** 30 - 1;
/** ToIndex's upper bound, 2^53 - 1 (§7.1.22). */
const MAX_INDEX = Number.MAX_SAFE_INTEGER;

/** (#7978) The global holding each TypedArray constructor's prototype, by element type. */
export type TypedArrayPrototypes = Readonly<Record<TypedArrayElement, number>>;

export interface RealmBufferOperands {
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: number;
  /** The carrier and its byte array. */
  readonly bufferTypeIdx: number;
  readonly bytesTypeIdx: number;
  /** The realm's initializer, and the global holding each constructor's prototype once it has run. */
  readonly initializer: FuncHandle;
  readonly prototypes: {
    readonly arrayBuffer: number;
    readonly dataView: number;
    readonly typedArrays: TypedArrayPrototypes;
  };
  readonly boxNumber: FuncHandle;
  /** (#7978) The realm's `undefined`, and the kernel's index of an array index key `(key) -> i64`, -1 for another. */
  readonly undefinedValue: Instr[];
  readonly arrayIndex: FuncHandle;
  readonly throwTypeError: (message: string) => Instr[];
  readonly throwRangeError: (message: string) => Instr[];
}

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });
const f64 = (value: number): Instr => ({ op: "f64.const", value });
const empty = { kind: "empty" } as const;
const value = (type: ValType): BlockType => ({ kind: "val", type });
const I64: ValType = { kind: "i64" };

/** The carrier the externref in `local` is, as a non-null reference. */
export const carrierOf = (d: RealmBufferOperands, local: number): Instr[] => [
  get(local),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: d.bufferTypeIdx },
];
export const field = (d: RealmBufferOperands, fieldIdx: number): Instr => ({
  op: "struct.get",
  typeIdx: d.bufferTypeIdx,
  fieldIdx,
});
export const carrierLocal = (d: RealmBufferOperands, name: string): LocalDef => ({
  name,
  type: { kind: "ref_null", typeIdx: d.bufferTypeIdx },
});
/** The RangeError `message` where the f64 `local` exceeds the i32 `limit` pushes. */
export const rangeErrorAbove = (d: RealmBufferOperands, local: number, limit: Instr[], message: string): Instr[] => [
  get(local),
  ...limit,
  { op: "f64.convert_i32_s" },
  { op: "f64.gt" },
  { op: "if", blockType: empty, then: d.throwRangeError(message) },
];

/**
 * A fresh carrier with `brand` on the prototype `prototype` pushes: its storage fields, then the four window slots
 * `slots` pushes in {@link BUFFER_FIELD} order and the element type `element` pushes.
 */
export function allocate(
  d: RealmBufferOperands,
  prototype: Instr[],
  brand: number,
  slots: Instr[],
  element: Instr[] = [i32(0)],
): Instr[] {
  return [
    { op: "call", funcIdx: d.initializer },
    ...prototype,
    ...asOrdinaryObject(d.objectTypeIdx),
    ...ordinaryObjectStorageFields(d.mapTypeIdx, NATIVE_OBJECT_INITIAL_CAPACITY, brand),
    ...slots,
    ...element,
    { op: "struct.new", typeIdx: d.bufferTypeIdx },
    { op: "extern.convert_any" },
  ];
}

/** `js.object.to-index(number) -> index`: ToIndex of a Number (§7.1.22), +0 for NaN and -0. */
export function buildToIndexDefinition(d: RealmBufferOperands): Definition {
  return {
    locals: [],
    body: [
      get(0),
      get(0),
      { op: "f64.ne" },
      { op: "if", blockType: empty, then: [f64(0), { op: "return" }] },
      get(0),
      { op: "f64.trunc" },
      set(0),
      get(0),
      f64(0),
      { op: "f64.lt" },
      get(0),
      f64(MAX_INDEX),
      { op: "f64.gt" },
      { op: "i32.or" },
      { op: "if", blockType: empty, then: d.throwRangeError(REALM_BUFFER_LITERALS.index) },
      get(0),
      f64(0),
      { op: "f64.add" },
    ],
  };
}

/** A fresh, zero-filled ArrayBuffer of the i32 byte length `byteLength` pushes, which it pushes twice. */
export const arrayBufferOf = (d: RealmBufferOperands, byteLength: Instr[]): Instr[] =>
  allocate(d, [{ op: "global.get", index: d.prototypes.arrayBuffer }], REALM_BRAND.arrayBuffer, [
    ...byteLength,
    { op: "array.new_default", typeIdx: d.bytesTypeIdx },
    { op: "ref.null.extern" },
    i32(0),
    ...byteLength,
  ]);

/** `js.object.create-array-buffer(byteLength) -> buffer`: AllocateArrayBuffer of an index (§25.1.3.1), zero-filled. */
export function buildArrayBufferCreateDefinition(d: RealmBufferOperands): Definition {
  return {
    locals: [],
    body: [
      ...rangeErrorAbove(d, 0, [i32(MAX_BYTE_LENGTH)], REALM_BUFFER_LITERALS.allocation),
      ...arrayBufferOf(d, [get(0), { op: "i32.trunc_sat_f64_s" }]),
    ],
  };
}

/**
 * `js.object.create-data-view(buffer, byteOffset) -> view`: the view of the realm ArrayBuffer `buffer` from the index
 * `byteOffset` to its end (§25.3.2.1 steps 5-8), the RangeError where the offset is past the buffer.
 */
export function buildDataViewCreateDefinition(d: RealmBufferOperands): Definition {
  const buffer = 2;
  const byteLength = [get(buffer), field(d, BUFFER_FIELD.byteLength)];
  return {
    locals: [carrierLocal(d, "buffer")],
    body: [
      ...carrierOf(d, 0),
      set(buffer),
      ...rangeErrorAbove(d, 1, byteLength, REALM_BUFFER_LITERALS.viewOffset),
      ...allocate(d, [{ op: "global.get", index: d.prototypes.dataView }], REALM_BRAND.dataView, [
        get(buffer),
        field(d, BUFFER_FIELD.data),
        get(0),
        get(1),
        { op: "i32.trunc_sat_f64_s" },
        ...byteLength,
        get(1),
        { op: "i32.trunc_sat_f64_s" },
        { op: "i32.sub" },
      ]),
    ],
  };
}

/**
 * `js.object.data-view-length(view, byteLength)`: narrows the fresh view to the index `byteLength`, the RangeError
 * where it ends past the buffer (§25.3.2.1 step 8.b-c).
 */
export function buildDataViewLengthDefinition(d: RealmBufferOperands): Definition {
  const view = 2;
  return {
    locals: [carrierLocal(d, "view")],
    body: [
      ...carrierOf(d, 0),
      set(view),
      ...rangeErrorAbove(d, 1, [get(view), field(d, BUFFER_FIELD.byteLength)], REALM_BUFFER_LITERALS.viewLength),
      get(view),
      get(1),
      { op: "i32.trunc_sat_f64_s" },
      { op: "struct.set", typeIdx: d.bufferTypeIdx, fieldIdx: BUFFER_FIELD.byteLength },
    ],
  };
}

/** How an element type's bytes are a Number: its size, and the conversion between its raw bits and the f64. */
export interface ElementLayout {
  readonly size: 1 | 2 | 4 | 8;
  /** The f64 of the zero-extended raw bits (an i64) on the stack. */
  readonly decode: Instr[];
  /** The raw bits (an i64, any bits above the element's ignored) of the f64 in the local `number`. */
  readonly encode: (number: number) => Instr[];
}

/**
 * The integer `number` modulo 2^64 as an i64, whose low bits are ToInt8 … ToUint32 of it (§7.1.6-11): truncation
 * where it fits an i64, +0 for NaN and the infinities, and above 2^63 the remainder by 2^32, exact there.
 */
function modularBits(number: number): Instr[] {
  return [
    get(number),
    { op: "f64.abs" },
    f64(2 ** 63),
    { op: "f64.lt" },
    {
      op: "if",
      blockType: value(I64),
      then: [get(number), { op: "i64.trunc_sat_f64_s" }],
      else: [
        get(number),
        get(number),
        { op: "f64.sub" },
        f64(0),
        { op: "f64.eq" },
        {
          op: "if",
          blockType: value(I64),
          then: [
            get(number),
            get(number),
            f64(2 ** 32),
            { op: "f64.div" },
            { op: "f64.trunc" },
            f64(2 ** 32),
            { op: "f64.mul" },
            { op: "f64.sub" },
            { op: "i64.trunc_sat_f64_s" },
          ],
          else: [{ op: "i64.const", value: 0n }],
        },
      ],
    },
  ];
}

function integerLayout(size: 1 | 2 | 4, signed: boolean): ElementLayout {
  const unused = BigInt(64 - 8 * size);
  return {
    size,
    decode: [
      ...(signed
        ? ([
            { op: "i64.const", value: unused },
            { op: "i64.shl" },
            { op: "i64.const", value: unused },
            { op: "i64.shr_s" },
          ] as Instr[])
        : []),
      { op: "f64.convert_i64_s" },
    ],
    encode: modularBits,
  };
}

/** (#7978) ToUint8Clamp (§7.1.11): NaN is +0, the clamp to 0..255 then the nearest integer, ties to even. */
const uint8Clamped: ElementLayout = {
  ...integerLayout(1, false),
  encode: (number) => [
    get(number),
    f64(0),
    { op: "f64.max" },
    f64(255),
    { op: "f64.min" },
    { op: "f64.nearest" },
    { op: "i64.trunc_sat_f64_s" },
  ],
};

const ELEMENT_LAYOUTS: Readonly<Record<TypedArrayElement, ElementLayout>> = {
  Int8: integerLayout(1, true),
  Uint8: integerLayout(1, false),
  Int16: integerLayout(2, true),
  Uint16: integerLayout(2, false),
  Int32: integerLayout(4, true),
  Uint32: integerLayout(4, false),
  Float32: {
    size: 4,
    decode: [{ op: "i32.wrap_i64" }, { op: "f32.reinterpret_i32" }, { op: "f64.promote_f32" }],
    encode: (number) => [
      get(number),
      { op: "f32.demote_f64" },
      { op: "i32.reinterpret_f32" },
      { op: "i64.extend_i32_u" },
    ],
  },
  Float64: {
    size: 8,
    decode: [{ op: "f64.reinterpret_i64" }],
    encode: (number) => [get(number), { op: "i64.reinterpret_f64" }],
  },
  Uint8Clamped: uint8Clamped,
};

/**
 * One arm per element type of `elements`, chosen by the selector `selector` pushes (its position in the list); the
 * arm is given the type's layout and name.
 */
export function byElement(
  selector: Instr[],
  blockType: BlockType,
  elements: readonly TypedArrayElement[] = DATA_VIEW_ELEMENTS,
) {
  return (arm: (layout: ElementLayout, element: TypedArrayElement) => Instr[]): Instr[] =>
    elements.reduceRight(
      (otherwise: Instr[], element, index): Instr[] =>
        index === elements.length - 1
          ? arm(ELEMENT_LAYOUTS[element], element)
          : [
              ...selector,
              i32(index),
              { op: "i32.eq" },
              { op: "if", blockType, then: arm(ELEMENT_LAYOUTS[element], element), else: otherwise },
            ],
      [],
    );
}

/** The element size in bytes (an i32) of the TypedArray element type `selector` pushes: Table 70's. */
export const elementSize = (selector: Instr[]): Instr[] =>
  byElement(selector, value({ kind: "i32" }), TYPED_ARRAY_ELEMENTS)((layout) => [i32(layout.size)]);

/** (#7978) [[ArrayLength]] (an i32) of the TypedArray in the carrier local `view`: its window over its element size. */
export const elementCount = (d: RealmBufferOperands, view: number): Instr[] => [
  get(view),
  field(d, BUFFER_FIELD.byteLength),
  ...elementSize([get(view), field(d, BUFFER_FIELD.element)]),
  { op: "i32.div_u" },
];

/**
 * The window of `size` bytes at the index in the f64 local `index` of the view in the externref local 0: the
 * RangeError where it ends past the view (§25.3.1.5 step 11), else the view into `view` and the window's first byte
 * in its byte array into `start`.
 */
function viewWindow(d: RealmBufferOperands, index: number, size: number, view: number, start: number): Instr[] {
  return [
    ...carrierOf(d, 0),
    set(view),
    get(index),
    f64(size),
    { op: "f64.add" },
    get(view),
    field(d, BUFFER_FIELD.byteLength),
    { op: "f64.convert_i32_s" },
    { op: "f64.gt" },
    { op: "if", blockType: empty, then: d.throwRangeError(REALM_BUFFER_LITERALS.access) },
    get(view),
    field(d, BUFFER_FIELD.byteOffset),
    get(index),
    { op: "i32.trunc_sat_f64_s" },
    { op: "i32.add" },
    set(start),
  ];
}

/** The i64 shift of byte `at` of a `size`-byte element: its position from the low end where `little` pushes 1. */
const byteShift = (at: number, size: number, little: Instr[]): Instr[] => [
  i32(8 * at),
  i32(8 * (size - 1 - at)),
  ...little,
  { op: "select" },
  { op: "i64.extend_i32_u" },
];

/**
 * The raw bits (an i64) of the `size` bytes from the index in the i32 local `start` of the carrier in the local
 * `view`'s byte array, in the order `little` pushes.
 */
export function readBits(d: RealmBufferOperands, view: number, start: number, size: number, little: Instr[]) {
  return [
    { op: "i64.const", value: 0n },
    ...Array.from({ length: size }, (_, at): Instr[] => [
      get(view),
      field(d, BUFFER_FIELD.data),
      get(start),
      i32(at),
      { op: "i32.add" },
      { op: "array.get_u", typeIdx: d.bytesTypeIdx },
      { op: "i64.extend_i32_u" },
      ...byteShift(at, size, little),
      { op: "i64.shl" },
      { op: "i64.or" },
    ]).flat(),
  ] satisfies Instr[];
}

/** {@link readBits}' inverse: the low `size` bytes of the i64 local `bits`, written in the order `little` pushes. */
export function writeBits(
  d: RealmBufferOperands,
  view: number,
  start: number,
  size: number,
  bits: number,
  little: Instr[],
): Instr[] {
  return Array.from({ length: size }, (_, at): Instr[] => [
    get(view),
    field(d, BUFFER_FIELD.data),
    get(start),
    i32(at),
    { op: "i32.add" },
    get(bits),
    ...byteShift(at, size, little),
    { op: "i64.shr_u" },
    { op: "i32.wrap_i64" },
    { op: "array.set", typeIdx: d.bytesTypeIdx },
  ]).flat();
}

/**
 * `js.object.data-view-get(view, index, littleEndian, element) -> number`: GetViewValue from its bounds check on
 * (§25.3.1.5 steps 11-13), the element's bytes read in the requested order.
 */
export function buildDataViewGetDefinition(d: RealmBufferOperands): Definition {
  const [index, little, selector, view, start] = [1, 2, 3, 4, 5];
  return {
    locals: [carrierLocal(d, "view"), { name: "start", type: { kind: "i32" } }],
    body: byElement(
      [get(selector)],
      value({ kind: "f64" }),
    )(({ size, decode }) => [
      ...viewWindow(d, index, size, view, start),
      ...readBits(d, view, start, size, [get(little)]),
      ...decode,
    ]),
  };
}

/**
 * `js.object.data-view-set(view, index, number, littleEndian, element)`: SetViewValue from its bounds check on
 * (§25.3.1.6 steps 13-15), the element's bytes of the Number written in the requested order.
 */
export function buildDataViewSetDefinition(d: RealmBufferOperands): Definition {
  const [index, number, little, selector, view, start, bits] = [1, 2, 3, 4, 5, 6, 7];
  return {
    locals: [carrierLocal(d, "view"), { name: "start", type: { kind: "i32" } }, { name: "bits", type: I64 }],
    body: byElement(
      [get(selector)],
      empty,
    )(({ size, encode }) => [
      ...viewWindow(d, index, size, view, start),
      ...encode(number),
      set(bits),
      ...writeBits(d, view, start, size, bits, [get(little)]),
    ]),
  };
}

/** What a getter answers from the carrier in the local `carrier`: one of its window's numbers, or its buffer. */
export type BufferSlot = "buffer" | "byteLength" | "byteOffset" | "length";

/**
 * A prototype getter `(this) -> value` (§25.1.6.1, §25.3.4.1-3): the slot `slot` of a carrier with `brand`, the
 * TypeError for any other `this`.
 */
export function buildBufferGetterDefinition(d: RealmBufferOperands, brand: number, slot: BufferSlot): Definition {
  const carrier = 1;
  const mismatch = d.throwTypeError(REALM_BUFFER_LITERALS.receiver);
  return {
    locals: [carrierLocal(d, "carrier")],
    body: [
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.test", typeIdx: d.bufferTypeIdx },
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: mismatch },
      ...carrierOf(d, 0),
      set(carrier),
      get(carrier),
      field(d, OBJECT_FIELD.flags),
      i32(brand),
      { op: "i32.and" },
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: mismatch },
      ...(slot === "length" ? elementCount(d, carrier) : [get(carrier), field(d, BUFFER_FIELD[slot])]),
      ...(slot === "buffer" ? [] : ([{ op: "f64.convert_i32_s" }, { op: "call", funcIdx: d.boxNumber }] as Instr[])),
    ],
  };
}
