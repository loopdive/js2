// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9490) The search of a typed array's bytes for a Number, which reads no element as a value of any kind. */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { TYPED_ARRAY_ELEMENTS, TYPED_ARRAY_SEARCH, type ViewElement } from "../../contracts/realm-buffer-family.js";
import {
  blockLoop,
  equals,
  f64Const as f64,
  localGet as get,
  i32Const as i32,
  i64Const as i64,
  ifEmpty,
  localSlotTable,
  nullableRef,
  localSet as set,
  localTee as tee,
} from "./emit-idioms.js";
import {
  type Definition,
  type RealmBufferOperands,
  byElement,
  carrierLocal,
  carrierOf,
  elementSize,
  inSharedMemory,
  LITTLE_ENDIAN,
  readBits,
  slotOf,
} from "./realm-buffer-bodies.js";
import { elementStartAt, liveElementCount } from "./realm-typed-array-bodies.js";
import { find } from "./sequence-scans.js";

const [TYPED_ARRAY, NUMBER, FIRST, LENGTH, SEARCH] = [0, 1, 2, 3, 4];
const I32 = { kind: "i32" } as const;
type FloatElement = Extract<ViewElement, `Float${string}`>;
const isFloat = (element: ViewElement): element is FloatElement => element.startsWith("Float");
const MISS: NeutralInstr[] = [f64(-1), { op: "return" }];

/** Whether both the Number asked for and the one in `held` are NaN. */
const bothNaN = (held: number): NeutralInstr[] => [
  ...[held, NUMBER].flatMap<NeutralInstr>((number) => [get(number), get(number), { op: "f64.ne" }]),
  { op: "i32.and" },
];

/** The variables behind the parameters. */
const searchLocals = (d: RealmBufferOperands) =>
  localSlotTable(5, {
    view: carrierLocal(d, "view"),
    element: { name: "element", type: I32 },
    size: { name: "size", type: I32 },
    count: { name: "count", type: I32 },
    index: { name: "index", type: I32 },
    // The first byte of the element to look at, the way to the next one, and where that way ends.
    byte: { name: "byte", type: I32 },
    step: { name: "step", type: I32 },
    end: { name: "end", type: I32 },
    bits: { name: "bits", type: { kind: "i64" } },
    held: { name: "held", type: { kind: "f64" } },
    a: { name: "bytes", type: nullableRef(d.bytesTypeIdx) },
    aStart: { name: "bytesStart", type: I32 },
    place: { name: "place", type: I32 },
    last: { name: "last", type: I32 },
    wanted: { name: "wanted", type: I32 },
  });

/**
 * Moves `byte` in steps of `step` to the first element that is wanted, whose bits as an integer are in `bits`; the
 * function answers -1 where there is none before `end`.
 */
function toWantedElement(d: RealmBufferOperands, at: ReturnType<typeof searchLocals>["at"]): NeutralInstr[] {
  const { view, element, size, index, byte, step, end, bits, held } = at;
  /** Goes on behind it once `byte` is at an element for which `test` holds. */
  const oneByOne = (test: NeutralInstr[]): NeutralInstr =>
    blockLoop<NeutralInstr>([
      ...test,
      { op: "br_if", depth: 1 },
      get(byte),
      get(step),
      { op: "i32.add" },
      tee(byte),
      get(end),
      { op: "i32.ne" },
      { op: "br_if", depth: 0 },
      ...MISS,
    ]);
  const amongFloats = (name: FloatElement): NeutralInstr[] =>
    byElement([], { kind: "empty" }, [name])((layout) => [
      oneByOne([
        ...layout.decode(readBits(d, view, byte, layout.size, LITTLE_ENDIAN)),
        tee(held),
        get(NUMBER),
        { op: "f64.eq" },
        ...bothNaN(held),
        { op: "i32.or" },
      ]),
    ]);
  const amongIntegers = (bytes: number): NeutralInstr[] => [
    oneByOne([...readBits(d, view, byte, bytes, LITTLE_ENDIAN), get(bits), { op: "i64.eq" }]),
  ];
  const amongBytesUpwards: NeutralInstr[] = [
    get(view),
    slotOf(d, "data"),
    get(byte),
    get(end),
    get(byte),
    { op: "i32.sub" },
    get(bits),
    { op: "i32.wrap_i64" },
    find(d.bytesTypeIdx, at),
    tee(index),
    i32(0),
    { op: "i32.lt_s" },
    ifEmpty(MISS),
    get(byte),
    get(index),
    { op: "i32.add" },
    set(byte),
  ];
  const upwards = inSharedMemory(d, view, { kind: "empty" }, () => amongIntegers(1), amongBytesUpwards);
  const amongIntegersOfSize: NeutralInstr[] = [
    ...equals(size, 4),
    ifEmpty(amongIntegers(4), [
      ...equals(size, 2),
      ifEmpty(amongIntegers(2), [...equals(step, 1), ifEmpty(upwards, amongIntegers(1))]),
    ]),
  ];
  return TYPED_ARRAY_ELEMENTS.reduce<NeutralInstr[]>(
    (others, name, selector) =>
      isFloat(name) ? [...equals(element, selector), ifEmpty(amongFloats(name), others)] : others,
    amongIntegersOfSize,
  );
}

