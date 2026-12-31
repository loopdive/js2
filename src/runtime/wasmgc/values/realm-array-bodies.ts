// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 A1) The realm's Array exotic object (§10.4.2): an ordinary object of the realm carrying the `arrayExotic`
 * brand of its flags, whose `length` is an own data property of its property map. (#8536) Its elements lie in a sequence
 * as long as the array is dense (`dense-array-bodies.ts`), and are own properties of the map from then on. Every get,
 * has, own-key walk and descriptor read is the ordinary object's; only [[DefineOwnProperty]] differs (§10.4.2.1), and it
 * is the one function {@link buildArrayDefineDefinition}, which every realm define of an array goes through: the
 * descriptor pack's boundary defines (DefinePropertyOrThrow: `Object.defineProperty` / `defineProperties` / `create`) and
 * OrdinarySet (`js.object.set`, which answers its boolean). Only what the runtime itself makes and no program has seen
 * yet is filled without it (`appendToFreshArray`). The kernel's own seeding defines (a function's `length` / `name`, a
 * family object's properties) never target an array but %Array.prototype%, whose own `length` they create.
 */
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { objectLength, type LengthConversion } from "./realm-array-length.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { ifEmpty } from "./emit-idioms.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags, asOrdinaryObject } from "./ordinary-object-descriptor-common.js";
import {
  appendToFreshArray,
  denseArrayField,
  type DenseArrayTypes,
  type InitialElements,
  type FreshArrayAppend,
  denseLocals,
  LARGEST_DENSE_LENGTH,
  newArray,
  requireDense,
  setDenseLength,
} from "./dense-array-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { TABLE_WALK_LOCALS, tableWalkFrom } from "./global-key-bodies.js";
import { buildClosureUndefinedTest } from "./closure-receiver-bodies.js";
import {
  abortAtPartialReceivers,
  eachGlobalObjectKey,
  eachOwnKey,
  type NamedOwnKeyReceiver,
  namesBesideUnstored,
  type GlobalObjectNameOperands,
  type OwnKeyWalkOperands,
  type PartialOwnKeyReceiver,
} from "./own-key-walk-bodies.js";

/** The realm string literals the array bodies read. */
export const REALM_ARRAY_LITERALS = Object.freeze([
  "Invalid array length",
  "Cannot redefine property: length",
  "number",
  "valueOf",
  "toString",
  "Cannot convert object to primitive value",
]);

export interface RealmArrayOperands extends LengthConversion {
  readonly dense: DenseArrayTypes & { readonly expose: FuncHandle; readonly append: FuncHandle };
  readonly objectTypeIdx: number;
  readonly entryTypeIdx: number;
  readonly mapTypeIdx: number;
  readonly boxedBooleanTypeIdx: number;
  /** Read %Array.prototype% after ensuring the realm has initialized. */
  readonly readPrototype: readonly NeutralInstr[];
  /** The storage's own-entry find `(object, key) -> entry`, and the kernel's DeleteOwn `(object, key) -> i32`. */
  readonly findOwn: FuncHandle;
  readonly deleteOwn: FuncHandle;
  readonly indexKey: FuncHandle;
  /** The kernel's index of an array index key `(key) -> i64`, -1 for any other key. */
  readonly arrayIndex: FuncHandle;
  /** The descriptor pack's ValidateAndApplyPropertyDescriptor, data and accessor (each throws on a rejection). */
  readonly defineDataBody: FuncHandle;
  readonly defineAccessorBody: FuncHandle;
  readonly boxNumber: FuncHandle;
  readonly unboxNumber: FuncHandle;
  readonly isNumber: FuncHandle;
  readonly anyValueTypeIdx: number;
  readonly anyStringTypeIdx: number;
  readonly lengthKey: readonly NeutralInstr[];
  /** A thrown TypeError / RangeError whose message is a realm literal (`REALM_ARRAY_LITERALS`). */
  readonly throwTypeError: (message: string) => NeutralInstr[];
  readonly throwRangeError: (message: string) => NeutralInstr[];
}
type Definition = { locals: LocalDef[]; body: NeutralInstr[] };

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const tee = (index: number): PlainInstr => ({ op: "local.tee", index });
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });
const i32 = (value: number): PlainInstr => ({ op: "i32.const", value });
const f64 = (value: number): PlainInstr => ({ op: "f64.const", value });
const empty = { kind: "empty" } as const;

