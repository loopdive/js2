// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8536) The realm's arrays: a subtype of the ordinary object whose elements lie in a sequence as long as the array is
 * *dense*. A dense array is extensible, its own index properties are exactly 0 to `size - 1`, each a writable,
 * enumerable and configurable data property that is in the sequence and not in the table, and its `length` is writable
 * and a small integer, at least `size`. An index from `size` to `length - 1` is a hole.
 *
 * Whatever does not fit makes the array an ordinary one for good: {@link buildDenseArrayExpose} moves the elements into
 * the table and leaves no sequence behind. The search for an own entry does so on its own when it is asked for an element
 * ({@link buildDenseArrayFind}), so code that knows only the table never misses one. The same holds for an array that is
 * filling, which has holes (`filling-array-bodies.ts`).
 */
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY } from "../../../shared/contracts/ordinary-record-layout.js";
import type { FuncHandle, LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import {
  blockLoop,
  counterLoopInstrs,
  f64Const,
  i32Const,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "./emit-idioms.js";
import { knownDataEntry } from "./fresh-ordinary-record-body.js";
import { type KnownEntry, knownPropertyTable } from "./known-property-table.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { asOrdinaryObject, ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { filledStorageFields } from "./ordinary-object-storage-bodies.js";

/** The array's own fields, counted from {@link DenseArrayTypes.firstSlot}. */
const DENSE_ARRAY_SLOT = Object.freeze({
  elements: 0,
  size: 1,
  lengthEntry: 2,
  filling: 3,
  first: 4,
  count: 5,
} as const);

/** The length is a small integer, one more than the last index. */
export const LARGEST_DENSE_LENGTH = 2 ** 30 - 1;

export interface DenseArrayTypes {
  readonly arrayTypeIdx: TypeHandle;
  /** The sequence of the elements, each an externref. */
  readonly elementsTypeIdx: TypeHandle;
  readonly entryTypeIdx: TypeHandle;
  /** How many fields the program's ordinary object has: one more where the program has private elements. */
  readonly firstSlot: number;
}
export interface DenseArrayOperations extends DenseArrayTypes {
  /** {@link buildDenseArrayAppend}, `buildFillArray` and {@link buildIndexFreeChain}. */
  readonly append: FuncHandle;
  readonly fill: FuncHandle;
  readonly indexFreeChain: FuncHandle;
}
export type Definition = { locals: LocalDef[]; body: NeutralInstr[] };

const I32: ValType = { kind: "i32" };
export const nullable = (typeIdx: TypeHandle): ValType => ({ kind: "ref_null", typeIdx });
const call = (funcIdx: FuncHandle): NeutralInstr => ({ op: "call", funcIdx });
const leave: NeutralInstr = { op: "br_if", depth: 0 };

/** The array's own fields, behind those of the ordinary object. */
export const denseArraySlots = ({
  elementsTypeIdx,
  entryTypeIdx,
}: Pick<DenseArrayTypes, "elementsTypeIdx" | "entryTypeIdx">) => [
  { name: "[[Elements]]", type: nullable(elementsTypeIdx), mutable: true },
  { name: "[[Size]]", type: I32, mutable: true },
  { name: "[[LengthEntry]]", type: { kind: "ref" as const, typeIdx: entryTypeIdx }, mutable: false },
  { name: "[[Filling]]", type: nullable(elementsTypeIdx), mutable: true },
  { name: "[[First]]", type: I32, mutable: true },
  { name: "[[Count]]", type: I32, mutable: true },
];

/** The index of one of the array's own fields. No array ever changes `lengthEntry`, the entry of its `length`. */
export const denseArrayFieldIndex = (
  d: Pick<DenseArrayTypes, "firstSlot">,
  field: keyof typeof DENSE_ARRAY_SLOT,
): number => d.firstSlot + DENSE_ARRAY_SLOT[field];
/** `[array] -> [field]`: one of the array's own fields. */
export const denseArrayField = (d: DenseArrayTypes, field: keyof typeof DENSE_ARRAY_SLOT): NeutralInstr => ({
  op: "record.get",
  type: d.arrayTypeIdx,
  field: denseArrayFieldIndex(d, field),
});
/** `[array, field] -> []`: writes it. */
export const writeDenseArrayField = (
  d: DenseArrayTypes,
  field: Exclude<keyof typeof DENSE_ARRAY_SLOT, "lengthEntry">,
): NeutralInstr => ({
  op: "record.set",
  type: d.arrayTypeIdx,
  field: denseArrayFieldIndex(d, field),
});

/** `[array] -> [i32]`: the length of a dense array. */
export const denseLength = (d: DenseArrayTypes): NeutralInstr[] => [
  denseArrayField(d, "lengthEntry"),
  { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
  { op: "object.as", type: SMALL_INTEGER },
  { op: "integer.unbox" },
];
/** Writes the i32 `length` pushes as the length of the dense array `array` pushes. */
const storeDenseLength = (
  d: DenseArrayTypes,
  array: readonly NeutralInstr[],
  length: readonly NeutralInstr[],
): NeutralInstr[] => [
  ...array,
  denseArrayField(d, "lengthEntry"),
  ...length,
  { op: "integer.box" },
  { op: "record.set", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
];
/** The same for the dense array in the local `array`. */
export const writeDenseLength = (d: DenseArrayTypes, array: number, length: readonly NeutralInstr[]): NeutralInstr[] =>
  storeDenseLength(d, [get(array)], length);

/**
 * Leaves the enclosing block unless the object that `object` pushes is a dense array, which goes to the local `array`
 * and its elements to the local `elements`.
 */
export const requireDense = (
  d: DenseArrayTypes,
  object: readonly NeutralInstr[],
  { array, elements }: { readonly array: number; readonly elements: number },
): NeutralInstr[] => [
  ...object,
  { op: "object.is", type: d.arrayTypeIdx },
  { op: "i32.eqz" },
  leave,
  ...object,
  { op: "object.as", type: d.arrayTypeIdx },
  tee(array),
  denseArrayField(d, "elements"),
  tee(elements),
  { op: "object.is_null" },
  leave,
];
/** The locals {@link requireDense} writes, from `first` on. */
export const denseLocals = (d: DenseArrayTypes, first: number) => ({
  at: { array: first, elements: first + 1 },
  locals: [
    { name: "array", type: nullable(d.arrayTypeIdx) },
    { name: "elements", type: nullable(d.elementsTypeIdx) },
  ] satisfies LocalDef[],
});

/**
 * `otherwise`, which leaves, unless the array in the local `array` is filling and holds an element at the index in the
 * local `index`. The sequence goes to the local `filling`, and the element's place in it to the local `index`.
 */
export const requireFillingElement = (
  d: DenseArrayTypes,
  { array, filling, index }: Readonly<Record<"array" | "filling" | "index", number>>,
  otherwise: NeutralInstr[],
): NeutralInstr[] => [
  get(array),
  denseArrayField(d, "filling"),
  tee(filling),
  { op: "object.is_null" },
  ifEmpty(otherwise),
  get(index),
  get(array),
  denseArrayField(d, "first"),
  { op: "i32.sub" },
  tee(index),
  get(filling),
  { op: "sequence.length" },
  { op: "i32.ge_u" },
  ifEmpty(otherwise),
  get(filling),
  get(index),
  { op: "sequence.get", type: d.elementsTypeIdx },
  { op: "object.is_null" },
  ifEmpty(otherwise),
];

/** `(object: ref, key) -> entry`: the answer of the search for an own entry that found none in the table of an array. */
export function buildDenseArrayFind(
  d: DenseArrayTypes & {
    /** The index of an array index key `(key) -> i64`, -1 for any other key. */
    readonly arrayIndex: FuncHandle;
    readonly expose: FuncHandle;
    readonly findOwn: FuncHandle;
  },
): Definition {
  const at = { index: 2, filling: 3, array: 4 };
  return {
    locals: [
      { name: "index", type: I32 },
      { name: "filling", type: nullable(d.elementsTypeIdx) },
      { name: "array", type: nullable(d.arrayTypeIdx) },
    ],
    body: [
      get(1),
      call(d.arrayIndex),
      { op: "i32.wrap_i64" },
      tee(at.index), // That of no index, -1, is above every size.
      get(0),
      { op: "object.as", type: d.arrayTypeIdx },
      tee(at.array),
      denseArrayField(d, "size"),
      { op: "i32.ge_u" },
      ifEmpty(requireFillingElement(d, at, [{ op: "object.null", type: d.entryTypeIdx }, { op: "return" }])),
      get(0),
      call(d.expose),
      get(0),
      get(1),
      call(d.findOwn),
    ],
  };
}

/** `(object: ref) -> ()`: the elements of a dense or filling array go into its table. Nothing for any other object. */
export function buildDenseArrayExpose(
  d: DenseArrayTypes & { readonly indexKey: FuncHandle; readonly defineData: FuncHandle },
): Definition {
  const { at, locals } = denseLocals(d, 1);
  const [size, index, filling] = [3, 4, 5];
  const element: NeutralInstr[] = [get(at.elements), get(index), { op: "sequence.get", type: d.elementsTypeIdx }];
  const forget = (field: "elements" | "filling"): NeutralInstr[] => [
    get(at.array),
    { op: "object.null", type: d.elementsTypeIdx },
    writeDenseArrayField(d, field),
  ];
  return {
    locals: [...locals, { name: "size", type: I32 }, { name: "index", type: I32 }, { name: "filling", type: I32 }],
    body: [
      get(0),
      { op: "object.is", type: d.arrayTypeIdx },
      { op: "i32.eqz" },
      ifEmpty([{ op: "return" }]),
      get(0),
      { op: "object.as", type: d.arrayTypeIdx },
      tee(at.array),
      denseArrayField(d, "size"),
      set(size),
      get(at.array),
      denseArrayField(d, "elements"),
      tee(at.elements),
      { op: "object.is_null" },
      tee(filling),
      ifEmpty([
        get(at.array),
        denseArrayField(d, "filling"),
        tee(at.elements),
        { op: "object.is_null" },
        ifEmpty([{ op: "return" }]),
        get(at.elements),
        { op: "sequence.length" },
        set(size),
      ]),
      // From here on the table alone counts, also for the defines below.
      ...forget("elements"),
      ...forget("filling"),
      get(at.array),
      i32Const(0),
      writeDenseArrayField(d, "size"),
      ...counterLoopInstrs<NeutralInstr>({
        i: index,
        bound: [get(size)],
        body: [
          // A null is a hole in a filling array alone.
          get(filling),
          ...element,
          { op: "object.is_null" },
          { op: "i32.and" },
          { op: "i32.eqz" },
          ifEmpty([
            get(0),
            { op: "value.from_object" },
            get(index),
            get(at.array),
            denseArrayField(d, "first"), // 0 in a dense array.
            { op: "i32.add" },
            call(d.indexKey),
            ...element,
            f64Const(FULL_DATA_DESCRIPTOR),
            call(d.defineData),
            { op: "drop" },
          ]),
        ],
      }),
    ],
  };
}

/** `[room] -> []`: `elements` becomes a sequence with that much room, which begins with its first `size` elements. */
export const moveToLarger = (
  d: DenseArrayTypes,
  { elements, larger, size }: Readonly<Record<"elements" | "larger" | "size", number>>,
): NeutralInstr[] => [
  { op: "sequence.new_default", type: d.elementsTypeIdx },
  tee(larger),
  i32Const(0),
  get(elements),
  i32Const(0),
  get(size),
  { op: "sequence.copy", to: d.elementsTypeIdx, from: d.elementsTypeIdx },
  get(larger),
  set(elements),
];

/** `(array: ref, value) -> ()`: the element behind the last one, which no property of the array may hold yet. */
export function buildDenseArrayAppend(d: DenseArrayTypes): Definition {
  const [size, elements, larger, room, length] = [2, 3, 4, 5, 6];
  const next: NeutralInstr[] = [get(size), i32Const(1), { op: "i32.add" }];
  return {
    locals: [
      { name: "size", type: I32 },
      { name: "elements", type: nullable(d.elementsTypeIdx) },
      { name: "larger", type: nullable(d.elementsTypeIdx) },
      { name: "room", type: I32 },
      { name: "length", type: I32 },
    ],
    body: [
      get(0),
      denseArrayField(d, "size"),
      set(size),
      get(0),
      denseArrayField(d, "elements"),
      tee(elements),
      { op: "sequence.length" },
      get(size),
      { op: "i32.eq" },
      ifEmpty<NeutralInstr>([
        // An array longer than its elements is being filled: eight times the room, but not more than its length.
        get(size),
        i32Const(3),
        { op: "i32.shl" },
        tee(room),
        get(0),
        ...denseLength(d),
        tee(length),
        get(room),
        get(length),
        { op: "i32.lt_u" },
        { op: "select" },
        set(room),
        get(size),
        i32Const(1),
        { op: "i32.shl" },
        i32Const(4),
        { op: "i32.add" },
        tee(length),
        get(room),
        get(length),
        get(room),
        { op: "i32.gt_u" },
        { op: "select" },
        ...moveToLarger(d, { elements, larger, size }),
        get(0),
        get(elements),
        writeDenseArrayField(d, "elements"),
      ]),
      get(elements),
      get(size),
      get(1),
      { op: "sequence.set", type: d.elementsTypeIdx },
      get(0),
      ...next,
      writeDenseArrayField(d, "size"),
      get(0),
      ...denseLength(d),
      get(size),
      { op: "i32.eq" },
      ifEmpty(writeDenseLength(d, 0, next)),
    ],
  };
}

/** What {@link appendToFreshArray} takes from the {@link DenseArrayOperations}. */
export type FreshArrayAppend = Pick<DenseArrayOperations, "arrayTypeIdx" | "append">;

/**
 * Appends `value` to the array that `array` pushes as an externref. The caller has just made it, so no code but the
 * caller's has seen it: it is dense and nothing can hold a property behind its last element.
 */
export const appendToFreshArray = (
  d: FreshArrayAppend,
  array: readonly NeutralInstr[],
  value: readonly NeutralInstr[],
): NeutralInstr[] => [
  ...array,
  { op: "value.to_object" },
  { op: "object.as", type: d.arrayTypeIdx },
  ...value,
  call(d.append),
];

/**
 * The array the caller has just made (an externref in the local `array`), empty so far, gets the first `length` places
 * of the sequence `elements` as its elements.
 */
export function adoptElements(
  d: DenseArrayTypes,
  { array, elements }: Readonly<Record<"array" | "elements", number>>,
  length: readonly NeutralInstr[],
): NeutralInstr[] {
  const fresh: NeutralInstr[] = [get(array), { op: "value.to_object" }, { op: "object.as", type: d.arrayTypeIdx }];
  return [
    ...fresh,
    get(elements),
    writeDenseArrayField(d, "elements"),
    ...fresh,
    ...length,
    writeDenseArrayField(d, "size"),
    ...storeDenseLength(d, fresh, length),
  ];
}

/** Room for so many gathered elements at first: most arrays a native body makes are short. */
const FIRST_ROOM = 4;

/**
 * The elements of an array the caller has just made (an externref in the local `array`), gathered in a sequence of the
 * caller's own and handed over by `finish`. Until then the array is empty, and an element costs no reads and writes of
 * the array. `start` comes before the first `push`, whose element `value` pushes; `count` counts them.
 */
export function gatherFreshArray(
  d: DenseArrayTypes,
  { array, count, elements, larger }: Readonly<Record<"array" | "count" | "elements" | "larger", number>>,
): { start: NeutralInstr[]; push: (value: readonly NeutralInstr[]) => NeutralInstr[]; finish: NeutralInstr[] } {
  return {
    start: [i32Const(FIRST_ROOM), { op: "sequence.new_default", type: d.elementsTypeIdx }, set(elements)],
    push: (value) => [
      get(count),
      get(elements),
      { op: "sequence.length" },
      { op: "i32.eq" },
      ifEmpty<NeutralInstr>([
        get(count),
        i32Const(1),
        { op: "i32.shl" },
        ...moveToLarger(d, { elements, larger, size: count }),
      ]),
      get(elements),
      get(count),
      ...value,
      { op: "sequence.set", type: d.elementsTypeIdx },
      ...increment(count),
    ],
    finish: adoptElements(d, { array, elements }, [get(count)]),
  };
}

/** The element at the index in the local `index`, the last one, goes. The length stays, so its place becomes a hole. */
export const dropLastElement = (
  d: DenseArrayTypes,
  { array, elements }: { readonly array: number; readonly elements: number },
  index: number,
): NeutralInstr[] => [
  get(elements),
  get(index),
  { op: "value.null" },
  { op: "sequence.set", type: d.elementsTypeIdx },
  get(array),
  get(index),
  writeDenseArrayField(d, "size"),
];

/** The dense array in `array` gets the length that `length` pushes, at most {@link LARGEST_DENSE_LENGTH}. Its elements from there on go. */
export const setDenseLength = (
  d: DenseArrayTypes,
  { array, elements }: { readonly array: number; readonly elements: number },
  length: readonly NeutralInstr[],
): NeutralInstr[] => [
  ...length,
  get(array),
  denseArrayField(d, "size"),
  { op: "i32.lt_u" },
  ifEmpty([
    get(elements),
    ...length,
    { op: "value.null" },
    get(array),
    denseArrayField(d, "size"),
    ...length,
    { op: "i32.sub" },
    { op: "sequence.fill", type: d.elementsTypeIdx },
    get(array),
    ...length,
    writeDenseArrayField(d, "size"),
  ]),
  ...writeDenseLength(d, array, length),
];

/**
 * `(array: ref) -> i32`: no object the array inherits from holds an index property, so a hole reads as undefined and an
 * append meets no setter. The prototypes have to be the realm's own. A table that got no new key since the last answer
 * still holds none, and `nextSeq` counts the keys a table ever got.
 */
export function buildIndexFreeChain(d: {
  readonly objectTypeIdx: TypeHandle;
  readonly entryTypeIdx: TypeHandle;
  readonly mapTypeIdx: TypeHandle;
  readonly arrayPrototype: number;
  readonly objectPrototype: number;
  readonly arrayIndex: FuncHandle;
  /** Keys both tables had got when they last held no index. */
  readonly checked: number;
}): Definition {
  const [prototype, keys, map, index, entry] = [1, 2, 3, 4, 5];
  const field = (fieldIdx: number): NeutralInstr => ({ op: "record.get", type: d.objectTypeIdx, field: fieldIdx });
  const no: NeutralInstr[] = [i32Const(0), { op: "return" }];
  /** The object in the local `from` inherits from the realm's own one, which goes to `prototype`. */
  const step = (from: number, global: number): NeutralInstr[] => [
    get(from),
    field(OBJECT_FIELD.proto),
    tee(prototype),
    { op: "global.get", index: global },
    ...asOrdinaryObject(d.objectTypeIdx),
    { op: "object.same" },
    { op: "i32.eqz" },
    ifEmpty(no),
    get(prototype),
    field(OBJECT_FIELD.nextSeq),
    get(keys),
    { op: "i32.add" },
    set(keys),
  ];
  const holdsIndex: NeutralInstr[] = [
    get(map),
    get(index),
    { op: "sequence.get", type: d.mapTypeIdx },
    tee(entry),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    ifEmpty([
      get(entry),
      { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.flags },
      i32Const(flags.tombstone),
      { op: "i32.and" },
      { op: "i32.eqz" },
      get(entry),
      { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.key },
      { op: "value.from_object" },
      call(d.arrayIndex),
      { op: "i64.const", value: 0n },
      { op: "i64.ge_s" },
      { op: "i32.and" },
      ifEmpty(no),
    ]),
  ];
  return {
    locals: [
      { name: "prototype", type: nullable(d.objectTypeIdx) },
      { name: "keys", type: I32 },
      { name: "map", type: nullable(d.mapTypeIdx) },
      { name: "index", type: I32 },
      { name: "entry", type: nullable(d.entryTypeIdx) },
    ],
    body: [
      ...step(0, d.arrayPrototype),
      ...step(prototype, d.objectPrototype), // Its own [[Prototype]] is null for good.
      get(keys),
      { op: "global.get", index: d.checked },
      { op: "i32.eq" },
      ifEmpty([i32Const(1), { op: "return" }]),
      get(0),
      field(OBJECT_FIELD.proto),
      set(prototype),
      blockLoop<NeutralInstr>([
        get(prototype),
        { op: "object.is_null" },
        { op: "br_if", depth: 1 },
        get(prototype),
        field(OBJECT_FIELD.props),
        set(map),
        i32Const(0),
        set(index),
        ...counterLoopInstrs<NeutralInstr>({
          i: index,
          bound: [get(map), { op: "sequence.length" }],
          body: holdsIndex,
        }),
        get(prototype),
        field(OBJECT_FIELD.proto),
        set(prototype),
        { op: "br", depth: 0 },
      ]),
      get(keys),
      { op: "global.set", index: d.checked },
      i32Const(1),
    ],
  };
}

/** A new sequence has room for at most this many elements: many a `new Array(1000)` never holds that many. */
const LARGEST_FIRST_SEQUENCE = 16;
/** The table of a new array holds `length` alone and one free place. */
const FIRST_TABLE = 2;

/** A property a new array has besides `length`: writable, enumerable and configurable, its key and value externrefs. */
export interface FirstProperty {
  readonly name: string;
  readonly key: readonly NeutralInstr[];
  readonly value: readonly NeutralInstr[];
}

/** Either an array length in an f64 local, or a fresh, fully initialized sequence of dense length in a local. */
export type InitialElements = { readonly length: number } | { readonly filled: number };

/** Push the storage and its occupied size. Only a sequence supplied in full starts without holes. */
function initialArrayElements(d: DenseArrayTypes, initial: InitialElements): NeutralInstr[] {
  if ("filled" in initial) return [get(initial.filled), get(initial.filled), { op: "sequence.length" }];
  const { length } = initial;
  return [
    get(length),
    f64Const(LARGEST_DENSE_LENGTH),
    { op: "f64.le" },
    {
      op: "if",
      blockType: { kind: "val", type: nullable(d.elementsTypeIdx) },
      then: [
        get(length),
        f64Const(LARGEST_FIRST_SEQUENCE),
        { op: "f64.min" },
        { op: "i32.trunc_f64_u" },
        { op: "sequence.new_default", type: d.elementsTypeIdx },
      ],
      else: [{ op: "object.null", type: d.elementsTypeIdx }],
    },
    i32Const(0), // size
  ];
}

/**
 * A new array of the realm on the [[Prototype]] whose externref `prototype` pushes. Its `length` is writable,
 * not enumerable and not configurable. `properties`, at most four, come after it: the table grows before a sixth entry.
 */
export function newArray(
  d: DenseArrayTypes & { readonly objectTypeIdx: TypeHandle; readonly mapTypeIdx: TypeHandle },
  operands: {
    readonly prototype: readonly NeutralInstr[];
    readonly lengthKey: readonly NeutralInstr[];
    readonly boxNumber: FuncHandle;
    readonly entry: number;
  } & InitialElements,
  properties: readonly FirstProperty[] = [],
): NeutralInstr[] {
  const { entry } = operands;
  const length: NeutralInstr[] =
    "filled" in operands
      ? [get(operands.filled), { op: "sequence.length" }, { op: "f64.convert_i32_u" }]
      : [get(operands.length)];
  const plain = flags.writable | flags.enumerable | flags.configurable;
  return [
    ...knownDataEntry(d.entryTypeIdx, operands.lengthKey, [...length, call(operands.boxNumber)], flags.writable, 0),
    set(entry),
    ...operands.prototype,
    ...asOrdinaryObject(d.objectTypeIdx),
    ...filledStorageFields(
      knownPropertyTable(d, properties.length === 0 ? FIRST_TABLE : NATIVE_OBJECT_INITIAL_CAPACITY, [
        ["length", [get(entry)]],
        ...properties.map(
          ({ name, key, value }, index): KnownEntry => [
            name,
            knownDataEntry(d.entryTypeIdx, key, value, plain, 1 + index),
          ],
        ),
      ]),
      1 + properties.length,
      d.firstSlot,
      flags.arrayExotic,
    ),
    ...initialArrayElements(d, operands),
    get(entry),
    { op: "object.non_null" },
    { op: "object.null", type: d.elementsTypeIdx }, // filling
    i32Const(0), // first
    i32Const(0), // count
    { op: "record.new", type: d.arrayTypeIdx },
    { op: "value.from_object" },
  ];
}