/**
 * `js.object.typed-array-search(typedArray, number, first, length, search) -> index`: the index of the first element
 * from `first` on (down to 0 for lastIndexOf) that equals `number`, else -1. For includes, NaN equals NaN. `length` is
 * the number of elements before the program calculated the integer `first`: the elements an array has got since do not
 * count, and those it has lost equal no Number.
 *
 * The Number is written as the array would hold it. Where it reads back as another one, no element equals it. Integers
 * are then compared by their bits, and floats are read, as they have two zeros and many NaNs.
 */
export function buildTypedArraySearchDefinition(d: RealmBufferOperands): Definition {
  const { at, locals } = searchLocals(d);
  const { view, element, size, count, index, byte, step, end, bits, held } = at;
  const byteOf = (place: NeutralInstr[]) => elementStartAt(d, [get(view)], place, get(size));
  return {
    locals,
    body: [
      ...carrierOf(d, TYPED_ARRAY),
      tee(view),
      slotOf(d, "element"),
      tee(element),
      // An array of BigInts holds no Number.
      i32(TYPED_ARRAY_ELEMENTS.length),
      { op: "i32.ge_u" },
      ifEmpty(MISS),
      ...elementSize(d, [get(element)]),
      set(size),
      ...liveElementCount(d, [get(view)]),
      { op: "f64.convert_i32_s" },
      get(LENGTH),
      { op: "f64.min" },
      { op: "i32.trunc_sat_f64_s" },
      set(count),
      get(FIRST),
      { op: "i32.trunc_sat_f64_s" },
      set(index),
      ...equals(SEARCH, TYPED_ARRAY_SEARCH.lastIndexOf),
      ifEmpty<NeutralInstr>(
        [
          // The array may have become shorter.
          get(index),
          get(count),
          { op: "i32.ge_s" },
          ifEmpty<NeutralInstr>([get(count), i32(1), { op: "i32.sub" }, set(index)]),
          i32(0),
          get(size),
          { op: "i32.sub" },
          set(step),
          ...byteOf([i32(-1)]),
          set(end),
        ],
        [get(size), set(step), ...byteOf([get(count)]), set(end)],
      ),
      get(index),
      get(count),
      { op: "i32.ge_u" },
      ifEmpty(MISS),
      ...byteOf([get(index)]),
      set(byte),
      ...byElement(
        [get(element)],
        { kind: "empty" },
        TYPED_ARRAY_ELEMENTS,
      )((layout) => [
        ...layout.encode(NUMBER),
        i64(BigInt.asIntN(64, (1n << BigInt(8 * layout.size)) - 1n)),
        { op: "i64.and" },
        set(bits),
        ...layout.decode([get(bits)]),
        set(held),
      ]),
      get(held),
      get(NUMBER),
      { op: "f64.ne" },
      ...bothNaN(held),
      ...equals(SEARCH, TYPED_ARRAY_SEARCH.includes),
      { op: "i32.and" },
      { op: "i32.eqz" },
      { op: "i32.and" },
      ifEmpty(MISS),
      ...toWantedElement(d, at),
      get(byte),
      get(view),
      slotOf(d, "byteOffset"),
      { op: "i32.sub" },
      get(size),
      { op: "i32.div_u" },
      { op: "f64.convert_i32_s" },
    ],
  };
}
