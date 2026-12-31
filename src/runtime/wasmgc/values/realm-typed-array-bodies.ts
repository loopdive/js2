// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7978) The bodies of the realm's TypedArray constructors (§23.2): a TypedArray is the buffer family's carrier
 * (`realm-buffer-bodies.ts`) with the `typedArray` brand and its element type in the slot `element`, a
 * view of a whole number of elements on its ArrayBuffer. Its elements are its window's bytes in little-endian order,
 * the order every host this compiler targets uses (§25.1.3.10 step 7 leaves it to the implementation).
 *
 * The caller has run every step that can call the program (ToIndex's ToNumber, an element's ToNumber, the source's
 * reads); these bodies own the steps on the slots and throw the RangeErrors of a length or window the buffer cannot
 * hold. The integer-indexed exotic object's internal methods are `realm-typed-array-access.ts`.
 */
import type { BlockType, FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import {
  TYPED_ARRAY_ELEMENTS,
  realmArrayElements,
  type BigIntElement,
  type ViewElement,
  MAX_BYTE_LENGTH,
} from "../../contracts/realm-buffer-family.js";
import { f64Const as f64, i32Const as i32, localGet as get, localSet as set } from "./emit-idioms.js";
import {
  allocate,
  byteBufferOf,
  byteLengthOf,
  byElement,
  bySelector,
  carrierLocal,
  TRACKS_LENGTH,
  carrierOf,
  detachedTypeErrorWhere,
  elementCount,
  elementSize,
  setSlot,
  slotOf,
  isBranded,
  LITTLE_ENDIAN,
  rangeErrorWhere,
  readBits,
  detached,
  resizable,
  viewOutOfBounds,
  viewLength,
  viewedBuffer,
  writeBits,
  type CarrierOperands,
  type Definition,
  type ElementLayout,
  type RealmBufferOperands,
  type SomeElements,
} from "./realm-buffer-bodies.js";
import { whereViewsImmutable } from "./realm-immutable-buffer-bodies.js";
import { readHeldByte, writeHeldByte } from "./typed-array-held-bytes.js";

type HeldElement = ViewElement | BigIntElement;
export interface RealmTypedArrayOperands extends RealmBufferOperands {
  /** The global holding each held TypedArray constructor's prototype once the realm is initialized, by selector. */
  readonly typedArrayPrototypes: ReadonlyMap<HeldElement, number>;
  /** The realm's `undefined`, and its string literal `text`. */
  readonly undefinedValue: NeutralInstr[];
  readonly text: (text: string) => NeutralInstr[];
}

/** Each TypedArray's builtinTag (§23.2.3.38), by element type. */
const tagOf = (element: HeldElement): string => `[object ${element}Array]`;

/** The messages these bodies throw: V8's, without the numbers V8 splices in. */
const MESSAGES = [
  "Invalid typed array length",
  "Start offset of the typed array should be a multiple of its element size",
  "Byte length of the typed array should be a multiple of its element size",
  "Start offset is outside the bounds of the buffer",
  "Invalid typed array index",
] as const;
/** (#8902) The TypeErrors of Object.seal and Object.freeze of a TypedArray with elements. */
export const INTEGRITY = {
  sealed: "Cannot seal array buffer views with elements",
  frozen: "Cannot freeze array buffer views with elements",
} as const;
const [LENGTH, OFFSET_ALIGNMENT, LENGTH_ALIGNMENT, OFFSET] = MESSAGES;
/** (#8902) The TypeError of a data define of an index the TypedArray has not. */
export const ELEMENT_INDEX = MESSAGES[4];
/**
 * What these bodies throw and answer in a realm that holds the BigInt arrays or (`bigints` false) does not, and that
 * sets integrity levels or (`integrity` false) does not.
 */
export function realmTypedArrayLiterals(bigints: boolean, integrity: boolean): readonly string[] {
  const elements = realmArrayElements(bigints);
  return [
    ...MESSAGES,
    ...(integrity ? Object.values(INTEGRITY) : []),
    ...elements.map(tagOf),
    ...elements.map((element) => `${element}Array`),
  ];
}

const empty = { kind: "empty" } as const;
const value = (type: ValType): BlockType => ({ kind: "val", type });
const I32: ValType = { kind: "i32" };

/** The externref `arm` pushes for the held element type whose selector `selector` pushes. */
const ofHeldElement = (
  d: RealmTypedArrayOperands,
  selector: NeutralInstr[],
  arm: (element: HeldElement) => NeutralInstr[],
) => bySelector(selector, value({ kind: "externref" }), [...d.typedArrayPrototypes.keys()], arm);

/** A fresh TypedArray of `element` (the arg local) on `buffer` (an externref local) from `offset` (an i32). */
const typedArrayOn = (
  d: RealmTypedArrayOperands,
  element: number,
  buffer: number,
  offset: NeutralInstr[],
  byteLength: NeutralInstr[],
) =>
  allocate(
    d,
    ofHeldElement(d, [get(element)], (name) => [{ op: "global.get", index: d.typedArrayPrototypes.get(name)! }]),
    REALM_BRAND.typedArray,
    [...carrierOf(d, buffer), slotOf(d, "data"), get(buffer), ...offset, ...byteLength],
    [get(element)],
  );

/**
 * `js.object.create-typed-array(length, element) -> typedArray`: AllocateTypedArray with a length (§23.2.5.1.1), on a
 * fresh zero-filled ArrayBuffer of its byte length, the RangeError past the realm's longest buffer.
 */
export function buildTypedArrayCreateDefinition(d: RealmTypedArrayOperands): Definition {
  const [length, element, byteLength, buffer] = [0, 1, 2, 3];
  return {
    locals: [
      { name: "byteLength", type: I32 },
      { name: "buffer", type: { kind: "externref" } },
    ],
    body: [
      ...rangeErrorWhere(
        d,
        [
          get(length),
          ...elementSize(d, [get(element)]),
          { op: "f64.convert_i32_s" },
          { op: "f64.mul" },
          f64(MAX_BYTE_LENGTH),
          { op: "f64.gt" },
        ],
        LENGTH,
      ),
      get(length),
      { op: "i32.trunc_sat_f64_s" },
      ...elementSize(d, [get(element)]),
      { op: "i32.mul" },
      set(byteLength),
      ...byteBufferOf(d, "arrayBuffer", [get(byteLength)]),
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
export function buildTypedArrayViewDefinition(d: RealmTypedArrayOperands): Definition {
  const [buffer, offset, element] = [0, 1, 2];
  return {
    locals: [],
    body: [
      ...rangeErrorWhere(
        d,
        [
          get(offset),
          ...elementSize(d, [get(element)]),
          { op: "f64.convert_i32_s" },
          { op: "f64.div" },
          { op: "f64.trunc" },
          get(offset),
          ...elementSize(d, [get(element)]),
          { op: "f64.convert_i32_s" },
          { op: "f64.div" },
          { op: "f64.ne" },
        ],
        OFFSET_ALIGNMENT,
      ),
      ...typedArrayOn(d, element, buffer, [get(offset), { op: "i32.trunc_sat_f64_s" }], [i32(0)]),
    ],
  };
}

/**
 * `js.object.typed-array-length(view, length)`: the window of the fresh view (§23.2.5.1.3 steps 9-13), the TypeError
 * where its buffer is detached, to the buffer's end where `length` is NaN (absent), else of `length` elements, each a
 * RangeError past the buffer. (#8692) An absent length on a resizable buffer follows it, whatever its alignment.
 */
export function buildTypedArrayLengthDefinition(d: RealmTypedArrayOperands): Definition {
  const [length, view, bufferLength, offset, size] = [1, 2, 3, 4, 5];
  const asF64 = (local: number): NeutralInstr[] => [get(local), { op: "f64.convert_i32_u" }];
  const offsetInBuffer = rangeErrorWhere(d, [get(offset), get(bufferLength), { op: "i32.gt_u" }], OFFSET);
  const toEnd: NeutralInstr[] = [
    ...rangeErrorWhere(d, [get(bufferLength), get(size), { op: "i32.rem_u" }], LENGTH_ALIGNMENT),
    ...offsetInBuffer,
    get(bufferLength),
    get(offset),
    { op: "i32.sub" },
  ];
  const following: NeutralInstr[] = [
    ...resizable(d, viewedBuffer(d, [get(view)])),
    { op: "if", blockType: value(I32), then: [...offsetInBuffer, i32(TRACKS_LENGTH)], else: toEnd },
  ];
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
      ...detachedTypeErrorWhere(d, detached(d, viewedBuffer(d, [get(view)]))),
      ...byteLengthOf(d, viewedBuffer(d, carrierOf(d, 0))),
      set(bufferLength),
      get(view),
      slotOf(d, "byteOffset"),
      set(offset),
      ...elementSize(d, [get(view), slotOf(d, "element")]),
      set(size),
      get(view),
      get(length),
      get(length),
      { op: "f64.ne" },
      {
        op: "if",
        blockType: value(I32),
        then: d.viewByteLength === undefined ? toEnd : following,
        else: [
          ...rangeErrorWhere(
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
            LENGTH,
          ),
          get(length),
          { op: "i32.trunc_sat_f64_s" },
          get(size),
          { op: "i32.mul" },
        ],
      },
      setSlot(d, "byteLength"),
    ],
  };
}

/**
 * IsValidIntegerIndex (§10.4.5.14, an i32) of the f64 local `index` (an integer, or -1 for a key past the elements;
 * never NaN) on the TypedArray carrier `view` pushes: (#8168) none is valid where it is out of bounds. As an unsigned
 * number -1 is past every array, and so is what an index beyond the i32 range saturates to: the realm's buffers are
 * shorter than 2^30.
 */
export const isValidIndex = (d: CarrierOperands, view: NeutralInstr[], index: number): NeutralInstr[] =>
  isValidPlace(d, view, [get(index), { op: "i32.trunc_sat_f64_s" }]);
/** {@link isValidIndex} of the i32 that `place` pushes. */
const isValidPlace = (d: CarrierOperands, view: NeutralInstr[], place: NeutralInstr[]): NeutralInstr[] => [
  ...viewOutOfBounds(d, view),
  { op: "i32.eqz" },
  ...isInWindow(d, view, place),
  { op: "i32.and" },
];
/** {@link isValidPlace} on a TypedArray that is not out of bounds. */
const isInWindow = (d: CarrierOperands, view: NeutralInstr[], place: NeutralInstr[]): NeutralInstr[] => [
  ...place,
  ...elementCount(d, view),
  { op: "i32.lt_u" },
];

/**
 * The position in the byte array (an i32) of the first byte of the element of `size` bytes at the i32 `place` of the
 * TypedArray carrier `view` pushes.
 */
export const elementStartAt = (
  d: CarrierOperands,
  view: NeutralInstr[],
  place: NeutralInstr[],
  size: NeutralInstr,
): NeutralInstr[] => [...view, slotOf(d, "byteOffset"), ...place, size, { op: "i32.mul" }, { op: "i32.add" }];
/** {@link elementStartAt} the f64 `index`, a valid integer index. */
export const elementStart = (
  d: CarrierOperands,
  view: NeutralInstr[],
  index: NeutralInstr[],
  size: NeutralInstr,
): NeutralInstr[] => elementStartAt(d, view, [...index, { op: "i32.trunc_sat_f64_u" }], size);

/** The locals of an access of one element: the TypedArray's carrier, the element's index and its first byte's position. */
interface ElementLocals {
  readonly view: number;
  readonly place: number;
  readonly start: number;
}

/** Compute the byte position for each layout. If only the byte bound is known,
 * the arm must check the element index before accessing memory at `start`. */
const elementArms = (
  d: RealmTypedArrayOperands,
  { view, place, start }: ElementLocals,
  blockType: BlockType,
  arm: (layout: ElementLayout) => NeutralInstr[],
  some?: SomeElements,
): NeutralInstr[] =>
  byElement(
    [get(view), slotOf(d, "element")],
    blockType,
    TYPED_ARRAY_ELEMENTS,
    some,
  )((layout) => [...elementStartAt(d, [get(view)], [get(place)], i32(layout.size)), set(start), ...arm(layout)]);

/** Fail the numeric probe for an invalid view or an unsigned index outside the given limit. */
const missPast = (place: number, limit: NeutralInstr[], invalid?: NeutralInstr[]): NeutralInstr[] => [
  ...(invalid ?? []),
  get(place),
  ...limit,
  { op: "i32.ge_u" },
  ...(invalid ? [{ op: "i32.or" } as const] : []),
  { op: "if", blockType: empty, then: [f64(NaN), { op: "return" }] },
];

/** The full reader receives a valid index. At a numeric site the view's byte bound
 * already covers one-byte elements. Wider elements need the tighter bound before the load. */
const readElement = (
  d: RealmTypedArrayOperands,
  at: ElementLocals,
  site?: SomeElements & { byteLength: number },
): NeutralInstr[] =>
  elementArms(
    d,
    at,
    value({ kind: "f64" }),
    ({ size, decode }) => [
      ...(site && size > 1
        ? missPast(at.place, [get(site.byteLength), i32(Math.log2(size)), { op: "i32.shr_u" }])
        : []),
      ...decode(readBits(d, at.view, at.start, size, LITTLE_ENDIAN)),
    ],
    site,
  );

const PLACE: LocalDef = { name: "place", type: I32 };
const START: LocalDef = { name: "start", type: I32 };
const BITS: LocalDef = { name: "bits", type: { kind: "i64" } };

/** Leaves with `answer` where the TypedArray carrier in the local `view` holds BigInts, in a realm that has such. */
export const unlessNumbers = (d: RealmTypedArrayOperands, view: number, answer: NeutralInstr): NeutralInstr[] =>
  d.typedArrayPrototypes.size > TYPED_ARRAY_ELEMENTS.length
    ? [...holdsBigInts(d, [get(view)]), { op: "if", blockType: empty, then: [answer, { op: "return" }] }]
    : [];

/**
 * `(view, place) -> number`: the element of the TypedArray carrier `view` at the valid index `place` (an i32), NaN where
 * it is a BigInt.
 */
export const buildElementReadDefinition = (d: RealmTypedArrayOperands): Definition => {
  const at: ElementLocals = { view: 0, place: 1, start: 2 };
  return { locals: [START], body: [...unlessNumbers(d, at.view, f64(NaN)), ...readElement(d, at)] };
};

/** Leaves with `invalid` where the i32 `place` is no valid index of the TypedArray carrier in the local `view`. */
const unlessValidPlace = (
  d: RealmTypedArrayOperands,
  { view, place }: Pick<ElementLocals, "view" | "place">,
  invalid: NeutralInstr[],
  isValid = isValidPlace,
): NeutralInstr[] => [
  ...isValid(d, [get(view)], [get(place)]),
  { op: "i32.eqz" },
  { op: "if", blockType: empty, then: [...invalid, { op: "return" }] },
];

/**
 * `(typedArray, index) -> value`: TypedArrayGetElement (§10.4.5.15) of the realm TypedArray `typedArray` at the f64
 * `index` (an integer, or -1 for a key past the elements): the boxed Number of its element, `undefined` where the
 * index is invalid.
 */
export function buildTypedArrayGetDefinition(d: NumberElementOperands): Definition {
  const [index, view, place] = [1, 2, 3];
  return {
    locals: [carrierLocal(d, "view"), PLACE],
    body: [
      ...carrierOf(d, 0),
      set(view),
      get(index),
      { op: "i32.trunc_sat_f64_s" },
      set(place),
      ...unlessValidPlace(d, { view, place }, d.undefinedValue),
      get(view),
      get(place),
      { op: "call", funcIdx: d.readElement },
      { op: "call", funcIdx: d.boxNumber },
    ],
  };
}

/**
 * `js.object.typed-array-set(typedArray, index, number)`: TypedArraySetElement (§10.4.5.16) of a Number already
 * converted: the element's bytes where the f64 `index` is a valid integer index, else nothing.
 */
export const buildTypedArraySetDefinition = (d: NumberElementOperands): Definition => ({
  locals: [],
  body: [get(0), get(1), get(2), { op: "call", funcIdx: d.writeNumber }, { op: "drop" }],
});

/** Whether (an i32) the [[ContentType]] of the TypedArray carrier `view` pushes is BigInt. */
export const holdsBigInts = (d: CarrierOperands, view: NeutralInstr[]): NeutralInstr[] => [
  ...view,
  slotOf(d, "element"),
  i32(TYPED_ARRAY_ELEMENTS.length),
  { op: "i32.ge_u" },
];

/** What the functions that read or write one Number element ask and call. */
export interface NumberElementOperands extends RealmTypedArrayOperands {
  /** {@link buildElementReadDefinition}. */
  readonly readElement: FuncHandle;
  /** {@link buildWriteNumberDefinition}. */
  readonly writeNumber: FuncHandle;
  /** The realm's ordinary array, where it holds one. */
  readonly denseArrayTypeIdx?: number;
}

/**
 * The element types that the read at a site finds without a call: those that programs index one by one most. With an arm
 * for every type an engine would not inline the contract.
 */
const DIRECT_READS = ["Uint8", "Int32", "Uint32", "Float64"] as const;

/**
 * Checks the brand and integer conversion. Each caller checks its own bound on `place`.
 */
const integerIndexOr = (
  d: NumberElementOperands,
  { view, place }: Pick<ElementLocals, "view" | "place">,
  none: NeutralInstr,
): NeutralInstr[] => {
  const [object, index] = [0, 1];
  const leave: NeutralInstr = { op: "if", blockType: empty, then: [none, { op: "return" }] };
  return [
    ...isBranded(d, object, REALM_BRAND.typedArray),
    { op: "i32.eqz" },
    leave,
    get(index),
    { op: "i32.trunc_sat_f64_s" },
    { op: "local.tee", index: place },
    { op: "f64.convert_i32_s" },
    get(index),
    { op: "f64.ne" },
    leave,
    ...carrierOf(d, object),
    set(view),
  ];
};

/**
 * `js.object.typed-array-read-number(object, index) -> number` (#9058): the Number element of `object`, where it is a
 * TypedArray that has one at the f64 `index`, else NaN. An element that is NaN looks like none: the caller then takes
 * the general way.
 */
export function buildReadNumberContract(d: NumberElementOperands): Definition {
  const at: ElementLocals = { view: 2, place: 3, start: 4 };
  const { view, place } = at;
  const byteLength = 5;
  const bytes = [get(byteLength)];
  return {
    locals: [carrierLocal(d, "view"), PLACE, START, { name: "byteLength", type: I32 }],
    body: [
      ...integerIndexOr(d, at, f64(NaN)),
      ...viewLength(d, [get(view)]),
      set(byteLength),
      ...missPast(place, bytes, viewOutOfBounds(d, [get(view)], bytes)),
      ...readElement(d, at, {
        byteLength,
        elements: DIRECT_READS,
        otherwise: [
          ...missPast(place, elementCount(d, [get(view)], bytes)),
          get(view),
          get(place),
          { op: "call", funcIdx: d.readElement },
        ],
      }),
    ],
  };
}

/**
 * (#9058) `(object, index, number) -> written`: the write of the Number to the element of `object`, where it is a
 * TypedArray that has one at the f64 `index`.
 */
export function buildWriteNumberDefinition(d: NumberElementOperands): Definition {
  const at = { number: 2, view: 3, place: 4, start: 5, bits: 6 };
  const { view } = at;
  return {
    locals: [carrierLocal(d, "view"), PLACE, START, BITS],
    body: [
      ...integerIndexOr(d, at, i32(0)),
      ...unlessValidPlace(d, at, [i32(0)]),
      ...unlessNumbers(d, view, i32(0)),
      ...whereViewsImmutable(d, [get(view)], [i32(0), { op: "return" }]),
      ...writeElement(d, at),
      i32(1),
    ],
  };
}

/** Writes the Number in the local `number` to the element at the valid index `place`. */
const writeElement = (
  d: RealmTypedArrayOperands,
  at: ElementLocals & { readonly number: number; readonly bits: number },
): NeutralInstr[] =>
  elementArms(d, at, empty, ({ size, encode }) => [
    ...encode(at.number),
    set(at.bits),
    ...writeBits(d, at.view, at.start, size, at.bits, LITTLE_ENDIAN),
  ]);

/**
 * (#9680) `js.object.typed-array-held-read(elements, index: i32) -> number`: the element of what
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

/** (#9680) `js.object.typed-array-held-write(elements, index: i32, number)`: the write of it, if there is one. */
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

/**
 * `js.object.typed-array-write-number`: {@link buildWriteNumberDefinition}, or 0 at once for an ordinary array. The
 * contract is short enough for an engine to inline it, so a write to an ordinary array makes no call for it.
 */
export const buildWriteNumberContract = (d: NumberElementOperands): Definition => {
  const write: NeutralInstr[] = [get(0), get(1), get(2), { op: "call", funcIdx: d.writeNumber }];
  return {
    locals: [],
    body:
      d.denseArrayTypeIdx === undefined
        ? write
        : [
            get(0),
            { op: "value.to_object" },
            { op: "object.is", type: d.denseArrayTypeIdx },
            { op: "if", blockType: value(I32), then: [i32(0)], else: write },
          ],
  };
};

/** %TypedArray%.prototype [ @@toStringTag ] reads the internal name even after detachment. */
export function buildTypedArrayNameGetter(d: RealmTypedArrayOperands): Definition {
  return {
    locals: [],
    body: [
      ...isBranded(d, 0, REALM_BRAND.typedArray),
      {
        op: "if",
        blockType: value({ kind: "externref" }),
        then: ofHeldElement(d, [...carrierOf(d, 0), slotOf(d, "element")], (element) => d.text(`${element}Array`)),
        else: d.undefinedValue,
      },
    ],
  };
}

/** `js.object.typed-array-tag(typedArray) -> tag`: its builtinTag, `[object <[[TypedArrayName]]>]` (§23.2.3.38). */
export function buildTypedArrayTagDefinition(d: RealmTypedArrayOperands): Definition {
  return {
    locals: [],
    body: ofHeldElement(d, [...carrierOf(d, 0), slotOf(d, "element")], (element) => d.text(tagOf(element))),
  };
}

/** The number of elements (an i32) of the TypedArray carrier `view` pushes, 0 where it is out of bounds. */
export const liveElementCount = (d: CarrierOperands, view: NeutralInstr[]): NeutralInstr[] => [
  i32(0),
  ...elementCount(d, view),
  ...viewOutOfBounds(d, view),
  { op: "select" },
];

/**
 * (#8070) `js.object.typed-array-count(typedArray) -> length`: its [[ArrayLength]], a Number, converted as the `length`
 * getter's (`buildBufferGetterDefinition`), (#8168) 0 where it is out of bounds: the length `subarray` takes for its
 * source then (§23.2.3.30 step 6), as the `length` getter answers; every other caller tests the bounds first and
 * throws. Named for the count, as `js.object.typed-array-length` is the constructor's step that sets a fresh view's
 * window.
 */
export function buildTypedArrayCountDefinition(d: RealmTypedArrayOperands): Definition {
  return {
    locals: [],
    body: [...liveElementCount(d, carrierOf(d, 0)), { op: "f64.convert_i32_s" }],
  };
}

/**
 * (#8168) `js.object.typed-array-out-of-bounds(typedArray) -> outOfBounds`: IsTypedArrayOutOfBounds (§10.4.5.12).
 */
export function buildTypedArrayOutOfBoundsDefinition(d: RealmTypedArrayOperands): Definition {
  return { locals: [], body: viewOutOfBounds(d, carrierOf(d, 0)) };
}

/** (#8098) `js.object.typed-array-element(typedArray) -> element`: its element type, as `create-typed-array` takes. */
export function buildTypedArrayElementDefinition(d: RealmTypedArrayOperands): Definition {
  return { locals: [], body: [...carrierOf(d, 0), slotOf(d, "element")] };
}

/** (#8098) `js.object.typed-array-buffer(typedArray) -> buffer`: its [[ViewedArrayBuffer]]. */
export function buildTypedArrayBufferDefinition(d: RealmTypedArrayOperands): Definition {
  return { locals: [], body: [...carrierOf(d, 0), slotOf(d, "buffer")] };
}

/**
 * (#8098) `js.object.typed-array-byte-offset(typedArray, index) -> byteOffset`: the byte offset in its buffer of the
 * element at `index`, an integral Number no greater than its [[ArrayLength]]: [[ByteOffset]] + `index` × its element
 * size.
 */
export function buildTypedArrayByteOffsetDefinition(d: RealmTypedArrayOperands): Definition {
  return {
    locals: [],
    body: [
      ...carrierOf(d, 0),
      slotOf(d, "byteOffset"),
      { op: "f64.convert_i32_s" },
      get(1),
      ...elementSize(d, [...carrierOf(d, 0), slotOf(d, "element")]),
      { op: "f64.convert_i32_s" },
      { op: "f64.mul" },
      { op: "f64.add" },
    ],
  };
}
