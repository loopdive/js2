// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7932) The bodies of the realm's buffer family (§25.1, §25.3). An ArrayBuffer, (#8365) a SharedArrayBuffer
 * (§25.2), a DataView and (#7978) a TypedArray are one carrier, an ordinary object with five more fields
 * ({@link BUFFER_SLOT}): the bytes, the viewed buffer (null for a buffer itself), the view's window on the bytes and a
 * TypedArray's element type. A view shares its buffer's byte array for its lifetime: (#8692) a resizable buffer's has
 * its maximum length from the start, and a resize changes the byte length alone (`realm-buffer-resize-bodies.ts`).
 * (#8168) DetachArrayBuffer clears the ArrayBuffer's bytes, and a view reads that through its viewed buffer
 * ({@link viewOutOfBounds}). The brand in the object's flags tells them apart. A TypedArray's own bodies are
 * `realm-typed-array-bodies.ts`.
 *
 * The caller has run every step that can call the program (ToNumber, ToBoolean, RequireInternalSlot of a method's
 * receiver); these bodies own the steps on the slots, and throw the RangeErrors of ToIndex and of a window past its
 * buffer.
 */
import type { RealmBrand } from "../../../shared/contracts/realm-brands.js";
import type { BlockType, FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import {
  DATA_VIEW_ELEMENTS,
  DETACHED_BUFFER_MESSAGE,
  ELEMENT_SIZE,
  BUFFER_TRANSFER_MODE,
  IMMUTABLE_BUFFER_MESSAGE,
  type NamedBufferAccessor,
  TYPED_ARRAY_ELEMENTS,
  type ViewElement,
  MAX_BYTE_LENGTH,
} from "../../contracts/realm-buffer-family.js";
import { f64Const as f64, i32Const as i32, localGet as get, localSet as set } from "./emit-idioms.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { isBrandedObject, testBrand } from "./ordinary-object-descriptor-common.js";
import { nativeObjectHeader } from "./ordinary-object-storage-bodies.js";

/** A realm buffer-family function body: its locals after the parameters, and its instructions. */
export type Definition = { locals: LocalDef[]; body: NeutralInstr[] };

/** The private slots in field order, as offsets from the carrier's first. */
const BUFFER_SLOT = Object.freeze({
  data: 0,
  buffer: 1,
  byteOffset: 2,
  byteLength: 3,
  /**
   * (#7978) A TypedArray's element type, its position in `realmArrayElements`; 0 for a DataView; (#8692) whether a
   * buffer is {@link resizable}, (#9725) or {@link IMMUTABLE}.
   */
  element: 4,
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
  slice: "Invalid ArrayBuffer species result",
  detached: DETACHED_BUFFER_MESSAGE,
} as const);

/** ToIndex's upper bound, 2^53 - 1 (§7.1.22). */
const MAX_INDEX = Number.MAX_SAFE_INTEGER;

/** (#10122) The access to the bytes of any buffer or view, and the byte length of any buffer. */
export interface SharedMemoryAccess {
  readonly read: FuncHandle;
  readonly write: FuncHandle;
  readonly copy: FuncHandle;
  readonly byteLength: FuncHandle;
  /** The maximum length of a block. */
  readonly maxByteLength: FuncHandle;
}

export interface RealmBufferOperands {
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: number;
  /** The carrier and its byte array. */
  readonly bufferTypeIdx: number;
  /** (#8480) The index of the carrier's first private slot. */
  readonly firstSlot: number;
  readonly bytesTypeIdx: number;
  /** (#8653) The log2 size of each element type the realm's TypedArrays have ({@link packedElementSizes}). */
  readonly elementSizes: number;
  /** The realm's initializer, and the global holding each constructor's prototype once it has run. */
  readonly initializer: FuncHandle;
  readonly prototypes: {
    readonly arrayBuffer: number;
    readonly dataView: number;
    readonly sharedArrayBuffer?: number;
  };
  readonly boxNumber: FuncHandle;
  readonly boxedBooleanTypeIdx: number;
  /** (#8692) The live window of a view (`realm-buffer-resize-bodies.ts`), where a buffer may be resizable. */
  readonly viewByteLength?: FuncHandle;
  /** (#9725) The realm can make an immutable buffer. */
  readonly immutables?: boolean;
  /** (#10627) No transfer or explicit detach can clear the buffer's data. */
  readonly alwaysAttached?: boolean;
  /** (#10122) Where the shared buffers lie in a memory with other programs: `shared-memory-bodies.ts`. */
  readonly shared?: SharedMemoryAccess;
  readonly throwTypeError: (message: string) => NeutralInstr[];
  readonly throwRangeError: (message: string) => NeutralInstr[];
}

const empty = { kind: "empty" } as const;
const value = (type: ValType): BlockType => ({ kind: "val", type });
const I64: ValType = { kind: "i64" };

/** What an access to the carrier's slots needs: its type, where they start and the size of what `element` names. */
export type CarrierOperands = Pick<
  RealmBufferOperands,
  "bufferTypeIdx" | "firstSlot" | "elementSizes" | "viewByteLength" | "alwaysAttached" | "immutables" | "shared"
>;

/** The carrier the externref in `local` is, as a non-null reference. */
export const carrierOf = (d: CarrierOperands, local: number): NeutralInstr[] => [
  get(local),
  { op: "value.to_object" },
  { op: "object.as", type: d.bufferTypeIdx },
];
/** Read or write the slot `slot` of the carrier below it on the stack. */
const access =
  (op: "record.get" | "record.set") =>
  (d: CarrierOperands, slot: keyof typeof BUFFER_SLOT): NeutralInstr => ({
    op,
    type: d.bufferTypeIdx,
    field: d.firstSlot + BUFFER_SLOT[slot],
  });
export const slotOf = access("record.get");
export const setSlot = access("record.set");
export const carrierLocal = (d: CarrierOperands, name: string): LocalDef => ({
  name,
  type: { kind: "ref_null", typeIdx: d.bufferTypeIdx },
});
/** The RangeError `message` where the i32 `test` pushes is not zero. */
export const rangeErrorWhere = (d: RealmBufferOperands, test: NeutralInstr[], message: string): NeutralInstr[] => [
  ...test,
  { op: "if", blockType: empty, then: d.throwRangeError(message) },
];
/** (#8168) IsDetachedBuffer (an i32) of the ArrayBuffer carrier `buffer` pushes: its bytes are cleared. */
export const detached = (d: CarrierOperands, buffer: NeutralInstr[]): NeutralInstr[] => [
  ...buffer,
  slotOf(d, "data"),
  { op: "object.is_null" },
];
/** The [[ViewedArrayBuffer]] carrier of the view carrier `view` pushes. */
export const viewedBuffer = (d: CarrierOperands, view: NeutralInstr[]): NeutralInstr[] => [
  ...view,
  slotOf(d, "buffer"),
  { op: "value.to_object" },
  { op: "object.as", type: d.bufferTypeIdx },
];
/**
 * Whether (an i32) the view carrier `view` pushes is out of bounds (§10.4.5.12, §25.3.1.4): (#8168) its buffer is
 * detached, or (#8692) where a buffer may be resizable, the buffer shrank below its window. Pass the raw
 * result of viewLength as `bytes` to check the same snapshot used for the element count.
 */
export const viewOutOfBounds = (d: CarrierOperands, view: NeutralInstr[], bytes?: NeutralInstr[]): NeutralInstr[] => {
  if (d.viewByteLength !== undefined) return [...(bytes ?? viewLength(d, view)), i32(0), { op: "i32.lt_s" }];
  return d.alwaysAttached ? [i32(0)] : detached(d, viewedBuffer(d, view));
};
/** The byte length (an i32) of the buffer carrier `buffer` pushes. */
export const byteLengthOf = (d: CarrierOperands, buffer: NeutralInstr[]): NeutralInstr[] => [
  ...buffer,
  d.shared === undefined ? slotOf(d, "byteLength") : { op: "call", funcIdx: d.shared.byteLength },
];
/** The byte length (an i32) of the view carrier `view` pushes. For a variable window a negative result means out of bounds. */
export const viewLength = (d: CarrierOperands, view: NeutralInstr[]): NeutralInstr[] => [
  ...view,
  d.viewByteLength === undefined ? slotOf(d, "byteLength") : { op: "call", funcIdx: d.viewByteLength },
];
/** (#8692) Whether (an i32) the buffer carrier `buffer` pushes is resizable, which its element slot holds. */
export const resizable = (d: CarrierOperands, buffer: NeutralInstr[]): NeutralInstr[] => [
  ...buffer,
  slotOf(d, "element"),
  ...(d.immutables ? ([i32(1), { op: "i32.and" }] as const) : []),
];
/** (#9725) What an immutable buffer's element slot holds, beside the 0 of a fixed length and the 1 of a resizable one. */
export const IMMUTABLE = BUFFER_TRANSFER_MODE.transferToImmutable;
/** (#9725) Whether (an i32) the buffer carrier `buffer` pushes is immutable, in a realm that can make one. */
export const immutable = (d: CarrierOperands, buffer: NeutralInstr[]): NeutralInstr[] => [
  ...buffer,
  slotOf(d, "element"),
  i32(1),
  { op: "i32.shr_u" },
];
/** (#9725) The TypeError where the buffer carrier `buffer` pushes is immutable. */
export const immutableTypeError = (d: RealmBufferOperands, buffer: NeutralInstr[]): NeutralInstr[] =>
  d.immutables
    ? [...immutable(d, buffer), { op: "if", blockType: empty, then: d.throwTypeError(IMMUTABLE_BUFFER_MESSAGE) }]
    : [];
/** The complement of the i32 on the stack where `test` pushes 1, the value itself where it pushes 0. */
const complementWhere = (test: NeutralInstr[]): NeutralInstr[] => [
  i32(0),
  ...test,
  { op: "i32.sub" },
  { op: "i32.xor" },
];
/** (#8692) A view that follows its buffer's length has a negative [[ByteLength]]: `auto` in the specification. */
export const TRACKS_LENGTH = -1;
/** (#8168) The TypeError of an operation on a detached buffer, where the i32 `test` pushes is not zero. */
export const detachedTypeErrorWhere = (d: RealmBufferOperands, test: NeutralInstr[]): NeutralInstr[] => [
  ...test,
  { op: "if", blockType: empty, then: d.throwTypeError(REALM_BUFFER_LITERALS.detached) },
];
/** The RangeError `message` where the f64 `local` exceeds the i32 `limit` pushes. */
export const rangeErrorAbove = (
  d: RealmBufferOperands,
  local: number,
  limit: NeutralInstr[],
  message: string,
): NeutralInstr[] => rangeErrorWhere(d, [get(local), ...limit, { op: "f64.convert_i32_s" }, { op: "f64.gt" }], message);
/** Whether (an i32, not 0) the carrier `carrier` pushes has `brand`. */
export const carrierHasBrand = (d: CarrierOperands, carrier: NeutralInstr[], brand: RealmBrand): NeutralInstr[] =>
  testBrand([...carrier, { op: "record.get", type: d.bufferTypeIdx, field: OBJECT_FIELD.flags }], brand);
/** Whether (an i32) the externref in `local` is a carrier with `brand`. */
export const isBranded = (
  d: Pick<CarrierOperands, "bufferTypeIdx">,
  local: number,
  brand: RealmBrand,
): NeutralInstr[] => isBrandedObject(d.bufferTypeIdx, [get(local)], brand);

/**
 * A fresh carrier with `brand` on the prototype `prototype` pushes: its storage fields, then the four window slots
 * `slots` pushes in {@link BUFFER_SLOT} order and the element type `element` pushes.
 */
export function allocate(
  d: RealmBufferOperands,
  prototype: NeutralInstr[],
  brand: RealmBrand,
  slots: NeutralInstr[],
  element: NeutralInstr[] = [i32(0)],
): NeutralInstr[] {
  return [
    { op: "call", funcIdx: d.initializer },
    ...nativeObjectHeader(d, prototype, brand),
    ...slots,
    ...element,
    { op: "record.new", type: d.bufferTypeIdx },
    { op: "value.from_object" },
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

/** The buffers that own their bytes, by the name of their brand and prototype. */
export type ByteBufferKind = "arrayBuffer" | "sharedArrayBuffer";

/**
 * A fresh buffer of `kind` that owns the byte array `data` pushes, of the i32 byte length `byteLength` pushes, (#8692)
 * resizable where `varies` pushes 1: its byte array has its maximum length.
 */
export const byteBufferOn = (
  d: RealmBufferOperands,
  kind: ByteBufferKind,
  data: NeutralInstr[],
  byteLength: NeutralInstr[],
  varies?: NeutralInstr[],
): NeutralInstr[] =>
  allocate(
    d,
    [{ op: "global.get", index: d.prototypes[kind]! }],
    REALM_BRAND[kind],
    [...data, { op: "value.null" }, i32(0), ...byteLength],
    varies,
  );
/** A fresh, zero-filled buffer of `kind` of the i32 byte length `byteLength` pushes, which it pushes twice. */
export const byteBufferOf = (
  d: RealmBufferOperands,
  kind: ByteBufferKind,
  byteLength: NeutralInstr[],
): NeutralInstr[] =>
  byteBufferOn(d, kind, [...byteLength, { op: "sequence.new_default", type: d.bytesTypeIdx }], byteLength);

/**
 * `js.object.create-array-buffer(byteLength) -> buffer`: AllocateArrayBuffer of an index (§25.1.3.1), zero-filled;
 * (#8365) `js.object.create-shared-array-buffer`: AllocateSharedArrayBuffer (§25.2.2.1) alike.
 */
export function buildByteBufferCreateDefinition(d: RealmBufferOperands, kind: ByteBufferKind): Definition {
  return {
    locals: [],
    body: [
      ...rangeErrorAbove(d, 0, [i32(MAX_BYTE_LENGTH)], REALM_BUFFER_LITERALS.allocation),
      ...byteBufferOf(d, kind, [get(0), { op: "i32.trunc_sat_f64_s" }]),
    ],
  };
}

/** The length (an i32) of the byte array in the local `data`: its buffer's maximum byte length. */
export const maxLength = (d: Pick<RealmBufferOperands, "bytesTypeIdx">, data: number): NeutralInstr[] => [
  get(data),
  { op: "sequence.length" },
];
/**
 * (#8692) Zeroes the bytes of the buffer carrier `buffer` pushes from the byte length in the i32 local `length` to its
 * own, where that is longer: the bytes past a buffer's byte length are zero, so that it grows by its length alone.
 */
export const clearTail = (
  d: CarrierOperands & Pick<RealmBufferOperands, "bytesTypeIdx">,
  buffer: NeutralInstr[],
  length: number,
): NeutralInstr[] => {
  const byteLength = [...buffer, slotOf(d, "byteLength")];
  return [
    get(length),
    ...byteLength,
    { op: "i32.lt_u" },
    {
      op: "if",
      blockType: empty,
      then: [
        ...buffer,
        slotOf(d, "data"),
        get(length),
        i32(0),
        ...byteLength,
        get(length),
        { op: "i32.sub" },
        { op: "sequence.fill", type: d.bytesTypeIdx },
      ],
    },
  ];
};

/** DetachArrayBuffer (§25.1.3.5) of the carrier in the local `buffer`: its bytes cleared and its byte length 0. */
const detach = (d: CarrierOperands & Pick<RealmBufferOperands, "bytesTypeIdx">, buffer: number): NeutralInstr[] => [
  get(buffer),
  { op: "object.null", type: d.bytesTypeIdx },
  setSlot(d, "data"),
  get(buffer),
  i32(0),
  setSlot(d, "byteLength"),
];

/**
 * (#8168) `js.object.detach-array-buffer(object)`: DetachArrayBuffer (§25.1.3.5) where `object` is a realm ArrayBuffer.
 */
export function buildArrayBufferDetachDefinition(d: RealmBufferOperands): Definition {
  const buffer = 1;
  return {
    locals: [carrierLocal(d, "buffer")],
    body: [
      ...isBranded(d, 0, REALM_BRAND.arrayBuffer),
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: [{ op: "return" }] },
      ...carrierOf(d, 0),
      set(buffer),
      ...immutableTypeError(d, [get(buffer)]),
      ...detach(d, buffer),
    ],
  };
}

/**
 * (#8571) `js.object.transfer-array-buffer(buffer, byteLength) -> buffer`: ArrayBufferCopyAndDetach (§25.1.3.6) from its
 * detachment check on, to the index `byteLength`, or to the buffer's own length where it is NaN. A byte array of the
 * new buffer's (maximum) length moves to it; another length copies the bytes, the rest zero. (#8692) A resizable
 * buffer answers one of the same maximum where the i32 `mode` ({@link BUFFER_TRANSFER_MODE}) is `transfer`, which the
 * new length must not pass. (#9725) An immutable buffer is no source, and is the answer where the mode asks for one.
 */
export function buildArrayBufferTransferDefinition(d: RealmBufferOperands): Definition {
  const [byteLength, mode, source, data, length, element] = [1, 2, 3, 4, 5, 6];
  const sourceLength = [get(source), slotOf(d, "byteLength")];
  const sourceData = [get(source), slotOf(d, "data")];
  const varies: NeutralInstr[] = [get(element), i32(1), { op: "i32.and" }];
  return {
    locals: [
      carrierLocal(d, "source"),
      { name: "data", type: { kind: "ref_null", typeIdx: d.bytesTypeIdx } },
      { name: "length", type: { kind: "i32" } },
      { name: "element", type: { kind: "i32" } },
    ],
    body: [
      ...carrierOf(d, 0),
      set(source),
      ...detachedTypeErrorWhere(d, detached(d, [get(source)])),
      ...immutableTypeError(d, [get(source)]),
      ...rangeErrorAbove(d, byteLength, [i32(MAX_BYTE_LENGTH)], REALM_BUFFER_LITERALS.allocation),
      ...sourceData,
      set(data),
      get(mode),
      ...resizable(d, [get(source)]),
      { op: "i32.and" },
      get(mode),
      i32(IMMUTABLE),
      { op: "i32.and" },
      { op: "i32.or" },
      set(element),
      get(byteLength),
      get(byteLength),
      { op: "f64.eq" },
      {
        op: "if",
        blockType: value({ kind: "i32" }),
        then: [get(byteLength), { op: "i32.trunc_sat_f64_s" }],
        else: sourceLength,
      },
      set(length),
      ...varies,
      {
        op: "if",
        blockType: empty,
        then: [
          ...rangeErrorWhere(
            d,
            [get(length), ...maxLength(d, data), { op: "i32.gt_u" }],
            REALM_BUFFER_LITERALS.allocation,
          ),
          ...clearTail(d, [get(source)], length),
        ],
      },
      get(length),
      ...maxLength(d, data),
      { op: "i32.ne" },
      ...varies,
      { op: "i32.eqz" },
      { op: "i32.and" },
      {
        op: "if",
        blockType: empty,
        then: [
          get(length),
          { op: "sequence.new_default", type: d.bytesTypeIdx },
          set(data),
          get(data),
          i32(0),
          ...sourceData,
          i32(0),
          get(length),
          ...sourceLength,
          get(length),
          ...sourceLength,
          { op: "i32.lt_u" },
          { op: "select" },
          { op: "sequence.copy", to: d.bytesTypeIdx, from: d.bytesTypeIdx },
        ],
      },
      ...byteBufferOn(d, "arrayBuffer", [get(data)], [get(length)], [get(element)]),
      ...detach(d, source),
    ],
  };
}

/**
 * `js.object.create-data-view(buffer, byteOffset) -> view`: the view of the realm buffer `buffer` from the index
 * `byteOffset` to its end (§25.3.2.1 steps 4-8), the TypeError where it is detached and the RangeError where the
 * offset is past it. (#8692) One that follows a resizable buffer ({@link TRACKS_LENGTH}) keeps the complement of the
 * bytes it has now, which a given length may not pass.
 */
export function buildDataViewCreateDefinition(d: RealmBufferOperands): Definition {
  const buffer = 2;
  const byteLength = byteLengthOf(d, [get(buffer)]);
  return {
    locals: [carrierLocal(d, "buffer")],
    body: [
      ...carrierOf(d, 0),
      set(buffer),
      ...detachedTypeErrorWhere(d, detached(d, [get(buffer)])),
      ...rangeErrorAbove(d, 1, byteLength, REALM_BUFFER_LITERALS.viewOffset),
      ...allocate(d, [{ op: "global.get", index: d.prototypes.dataView }], REALM_BRAND.dataView, [
        get(buffer),
        slotOf(d, "data"),
        get(0),
        get(1),
        { op: "i32.trunc_sat_f64_s" },
        ...byteLength,
        get(1),
        { op: "i32.trunc_sat_f64_s" },
        { op: "i32.sub" },
        ...(d.viewByteLength === undefined ? [] : complementWhere(resizable(d, [get(buffer)]))),
      ]),
    ],
  };
}

/**
 * `js.object.data-view-length(view, byteLength)`: narrows the fresh view to the index `byteLength`, the RangeError
 * where it ends past the buffer (§25.3.2.1 step 8.b-c), (#8692) as it was before the conversion of the length or as
 * it is after it (steps 11-14), and the TypeError where that conversion detached it (step 11).
 */
export function buildDataViewLengthDefinition(d: RealmBufferOperands): Definition {
  const view = 2;
  const made = [get(view), slotOf(d, "byteLength")];
  const varies = d.viewByteLength !== undefined;
  return {
    locals: [carrierLocal(d, "view")],
    body: [
      ...carrierOf(d, 0),
      set(view),
      ...rangeErrorAbove(
        d,
        1,
        [...made, ...(varies ? complementWhere([...made, i32(0), { op: "i32.lt_s" }]) : [])],
        REALM_BUFFER_LITERALS.viewLength,
      ),
      get(view),
      get(1),
      { op: "i32.trunc_sat_f64_s" },
      setSlot(d, "byteLength"),
      ...detachedTypeErrorWhere(d, detached(d, viewedBuffer(d, [get(view)]))),
      ...(varies ? rangeErrorWhere(d, viewOutOfBounds(d, [get(view)]), REALM_BUFFER_LITERALS.viewLength) : []),
    ],
  };
}

/** How an element type's bytes are a Number: its size, and the conversion between its raw bits and the f64. */
export interface ElementLayout {
  readonly size: 1 | 2 | 4 | 8;
  /** The f64 of the zero-extended raw bits (an i64) that `bits` pushes. */
  readonly decode: (bits: NeutralInstr[]) => NeutralInstr[];
  /** The raw bits (an i64, any bits above the element's ignored) of the f64 in the local `number`. */
  readonly encode: (number: number) => NeutralInstr[];
}

/**
 * The integer `number` modulo 2^64 as an i64, whose low bits are ToInt8 … ToUint32 of it (§7.1.6-11): truncation
 * where it fits an i64, +0 for NaN and the infinities, and above 2^63 the remainder by 2^32, exact there.
 */
export function modularBits(number: number): NeutralInstr[] {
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

function integerLayout(
  element: "Int8" | "Uint8" | "Int16" | "Uint16" | "Int32" | "Uint32",
  signed: boolean,
): ElementLayout {
  const size = ELEMENT_SIZE[element];
  const unused = BigInt(64 - 8 * size);
  return {
    size,
    decode: (bits) => [
      ...bits,
      ...(signed
        ? ([
            { op: "i64.const", value: unused },
            { op: "i64.shl" },
            { op: "i64.const", value: unused },
            { op: "i64.shr_s" },
          ] as NeutralInstr[])
        : []),
      { op: "f64.convert_i64_s" },
    ],
    encode: modularBits,
  };
}

/** (#7978) ToUint8Clamp (§7.1.11): NaN is +0, the clamp to 0..255 then the nearest integer, ties to even. */
const uint8Clamped: ElementLayout = {
  ...integerLayout("Uint8", false),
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

const i64 = (number: bigint): PlainInstr => ({ op: "i64.const", value: number });

/**
 * (#8419) IEEE 754 binary16 through the f64's own fields: five exponent bits, biased by 15, over ten fraction bits.
 *
 * To an f64: the fields moved to the f64's places are the value times 2^-1008 (the difference of the biases), for a
 * subnormal too. All exponent bits set would then read as a number from 2^16, so the value is divided by
 * min(1, sqrt(0x7c00 - magnitude)): 1 below that magnitude, 0 at an infinity's, NaN above it.
 *
 * From an f64: at the exponent `e` of the magnitude, at least that of the subnormals, the fraction is the magnitude in
 * units of 2^(e - 10), rounded once with ties to even; added to the exponent field, a rounded-up fraction carries into
 * it, up to the infinity at 2^16, which stands for every greater magnitude.
 */
const FLOAT16: ElementLayout = {
  size: ELEMENT_SIZE.Float16,
  decode: (bits) => [
    ...bits,
    i64(48n),
    { op: "i64.shl" },
    i64(6n),
    { op: "i64.shr_s" },
    i64(~(0x3fn << 57n)),
    { op: "i64.and" },
    { op: "f64.reinterpret_i64" },
    f64(2 ** 1008),
    { op: "f64.mul" },
    f64(0x7c00),
    ...bits,
    i64(0x7fffn),
    { op: "i64.and" },
    { op: "f64.convert_i64_s" },
    { op: "f64.sub" },
    { op: "f64.sqrt" },
    f64(1),
    { op: "f64.min" },
    { op: "f64.div" },
  ],
  encode: (number) => {
    const magnitude: NeutralInstr[] = [get(number), { op: "f64.abs" }, f64(2 ** 16), { op: "f64.min" }];
    /** The magnitude's biased f64 exponent, at least that of binary16's least normal number, 2^-14. */
    const exponent: NeutralInstr[] = [
      ...magnitude,
      f64(2 ** -14),
      { op: "f64.max" },
      { op: "i64.reinterpret_f64" },
      i64(52n),
      { op: "i64.shr_u" },
    ];
    return [
      ...exponent,
      i64(1009n),
      { op: "i64.sub" },
      i64(10n),
      { op: "i64.shl" },
      ...magnitude,
      i64(2056n),
      ...exponent,
      { op: "i64.sub" },
      i64(52n),
      { op: "i64.shl" },
      { op: "f64.reinterpret_i64" },
      { op: "f64.mul" },
      { op: "f64.nearest" },
      { op: "i64.trunc_sat_f64_s" },
      { op: "i64.add" },
      i64(0x7e00n),
      get(number),
      get(number),
      { op: "f64.eq" },
      { op: "select" },
      get(number),
      { op: "i64.reinterpret_f64" },
      i64(48n),
      { op: "i64.shr_u" },
      i64(0x8000n),
      { op: "i64.and" },
      { op: "i64.or" },
    ];
  },
};

export const UINT8 = integerLayout("Uint8", false);

const ELEMENT_LAYOUTS: Readonly<Record<ViewElement, ElementLayout>> = {
  Int8: integerLayout("Int8", true),
  Uint8: UINT8,
  Int16: integerLayout("Int16", true),
  Uint16: integerLayout("Uint16", false),
  Int32: integerLayout("Int32", true),
  Uint32: integerLayout("Uint32", false),
  Float32: {
    size: ELEMENT_SIZE.Float32,
    decode: (bits) => [...bits, { op: "i32.wrap_i64" }, { op: "f32.reinterpret_i32" }, { op: "f64.promote_f32" }],
    encode: (number) => [
      get(number),
      { op: "f32.demote_f64" },
      { op: "i32.reinterpret_f32" },
      { op: "i64.extend_i32_u" },
    ],
  },
  Float64: {
    size: ELEMENT_SIZE.Float64,
    // Any bits can lie in a buffer. The addition makes a NaN quiet, so none is read as the marker of `undefined`.
    decode: (bits) => [...bits, { op: "f64.reinterpret_i64" }, f64(-0), { op: "f64.add" }],
    encode: (number) => [get(number), { op: "i64.reinterpret_f64" }],
  },
  Uint8Clamped: uint8Clamped,
  Float16: FLOAT16,
};

/** Arms for `elements` only, and `otherwise` for every other element type. */
export interface SomeElements<T extends string = ViewElement> {
  readonly elements: readonly T[];
  readonly otherwise: NeutralInstr[];
}
/**
 * One arm per element type of `elements`, chosen by the selector `selector` pushes (its position in the list), or
 * only the arms that `some` names. The default is an arm for each, the last without a test.
 */
export const bySelector = <T extends string>(
  selector: NeutralInstr[],
  blockType: BlockType,
  elements: readonly T[],
  arm: (element: T) => NeutralInstr[],
  some: SomeElements<T> = { elements: elements.slice(0, -1), otherwise: arm(elements.at(-1)!) },
): NeutralInstr[] =>
  some.elements.reduceRight(
    (otherwise: NeutralInstr[], element): NeutralInstr[] => [
      ...selector,
      i32(elements.indexOf(element)),
      { op: "i32.eq" },
      { op: "if", blockType, then: arm(element), else: otherwise },
    ],
    some.otherwise,
  );
/** {@link bySelector} over element types of Numbers, whose arm is given the type's layout. */
export const byElement =
  (selector: NeutralInstr[], blockType: BlockType, elements: readonly ViewElement[], some?: SomeElements) =>
  (arm: (layout: ElementLayout) => NeutralInstr[]): NeutralInstr[] =>
    bySelector(selector, blockType, elements, (element) => arm(ELEMENT_LAYOUTS[element]), some);

/** The log2 size of each element type of `elements`, two bits per selector. */
export const packedElementSizes = (elements: readonly (keyof typeof ELEMENT_SIZE)[]): number =>
  elements.reduce((packed, element, selector) => packed | (Math.log2(ELEMENT_SIZE[element]) << (2 * selector)), 0);
/** The log2 of the element size in bytes (an i32) of the TypedArray element type `selector` pushes. */
const elementSizeLog2 = (d: CarrierOperands, selector: NeutralInstr[]): NeutralInstr[] => [
  i32(d.elementSizes),
  ...selector,
  i32(1),
  { op: "i32.shl" },
  { op: "i32.shr_u" },
  i32(3),
  { op: "i32.and" },
];
/** The element size in bytes (an i32) of the TypedArray element type `selector` pushes. */
export const elementSize = (d: CarrierOperands, selector: NeutralInstr[]): NeutralInstr[] => [
  i32(1),
  ...elementSizeLog2(d, selector),
  { op: "i32.shl" },
];

/** (#7978) [[ArrayLength]] (an i32) of the TypedArray carrier `view` pushes: its window over its element size. */
export const elementCount = (d: CarrierOperands, view: NeutralInstr[], bytes = viewLength(d, view)): NeutralInstr[] => [
  ...bytes,
  ...elementSizeLog2(d, [...view, slotOf(d, "element")]),
  { op: "i32.shr_u" },
];

/**
 * The window of `size` bytes at the index in the f64 local `index` of the view in the externref local 0: the
 * TypeError where its buffer is detached and the RangeError where it ends past the view (§25.3.1.5 steps 9-11), else
 * the view into `view` and the window's first byte in its byte array into `start`.
 */
export function viewWindow(
  d: RealmBufferOperands,
  index: number,
  size: number,
  view: number,
  start: number,
): NeutralInstr[] {
  return [
    ...carrierOf(d, 0),
    set(view),
    ...detachedTypeErrorWhere(d, viewOutOfBounds(d, [get(view)])),
    get(index),
    f64(size),
    { op: "f64.add" },
    ...viewLength(d, [get(view)]),
    { op: "f64.convert_i32_s" },
    { op: "f64.gt" },
    { op: "if", blockType: empty, then: d.throwRangeError(REALM_BUFFER_LITERALS.access) },
    get(view),
    slotOf(d, "byteOffset"),
    get(index),
    { op: "i32.trunc_sat_f64_s" },
    { op: "i32.add" },
    set(start),
  ];
}

/** The i64 shift of byte `at` of a `size`-byte element: its position from the low end where `little` pushes 1. */
const byteShift = (at: number, size: number, little: NeutralInstr[]): NeutralInstr[] => [
  i32(8 * at),
  i32(8 * (size - 1 - at)),
  ...little,
  { op: "select" },
  { op: "i64.extend_i32_u" },
];

/** The `little` of the order in which a TypedArray holds its elements. */
export const LITTLE_ENDIAN = [i32(1)];

/**
 * (#10122) `shared` where the element of the view in the local `view` lies in the memory with other programs, else `own`;
 * its byte array is empty then.
 */
export const inSharedMemory = (
  d: CarrierOperands,
  view: number,
  blockType: BlockType,
  shared: (access: SharedMemoryAccess) => NeutralInstr[],
  own: NeutralInstr[],
): NeutralInstr[] =>
  d.shared === undefined
    ? own
    : [
        get(view),
        slotOf(d, "data"),
        { op: "sequence.length" },
        { op: "if", blockType, then: own, else: shared(d.shared) },
      ];

type ByteOperands = CarrierOperands & Pick<RealmBufferOperands, "bytesTypeIdx">;

/** The byte (an i32) at the place `at` pushes of the buffer that the view in the local `view` is on. */
export const getByte = (d: ByteOperands, view: number, at: NeutralInstr[]): NeutralInstr[] =>
  d.shared === undefined
    ? [get(view), slotOf(d, "data"), ...at, { op: "sequence.get_unsigned", type: d.bytesTypeIdx }]
    : [get(view), ...at, i32(1), { op: "call", funcIdx: d.shared.read }, { op: "i32.wrap_i64" }];
/** {@link getByte}'s opposite. */
export const setByte = (d: ByteOperands, view: number, at: NeutralInstr[], byte: NeutralInstr[]): NeutralInstr[] =>
  d.shared === undefined
    ? [get(view), slotOf(d, "data"), ...at, ...byte, { op: "sequence.set", type: d.bytesTypeIdx }]
    : [...[get(view), ...at, i32(1), ...byte], { op: "i64.extend_i32_u" }, { op: "call", funcIdx: d.shared.write }];

/**
 * Whether (an i32) two buffers have the same bytes, where `same` tells it by the realm's objects. (#10122) Two may be on
 * one block.
 */
export function sameBytes(
  d: CarrierOperands,
  a: NeutralInstr[],
  b: NeutralInstr[],
  same: NeutralInstr[],
): NeutralInstr[] {
  if (d.shared === undefined) return same;
  const [blockA, blockB] = [a, b].map((buffer): NeutralInstr[] => [...buffer, slotOf(d, "byteOffset")]);
  const sameBlock: NeutralInstr[] = [...blockA!, ...blockB!, { op: "i32.eq" }];
  return [...same, i32(0), ...blockA!, { op: "i32.ne" }, ...sameBlock, { op: "i32.and" }, { op: "i32.or" }];
}

/** A range of bytes: the carrier of a buffer or a view, and the place of the first one in the buffer. */
type ByteRange = readonly [carrier: NeutralInstr[], start: NeutralInstr[]];
/** Copies the `count` bytes at `from` to `to`, as they were before. */
export function copyBytes(
  d: RealmBufferOperands,
  to: ByteRange,
  from: ByteRange,
  count: NeutralInstr[],
): NeutralInstr[] {
  const range = ([carrier, start]: ByteRange) => [...carrier, ...(d.shared ? [] : [slotOf(d, "data")]), ...start];
  const copy: NeutralInstr = d.shared
    ? { op: "call", funcIdx: d.shared.copy }
    : { op: "sequence.copy", to: d.bytesTypeIdx, from: d.bytesTypeIdx };
  return [...range(to), ...range(from), ...count, copy];
}

/**
 * The raw bits (an i64) of the `size` bytes from the index in the i32 local `start` of the carrier in the local
 * `view`'s byte array, in the order `little` pushes.
 */
export function readBits(d: RealmBufferOperands, view: number, start: number, size: number, little: NeutralInstr[]) {
  const composed = (byteOf: RealmBufferOperands): NeutralInstr[] => [
    { op: "i64.const", value: 0n },
    ...Array.from({ length: size }, (_, at): NeutralInstr[] => [
      ...getByte(byteOf, view, [get(start), i32(at), { op: "i32.add" }]),
      { op: "i64.extend_i32_u" },
      ...byteShift(at, size, little),
      { op: "i64.shl" },
      { op: "i64.or" },
    ]).flat(),
  ];
  // An element of a TypedArray is read at once, so that nobody sees half of it.
  const shared = ({ read }: SharedMemoryAccess): NeutralInstr[] =>
    little === LITTLE_ENDIAN ? [get(view), get(start), i32(size), { op: "call", funcIdx: read }] : composed(d);
  return inSharedMemory(d, view, value(I64), shared, composed({ ...d, shared: undefined }));
}

/** {@link readBits}' inverse: the low `size` bytes of the i64 local `bits`, written in the order `little` pushes. */
export function writeBits(
  d: RealmBufferOperands,
  view: number,
  start: number,
  size: number,
  bits: number,
  little: NeutralInstr[],
): NeutralInstr[] {
  const composed = (byteOf: RealmBufferOperands): NeutralInstr[] =>
    Array.from({ length: size }, (_, at): NeutralInstr[] =>
      setByte(
        byteOf,
        view,
        [get(start), i32(at), { op: "i32.add" }],
        [get(bits), ...byteShift(at, size, little), { op: "i64.shr_u" }, { op: "i32.wrap_i64" }],
      ),
    ).flat();
  const shared = ({ write }: SharedMemoryAccess): NeutralInstr[] =>
    little === LITTLE_ENDIAN
      ? [get(view), get(start), i32(size), get(bits), { op: "call", funcIdx: write }]
      : composed(d);
  return inSharedMemory(d, view, empty, shared, composed({ ...d, shared: undefined }));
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
      DATA_VIEW_ELEMENTS,
    )(({ size, decode }) => [
      ...viewWindow(d, index, size, view, start),
      ...decode(readBits(d, view, start, size, [get(little)])),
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
      DATA_VIEW_ELEMENTS,
    )(({ size, encode }) => [
      ...viewWindow(d, index, size, view, start),
      ...encode(number),
      set(bits),
      ...writeBits(d, view, start, size, bits, [get(little)]),
    ]),
  };
}

const isView = (brand: RealmBrand) => brand === REALM_BRAND.dataView || brand === REALM_BRAND.typedArray;
/** What a getter answers from its carrier: one of its window's numbers, its buffer, or (#8571) a buffer's state. */
export type BufferSlot = "buffer" | "byteLength" | "byteOffset" | "length" | NamedBufferAccessor;

/** The maximum byte length (an i32) of the buffer in the carrier local `buffer`. */
const maxByteLengthOf = (d: RealmBufferOperands, buffer: number): NeutralInstr[] => {
  const own: NeutralInstr[] = [get(buffer), slotOf(d, "data"), { op: "sequence.length" }];
  if (d.shared === undefined) return own;
  const block: NeutralInstr[] = [get(buffer), slotOf(d, "byteOffset")];
  const ofBlock: NeutralInstr[] = [...block, { op: "call", funcIdx: d.shared.maxByteLength }];
  return [...block, { op: "if", blockType: value({ kind: "i32" }), then: ofBlock, else: own }];
};

/** The value (an externref) of `slot` of the carrier in the local `carrier`, past {@link outOfBoundsView}'s answer. */
function slotValue(d: RealmBufferOperands, brand: RealmBrand, slot: BufferSlot, carrier: number): NeutralInstr[] {
  const number = (count: NeutralInstr[]): NeutralInstr[] => [
    ...count,
    { op: "f64.convert_i32_s" },
    { op: "call", funcIdx: d.boxNumber },
  ];
  const boolean = (test: NeutralInstr[]): NeutralInstr[] => [
    ...test,
    { op: "record.new", type: d.boxedBooleanTypeIdx },
    { op: "value.from_object" },
  ];
  switch (slot) {
    case "buffer":
      return [get(carrier), slotOf(d, "buffer")];
    case "length":
      return number(elementCount(d, [get(carrier)]));
    case "detached":
      return boolean(detached(d, [get(carrier)]));
    case "resizable":
    case "growable":
      return boolean(resizable(d, [get(carrier)]));
    case "immutable":
      return boolean(immutable(d, [get(carrier)]));
    case "maxByteLength":
      return number([
        ...detached(d, [get(carrier)]),
        {
          op: "if",
          blockType: value({ kind: "i32" }),
          then: [i32(0)],
          else: maxByteLengthOf(d, carrier),
        },
      ]);
    case "byteLength":
      return number((isView(brand) ? viewLength : byteLengthOf)(d, [get(carrier)]));
    default:
      return number([get(carrier), slotOf(d, slot)]);
  }
}

/**
 * (#8168) A view's getter of a number answers 0 where its buffer is detached or too short (§23.2.3.2-3, §23.2.3.21,
 * §25.3.4.2-3); a buffer's own byte length needs no test.
 */
function outOfBoundsView(d: RealmBufferOperands, brand: RealmBrand, slot: BufferSlot, carrier: number): NeutralInstr[] {
  if (slot === "buffer" || !isView(brand)) return [];
  const zero: NeutralInstr[] = [f64(0), { op: "call", funcIdx: d.boxNumber }, { op: "return" }];
  return [...viewOutOfBounds(d, [get(carrier)]), { op: "if", blockType: empty, then: zero }];
}

/**
 * A prototype getter `(this) -> value` (§25.1.6.1-4, §25.3.4.1-3): the slot `slot` of a carrier with `brand`, the
 * TypeError for any other `this`.
 */
export function buildBufferGetterDefinition(d: RealmBufferOperands, brand: RealmBrand, slot: BufferSlot): Definition {
  const carrier = 1;
  return {
    locals: [carrierLocal(d, "carrier")],
    body: [
      ...isBranded(d, 0, brand),
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: d.throwTypeError(REALM_BUFFER_LITERALS.receiver) },
      ...carrierOf(d, 0),
      set(carrier),
      ...outOfBoundsView(d, brand, slot, carrier),
      ...slotValue(d, brand, slot, carrier),
    ],
  };
}

// The caller has checked the buffer's brand. Read the internal length before either bound is coerced.
export function buildBufferSliceLength(d: RealmBufferOperands): Definition {
  return {
    locals: [],
    body: [
      ...detachedTypeErrorWhere(d, detached(d, carrierOf(d, 0))),
      ...byteLengthOf(d, carrierOf(d, 0)),
      { op: "f64.convert_i32_u" },
    ],
  };
}

/**
 * Copy only after species construction, including its possible detachment of the source, (#8692) or a resize that
 * leaves fewer bytes than the range has (§25.1.6.6 steps 23-25).
 */
export function buildBufferSliceCopy(d: RealmBufferOperands): Definition {
  const left: NeutralInstr[] = [
    ...byteLengthOf(d, carrierOf(d, 0)),
    { op: "f64.convert_i32_u" },
    get(2),
    { op: "f64.sub" },
    f64(0),
    { op: "f64.max" },
    { op: "f64.min" },
  ];
  return {
    locals: [],
    body: [
      ...detachedTypeErrorWhere(d, detached(d, carrierOf(d, 1))),
      ...immutableTypeError(d, carrierOf(d, 1)),
      ...sameBytes(d, carrierOf(d, 0), carrierOf(d, 1), [
        ...carrierOf(d, 0),
        ...carrierOf(d, 1),
        { op: "object.same" },
      ]),
      ...byteLengthOf(d, carrierOf(d, 1)),
      get(3),
      { op: "i32.trunc_sat_f64_u" },
      { op: "i32.lt_u" },
      { op: "i32.or" },
      { op: "if", blockType: empty, then: d.throwTypeError(REALM_BUFFER_LITERALS.slice) },
      ...detachedTypeErrorWhere(d, detached(d, carrierOf(d, 0))),
      ...copyBytes(
        d,
        [carrierOf(d, 1), [i32(0)]],
        [carrierOf(d, 0), [get(2), { op: "i32.trunc_sat_f64_u" }]],
        [get(3), ...(d.viewByteLength === undefined ? [] : left), { op: "i32.trunc_sat_f64_u" }],
      ),
    ],
  };
}