/**
 * The RangeError unless the f64 in `local` is an array length: ToUint32(n) = n, an integer in 0 .. 2^32 - 1; then
 * `local` holds ToUint32(n), which is +0 for -0.
 */
function requireArrayLength(d: RealmArrayOperands, local: number): NeutralInstr[] {
  return [
    get(local),
    f64(0),
    { op: "f64.ge" },
    get(local),
    f64(2 ** 32),
    { op: "f64.lt" },
    { op: "i32.and" },
    get(local),
    { op: "f64.trunc" },
    get(local),
    { op: "f64.eq" },
    { op: "i32.and" },
    { op: "i32.eqz" },
    { op: "if", blockType: empty, then: d.throwRangeError("Invalid array length") },
    get(local),
    f64(0),
    { op: "f64.add" },
    set(local),
  ];
}

type ArrayCreation = Pick<
  RealmArrayOperands,
  "entryTypeIdx" | "objectTypeIdx" | "mapTypeIdx" | "readPrototype" | "lengthKey" | "boxNumber"
> & { readonly dense: DenseArrayTypes };

function createArray(d: ArrayCreation, initial: InitialElements, entry: number): Definition {
  return {
    locals: [{ name: "lengthEntry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } }],
    body: newArray(
      { ...d.dense, objectTypeIdx: d.objectTypeIdx, mapTypeIdx: d.mapTypeIdx },
      { prototype: d.readPrototype, lengthKey: d.lengthKey, boxNumber: d.boxNumber, ...initial, entry },
    ),
  };
}

/** ArrayCreate (§10.4.2.2) with a runtime length, throwing RangeError for invalid lengths. */
export function buildArrayCreateDefinition(d: RealmArrayOperands): Definition {
  const array = createArray(d, { length: 0 }, 1);
  return { locals: array.locals, body: [...requireArrayLength(d, 0), ...array.body] };
}

/** Every element is an evaluated value, including explicit undefined. There are no holes or inherited writes. */
export function buildArrayLiteralDefinition(d: ArrayCreation, length: number): Definition {
  const array = createArray(d, { filled: length }, length + 1);
  const type = d.dense.elementsTypeIdx;
  return {
    locals: [{ name: "elements", type: { kind: "ref_null", typeIdx: type } }, ...array.locals],
    body: [
      ...Array.from({ length }, (_, i) => get(i)),
      { op: "sequence.new_fixed", type, length },
      set(length),
      ...array.body,
    ],
  };
}

/**
 * CreateDataPropertyOrThrow (§7.3.7) of `value` under `key` on the realm array `array`, through the array define,
 * whose answer is dropped: a define of a fresh array's own property cannot be rejected.
 */
export function createArrayDataProperty(
  defineArray: FuncHandle,
  array: readonly NeutralInstr[],
  key: readonly NeutralInstr[],
  value: readonly NeutralInstr[],
): NeutralInstr[] {
  return [
    ...array,
    ...key,
    ...value,
    { op: "value.null" },
    { op: "value.null" },
    f64(FULL_DATA_DESCRIPTOR),
    i32(1),
    call(defineArray),
    { op: "drop" },
  ];
}

/**
 * GetOwnPropertyKeys with type string, returning a fresh realm array (`keys: "strings"`); (#7710) only the keys whose
 * own property is enumerable (EnumerableOwnProperties with kind key, `"enumerable-strings"`); (#8644)
 * GetOwnPropertyKeys with type symbol (`"symbols"`); (#8005) every own key, Symbols included ([[OwnPropertyKeys]],
 * `"all"`). Each reads the keys by the realm's own-key walk, but (#9011) the names of the global object, whose table
 * knows those its storage lacks.
 */
export function buildOwnKeyListDefinition(
  d: OwnKeyWalkOperands & {
    readonly createArray: FuncHandle;
    readonly arrays: FreshArrayAppend;
    readonly anyStrTypeIdx: number;
    readonly sameValue: FuncHandle;
    /** The receivers whose own names the realm does not hold all of, each with (#7739) its row's named abort. */
    readonly partialReceivers: readonly PartialOwnKeyReceiver[];
    /** (#9787) Those whose names it knows beside the stored ones. */
    readonly namedReceivers: readonly NamedOwnKeyReceiver[];
    readonly keys: "strings" | "enumerable-strings" | "symbols" | "all";
  } & GlobalObjectNameOperands,
): Definition {
  const [keys, array, index, key, word] = [1, 2, 3, 4, 5];
  const enumerableOnly = d.keys === "enumerable-strings";
  const append = () => appendToFreshArray(d.arrays, [get(array)], [get(key)]);
  const enumerable = (): NeutralInstr[] => [
    get(word),
    i32(flags.enumerable),
    { op: "i32.and" },
    { op: "if", blockType: empty, then: append() },
  ];
  const listed = (): NeutralInstr[] =>
    d.keys === "all"
      ? append()
      : [
          get(key),
          { op: "value.to_object" },
          { op: "object.is", type: d.anyStrTypeIdx },
          ...(d.keys === "symbols" ? [{ op: "i32.eqz" } as const] : []),
          { op: "if", blockType: empty, then: enumerableOnly ? enumerable() : append() },
        ];
  const globalObject = d.keys === "symbols" ? undefined : d.globalObject;
  const walked = { keys, index, key, ...(enumerableOnly ? { word } : {}) };
  return {
    locals: [
      { name: "keys", type: { kind: "externref" } },
      { name: "array", type: { kind: "externref" } },
      { name: "index", type: { kind: "i32" } },
      { name: "key", type: { kind: "externref" } },
      ...(enumerableOnly ? [{ name: "word", type: { kind: "i32" } as const }] : []),
      ...(globalObject ? TABLE_WALK_LOCALS : []),
    ],
    body: [
      ...abortAtPartialReceivers(d.partialReceivers, [get(0)]),
      f64(0),
      call(d.createArray),
      set(array),
      ...(globalObject
        ? [
            get(0),
            { op: "global.get", index: globalObject.object } as const,
            call(d.sameValue),
            ifEmpty([
              ...eachGlobalObjectKey(
                { ...d, globalObject },
                [get(0)],
                { walk: tableWalkFrom(enumerableOnly ? word + 1 : word), ...walked },
                listed,
              ),
              get(array),
              { op: "return" },
            ]),
          ]
        : []),
      ...eachOwnKey(d, [get(0)], walked, listed(), namesBesideUnstored(d, d.namedReceivers, [get(0)], walked, append)),
      get(array),
    ],
  };
}

/** The array define's parameters, then its locals. */
const L = Object.freeze({
  object: 0,
  key: 1,
  value: 2,
  getter: 3,
  setter: 4,
  word: 5,
  throwing: 6,
  obj: 7,
  lengthEntry: 8,
  index: 9,
  length: 10,
  newLength: 11,
  writable: 12,
  highest: 13,
  map: 14,
  cursor: 15,
  entry: 16,
  candidate: 17,
  method: 18,
  answer: 19,
  array: 20,
  elements: 21,
});

/** The number the entry in `local` holds (an array's `length`). */
const lengthOf = (d: RealmArrayOperands, local: number): NeutralInstr[] => [
  get(local),
  { op: "object.non_null" },
  { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
  { op: "value.from_object" },
  call(d.unboxNumber),
];
const wordBits = (bits: number): NeutralInstr[] => [
  get(L.word),
  { op: "i32.trunc_f64_s" },
  i32(bits),
  { op: "i32.and" },
];
/** A rejected definition: the TypeError where the caller throws, else `false`. */
const reject = (d: RealmArrayOperands): NeutralInstr[] => [
  get(L.throwing),
  { op: "if", blockType: empty, then: d.throwTypeError("Cannot redefine property: length") },
  i32(0),
  { op: "return" },
];
/** The ordinary define of the call's own key and descriptor, data or accessor by the word's halves. */
const ordinary = (d: RealmArrayOperands): NeutralInstr[] => [
  ...wordBits(flags.getterSpecified * 3),
  {
    op: "if",
    blockType: empty,
    then: [...[L.object, L.key, L.getter, L.setter, L.word].map(get), call(d.defineAccessorBody), { op: "drop" }],
    else: [...[L.object, L.key, L.value, L.word].map(get), call(d.defineDataBody), { op: "drop" }],
  },
];
/** The ordinary define of `length` with the number `number` and the descriptor word `bits`. */
const defineLength = (
  d: RealmArrayOperands,
  number: readonly NeutralInstr[],
  bits: readonly NeutralInstr[],
): NeutralInstr[] => [
  get(L.object),
  ...d.lengthKey,
  ...number,
  call(d.boxNumber),
  ...bits,
  call(d.defineDataBody),
  { op: "drop" },
];

/** The define has an answer without the table where the array is dense and the property its next element. */
const defineElement = (d: RealmArrayOperands): NeutralInstr => ({
  op: "block",
  blockType: empty,
  body: [
    ...requireDense(d.dense, [get(L.obj)], L),
    get(L.index),
    get(L.array),
    denseArrayField(d.dense, "size"),
    { op: "i64.extend_i32_u" },
    { op: "i64.eq" },
    get(L.index),
    { op: "i64.const", value: BigInt(LARGEST_DENSE_LENGTH) },
    { op: "i64.lt_u" },
    { op: "i32.and" },
    get(L.word),
    f64(FULL_DATA_DESCRIPTOR),
    { op: "f64.eq" },
    { op: "i32.and" },
    ifEmpty<NeutralInstr>([
      get(L.array),
      { op: "object.non_null" },
      get(L.value),
      call(d.dense.append),
      i32(1),
      { op: "return" },
    ]),
  ],
});

/** `length` gets a new value and keeps its attributes: a dense array stays one, up to its largest length. */
const setLengthOfDense = (d: RealmArrayOperands): NeutralInstr => ({
  op: "block",
  blockType: empty,
  body: [
    ...requireDense(d.dense, [get(L.obj)], L),
    get(L.word),
    f64(flags.hasValue),
    { op: "f64.eq" },
    get(L.newLength),
    f64(LARGEST_DENSE_LENGTH),
    { op: "f64.le" },
    { op: "i32.and" },
    ifEmpty([...setDenseLength(d.dense, L, [get(L.newLength), { op: "i32.trunc_f64_u" }]), i32(1), { op: "return" }]),
  ],
});

/** Each live entry of the array's map whose key is an index at or above the new length, its index in `candidate`. */
function eachIndexFromNewLength(d: RealmArrayOperands, visit: readonly NeutralInstr[]): NeutralInstr[] {
  const indexed: NeutralInstr[] = [
    get(L.entry),
    { op: "object.non_null" },
    { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.key },
    { op: "value.from_object" },
    call(d.arrayIndex),
    tee(L.candidate),
    get(L.newLength),
    { op: "i64.trunc_f64_s" },
    { op: "i64.ge_s" },
    { op: "if", blockType: empty, then: [...visit] },
  ];
  return [
    get(L.obj),
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.props },
    set(L.map),
    i32(0),
    set(L.cursor),
    {
      op: "block",
      blockType: empty,
      body: [
        {
          op: "loop",
          blockType: empty,
          body: [
            get(L.cursor),
            get(L.map),
            { op: "sequence.length" },
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            get(L.map),
            get(L.cursor),
            { op: "sequence.get", type: d.mapTypeIdx },
            tee(L.entry),
            { op: "object.is_null" },
            { op: "i32.eqz" },
            {
              op: "if",
              blockType: empty,
              then: [...entryFlagIs(d, L.entry, flags.tombstone, false), { op: "if", blockType: empty, then: indexed }],
            },
            get(L.cursor),
            i32(1),
            { op: "i32.add" },
            set(L.cursor),
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}

/** ToNumber of the value into `newLength`: a primitive number, string, Boolean, null or undefined. */
function lengthToNumber(d: RealmArrayOperands): NeutralInstr[] {
  const value = get(L.value);
  const boolean: NeutralInstr[] = [
    value,
    { op: "value.to_object" },
    { op: "object.as", type: d.boxedBooleanTypeIdx },
    { op: "record.get", type: d.boxedBooleanTypeIdx, field: 0 },
    { op: "f64.convert_i32_u" },
    set(L.newLength),
  ];
  const stringOrUndefined: NeutralInstr[] = [
    ...buildClosureUndefinedTest(L.value, d.anyValueTypeIdx),
    value,
    { op: "value.to_object" },
    { op: "object.is", type: d.anyStringTypeIdx },
    { op: "i32.or" },
    { op: "i32.eqz" },
    { op: "if", blockType: empty, then: objectLength(d, L), else: [value, call(d.unboxNumber), set(L.newLength)] },
  ];
  return [
    value,
    call(d.isNumber),
    {
      op: "if",
      blockType: empty,
      then: [value, call(d.unboxNumber), set(L.newLength)],
      else: [
        value,
        { op: "object.is_null" },
        {
          op: "if",
          blockType: empty,
          then: [f64(0), set(L.newLength)],
          else: [
            value,
            { op: "value.to_object" },
            { op: "object.is", type: d.boxedBooleanTypeIdx },
            { op: "if", blockType: empty, then: boolean, else: stringOrUndefined },
          ],
        },
      ],
    },
  ];
}

/** Delete the truncated indices and record the highest one that prevents shrinking, if any. */
function deleteTruncatedIndices(d: RealmArrayOperands): NeutralInstr[] {
  return [
    { op: "i64.const", value: -1n },
    set(L.highest),
    get(L.newLength),
    f64(1),
    { op: "f64.add" },
    get(L.length),
    { op: "f64.eq" },
    {
      op: "if",
      blockType: empty,
      // The old length bounds every array index. For a one-element shrink only newLength can be deleted.
      then: [
        get(L.object),
        get(L.newLength),
        { op: "i32.trunc_f64_u" },
        call(d.indexKey),
        call(d.deleteOwn),
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: empty,
          then: [get(L.newLength), { op: "i64.trunc_f64_s" }, set(L.highest)],
        },
      ],
      else: [
        ...eachIndexFromNewLength(d, [
          ...entryFlagIs(d, L.entry, flags.configurable, false),
          get(L.candidate),
          get(L.highest),
          { op: "i64.gt_s" },
          { op: "i32.and" },
          { op: "if", blockType: empty, then: [get(L.candidate), set(L.highest)] },
        ]),
        // Every index above the highest rejection is configurable and must be deleted.
        ...eachIndexFromNewLength(d, [
          get(L.candidate),
          get(L.highest),
          { op: "i64.gt_s" },
          {
            op: "if",
            blockType: empty,
            then: [
              get(L.object),
              get(L.entry),
              { op: "object.non_null" },
              { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.key },
              { op: "value.from_object" },
              call(d.deleteOwn),
              { op: "drop" },
            ],
          },
        ]),
      ],
    },
  ];
}

// Length is a non-configurable, non-enumerable own data property. Check
// incompatibilities before the throwing ordinary applier, after any coercion.
function lengthRejection(d: RealmArrayOperands, hasValue: boolean): NeutralInstr[] {
  const changed: NeutralInstr[] = hasValue
    ? [get(L.newLength), ...lengthOf(d, L.lengthEntry), { op: "f64.ne" }]
    : [i32(0)];
  return [
    get(L.throwing),
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: empty,
      then: [
        ...wordBits(flags.getterSpecified | flags.setterSpecified | flags.configurable | flags.enumerable),
        { op: "if", blockType: empty, then: reject(d) },
        ...entryFlagIs(d, L.lengthEntry, flags.writable, false),
        {
          op: "if",
          blockType: empty,
          then: [
            ...wordBits(flags.writable),
            ...changed,
            { op: "i32.or" },
            { op: "if", blockType: empty, then: reject(d) },
          ],
        },
      ],
    },
  ];
}

/**
 * §10.4.2.4 ArraySetLength, answering through `return`. Shrinking deletes the index properties at or above the new
 * length; a non-configurable one at index k stops it at k + 1 (the specification deletes from the top, so every index
 * above the highest non-configurable one goes and none below it), and the define is rejected.
 */
function arraySetLength(d: RealmArrayOperands): NeutralInstr[] {
  return [
    // No [[Value]]: the ordinary define of `length`.
    ...wordBits(flags.hasValue),
    { op: "i32.eqz" },
    ifEmpty([get(L.obj), call(d.dense.expose), ...lengthRejection(d, false), ...ordinary(d), i32(1), { op: "return" }]),
    ...lengthToNumber(d),
    ...requireArrayLength(d, L.newLength),
    setLengthOfDense(d),
    get(L.obj),
    call(d.dense.expose),
    ...lengthRejection(d, true),
    get(L.newLength),
    ...lengthOf(d, L.lengthEntry),
    tee(L.length),
    { op: "f64.ge" },
    {
      op: "if",
      blockType: empty,
      then: [...defineLength(d, [get(L.newLength)], [get(L.word)]), i32(1), { op: "return" }],
    },
    ...entryFlagIs(d, L.lengthEntry, flags.writable, false),
    { op: "if", blockType: empty, then: reject(d) },
    // A `writable: false` in the descriptor is applied after the deletions (step 12 defers it).
    ...wordBits(flags.writableSpecified | flags.writable),
    i32(flags.writableSpecified),
    { op: "i32.ne" },
    set(L.writable),
    ...defineLength(
      d,
      [get(L.newLength)],
      [get(L.word), { op: "i32.trunc_f64_s" }, i32(flags.writable), { op: "i32.or" }, { op: "f64.convert_i32_s" }],
    ),
    ...deleteTruncatedIndices(d),
    get(L.highest),
    { op: "i64.const", value: 0n },
    { op: "i64.ge_s" },
    {
      op: "if",
      blockType: empty,
      then: [
        ...defineLength(
          d,
          [get(L.highest), { op: "f64.convert_i64_s" }, f64(1), { op: "f64.add" }],
          [
            get(L.writable),
            {
              op: "if",
              blockType: { kind: "val", type: { kind: "f64" } },
              then: [f64(flags.hasValue)],
              else: [f64(flags.hasValue | flags.writableSpecified)],
            },
          ],
        ),
        ...reject(d),
      ],
    },
    get(L.writable),
    { op: "i32.eqz" },
    { op: "if", blockType: empty, then: defineLength(d, [f64(0)], [f64(flags.writableSpecified)]) },
    i32(1),
    { op: "return" },
  ];
}

/**
 * The array define `(object, key, value, getter, setter, word, throw) -> i32` (§10.4.2.1 ArrayDefineOwnProperty; the
 * descriptor is the pack's word with its value or accessor halves). `throw` 1 throws the TypeError where the definition
 * is rejected (DefinePropertyOrThrow), 0 answers false (OrdinarySet). The ordinary defines it calls throw on their own
 * rejections. OrdinarySet checks the receiver’s extensibility before creating a property and its descriptor
 * before updating an existing one.
 *
 * - an element of a dense array, or the one behind the last: {@link defineElement}.
 * - `length` (its own entry, found as the key's): {@link arraySetLength}. ToNumber of a number, string, Boolean, `undefined` or
 *   `null` value is the realm's; ordinary objects run both observable number conversions.
 *   A value that is no array length throws a RangeError.
 * - an array index at or above `length`: rejected where `length` is read only, else `length` becomes index + 1.
 * - any other key: the ordinary define.
 */
export function buildArrayDefineDefinition(d: RealmArrayOperands): Definition {
  const atOrAboveLength: NeutralInstr[] = [get(L.index), { op: "f64.convert_i64_s" }, get(L.length), { op: "f64.ge" }];
  return {
    locals: [
      { name: "obj", type: { kind: "ref", typeIdx: d.objectTypeIdx } },
      { name: "lengthEntry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "index", type: { kind: "i64" } },
      { name: "length", type: { kind: "f64" } },
      { name: "newLength", type: { kind: "f64" } },
      { name: "writable", type: { kind: "i32" } },
      { name: "highest", type: { kind: "i64" } },
      { name: "map", type: { kind: "ref", typeIdx: d.mapTypeIdx } },
      { name: "cursor", type: { kind: "i32" } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "candidate", type: { kind: "i64" } },
      { name: "method", type: { kind: "externref" } },
      { name: "answer", type: { kind: "externref" } },
      ...denseLocals(d.dense, L.array).locals,
    ],
    body: [
      get(L.object),
      ...asOrdinaryObject(d.objectTypeIdx),
      set(L.obj),
      get(L.key),
      call(d.arrayIndex),
      tee(L.index),
      { op: "i64.const", value: 0n },
      { op: "i64.ge_s" },
      ifEmpty([defineElement(d), get(L.obj), call(d.dense.expose)]),
      get(L.obj),
      ...d.lengthKey,
      call(d.findOwn),
      set(L.lengthEntry),
      get(L.index),
      { op: "i64.const", value: 0n },
      { op: "i64.lt_s" },
      ifEmpty<NeutralInstr>([
        // `length` is its own entry, so the key's entry is it exactly when the key is "length".
        get(L.obj),
        get(L.key),
        call(d.findOwn),
        get(L.lengthEntry),
        { op: "object.same" },
        ifEmpty(arraySetLength(d)),
        ...ordinary(d),
        i32(1),
        { op: "return" },
      ]),
      ...lengthOf(d, L.lengthEntry),
      set(L.length),
      ...atOrAboveLength,
      ...entryFlagIs(d, L.lengthEntry, flags.writable, false),
      { op: "i32.and" },
      { op: "if", blockType: empty, then: reject(d) },
      ...ordinary(d),
      ...atOrAboveLength,
      {
        op: "if",
        blockType: empty,
        then: [
          get(L.lengthEntry),
          get(L.index),
          { op: "f64.convert_i64_s" },
          f64(1),
          { op: "f64.add" },
          call(d.boxNumber),
          { op: "value.to_object" },
          { op: "record.set", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
        ],
      },
      i32(1),
    ],
  };
}

/** Whether the entry in `local` has (`present`) or lacks the `flag`. */
function entryFlagIs(d: RealmArrayOperands, local: number, flag: number, present: boolean): NeutralInstr[] {
  return [
    get(local),
    { op: "object.non_null" },
    { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.flags },
    i32(flag),
    { op: "i32.and" },
    ...(present ? [] : [{ op: "i32.eqz" } as NeutralInstr]),
  ];
}
