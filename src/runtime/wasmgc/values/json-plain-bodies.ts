// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9239) The JSON text of *plain data*, written into one growing buffer: null, booleans, numbers, strings, dense arrays
 * and ordinary objects with data properties alone, where no `toJSON` can be found. Writing it runs no code of the
 * program, so nothing observes that the general algorithm (`dynamic-json-stringify.ts`) did not run. Whatever else the
 * value holds ends the writing without an answer, and the general algorithm starts from the beginning.
 */
import type { FuncHandle, LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import { type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { type DenseArrayTypes, denseArrayField, denseLength, denseLocals, requireDense } from "./dense-array-bodies.js";
import {
  block,
  blockLoop,
  counterLoopInstrs,
  equals,
  globalGet,
  i32Const as n,
  i32Local,
  i64Const,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  miss,
  nullableRef,
  objectAs,
  objectIs,
  objectNull,
  recordGet,
  recordSet,
  whileLoopInstrs,
} from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { asOrdinaryObject, ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { scanLivePropertyEntries } from "./ordinary-object-storage-bodies.js";
import { NATIVE_STR_FIELD_LEN, type NativeStringLayout } from "./string-layouts.js";
import {
  type JsonOutputOperands,
  type JsonWriterDefinition as Definition,
  outputField,
  units,
  writeOutputField,
} from "./json-output-bodies.js";
import { copyFlat, WRITTEN_ONE_BY_ONE } from "./string-unit-copy.js";

/** What the writer of a value answers: the value is not plain, its text is written, or it has none (`undefined`). */
export const NOT_PLAIN = 0;
const WRITTEN = 1;
const WITHOUT_TEXT = 2;
/** Nothing is written: the value is an array, an object or not plain, which {@link buildJsonContainer} decides. */
const CONTAINER = 3;

/** Deeper data, and so every cycle, is the general algorithm's. */
const LARGEST_DEPTH = 200;
/**
 * Longer texts are the general algorithm's, which needs no buffer for the whole. Even if every unit takes six to write,
 * a buffer of twice the text's size is one that engines allocate.
 */
const LARGEST_TEXT = 2 ** 25;
/** The order of an object's entries needs a place per name it ever had; one that had many more is the general algorithm's. */
const LARGEST_ORDER_PER_PLACE = 4;
/** Longer names of members are quoted each time. */
const LARGEST_QUOTED_KEY = 64;
const FIRST_ROOM = 64;
/** So many places for the order of entries serve every text. One that needs more gets an array of its own. */
const KEPT_ORDER = 64;
/** A buffer up to this size serves the next text too. Growing one for each text costs as much as writing it. */
const LARGEST_KEPT_ROOM = 2 ** 16;

export const OPEN = "{".charCodeAt(0);
const [COMMA, COLON] = Array.from(",:", (unit) => unit.charCodeAt(0)) as [number, number];

const I32: ValType = { kind: "i32" };
const call = (funcIdx: FuncHandle): NeutralInstr => ({ op: "call", funcIdx });
const answer = (value: number): NeutralInstr[] => [n(value), { op: "return" }];

export const createJsonOrderType = (): TypeDef => ({
  kind: "array",
  name: "$JsonOrder",
  element: I32,
  mutable: true,
});

export const keptOrder = (type: TypeHandle): NeutralInstr[] => [n(KEPT_ORDER), { op: "sequence.new_default", type }];

/** A program that begins with its start already done has no buffer again (`role`). */
export const createJsonKeptRoomType = (data: TypeHandle): TypeDef => ({
  kind: "array",
  name: "$JsonKeptRoom",
  role: "cache",
  element: nullableRef(data),
  mutable: true,
});

interface JsonArrayOperands {
  readonly types: DenseArrayTypes;
  readonly write: FuncHandle;
}
export interface JsonPlainOperands extends JsonOutputOperands {
  readonly strings: JsonOutputOperands["strings"] & Pick<NativeStringLayout, "hashedStrTypeIdx">;
  readonly order: TypeHandle;
  readonly objectTypeIdx: TypeHandle;
  readonly mapTypeIdx: TypeHandle;
  readonly entryTypeIdx: TypeHandle;
  readonly anyValueTypeIdx: TypeHandle;
  readonly boxedNumberTypeIdx: TypeHandle;
  readonly boxedBooleanTypeIdx: TypeHandle;
  /** Objects whose JSON text is that of the primitive they hold. */
  readonly wrapperTypes: readonly TypeHandle[];
  /** Makes the realm's objects, once. */
  readonly ensureRealm: readonly NeutralInstr[];
  readonly objectPrototype: readonly NeutralInstr[];
  /** Where the realm has arrays. */
  readonly arrays?: JsonArrayOperands;
  readonly toJsonKey: readonly NeutralInstr[];
  readonly findOwn: FuncHandle;
  readonly arrayIndex: FuncHandle;
  /** `(key) -> i32`: the hash of a property key, never 0. */
  readonly hashKey: FuncHandle;
  readonly value: FuncHandle;
  readonly container: FuncHandle;
  readonly object: FuncHandle;
  /** {@link buildJsonPlainPrototype}. */
  readonly plainPrototype: FuncHandle;
  readonly quotedKey: FuncHandle;
  readonly memberName: FuncHandle;
  readonly close: FuncHandle;
  /** An array with one place, for the buffer of the last text. */
  readonly keptRoom: { readonly type: TypeHandle; readonly global: number };
  /** The global with the places that every text uses for the order of entries ({@link keptOrder}). */
  readonly keptOrder: number;
  /** What is known of an object's table, and the writer that uses it (`json-known-tables.ts`). */
  readonly tableTypeIdx: TypeHandle;
  readonly knownTable: FuncHandle;
  readonly knownObject: FuncHandle;
}

/** `[object] -> [i32]`: whether the ordinary object itself has a property `toJSON`. */
const hasToJson = (d: JsonPlainOperands): NeutralInstr[] => [
  ...d.toJsonKey,
  call(d.findOwn),
  { op: "object.is_null" },
  { op: "i32.eqz" },
];

/** `[] -> [i32]`: whether the string `key` pushes is an array index. */
const isIndex = (d: JsonPlainOperands, key: readonly NeutralInstr[]): NeutralInstr[] => [
  ...key,
  { op: "value.from_object" },
  call(d.arrayIndex),
  i64Const(0n),
  { op: "i64.ge_s" },
];

/** Ends the writing where the text would get too long with the code units `more` pushes. */
export const limitText = (d: JsonPlainOperands, out: number, more: readonly NeutralInstr[]): NeutralInstr[] => [
  ...outputField(d, out, "length"),
  ...more,
  { op: "i32.add" },
  n(LARGEST_TEXT),
  { op: "i32.gt_u" },
  ifEmpty(answer(NOT_PLAIN)),
];
/** `[] -> []`: the string `text` pushes, between the units `around` pushes. */
const quoted = (
  d: JsonPlainOperands,
  out: number,
  text: readonly NeutralInstr[],
  around: readonly NeutralInstr[],
): NeutralInstr[] => {
  const length: NeutralInstr[] = [...text, recordGet(d.strings.anyStrTypeIdx, NATIVE_STR_FIELD_LEN)];
  const write = (string: FuncHandle): NeutralInstr[] => [get(out), ...text, ...around, call(string)];
  return [
    ...limitText(d, out, length),
    ...length,
    n(WRITTEN_ONE_BY_ONE),
    { op: "i32.gt_u" },
    ifEmpty(write(d.longString), write(d.string)),
  ];
};

/** `[] -> []`: the small integer that `value` pushes. */
const smallInteger = (d: JsonPlainOperands, out: number, value: readonly NeutralInstr[]): NeutralInstr[] => [
  get(out),
  ...value,
  objectAs(SMALL_INTEGER),
  { op: "integer.unbox" },
  call(d.integer),
];

/**
 * `(output, value) -> i32`: a value that holds no other one. It stands apart from the containers, which call each other:
 * an engine keeps the many locals of those on the stack at each call.
 */
export function buildJsonValue(d: JsonPlainOperands): Definition {
  const [out, value] = [0, 1];
  const [number, integer] = [2, 3];
  const when = (test: readonly NeutralInstr[], then: NeutralInstr[]): NeutralInstr[] => [
    get(value),
    ...test,
    ifEmpty(then),
  ];
  const written = (text: string): NeutralInstr[] => [...units(d, out, text), ...answer(WRITTEN)];
  return {
    locals: [{ name: "number", type: { kind: "f64" } }, i32Local("integer")],
    body: [
      ...when([{ op: "object.is_null" }], written("null")),
      ...when(
        [objectIs(d.strings.anyStrTypeIdx)],
        [...quoted(d, out, [get(value), objectAs(d.strings.anyStrTypeIdx)], [n(0), n(0)]), ...answer(WRITTEN)],
      ),
      ...when([objectIs(SMALL_INTEGER)], [...smallInteger(d, out, [get(value)]), ...answer(WRITTEN)]),
      ...when(
        [objectIs(d.boxedNumberTypeIdx)],
        [
          get(value),
          objectAs(d.boxedNumberTypeIdx),
          recordGet(d.boxedNumberTypeIdx, 0),
          tee(number),
          { op: "i32.trunc_sat_f64_s" },
          tee(integer),
          { op: "f64.convert_i32_s" },
          get(number),
          { op: "f64.eq" }, // also -0, whose text is "0"
          ifEmpty([get(out), get(integer), call(d.integer), ...answer(WRITTEN)]),
          get(number),
          get(number),
          { op: "f64.sub" },
          { op: "f64.const", value: 0 },
          { op: "f64.ne" }, // NaN and the infinities
          ifEmpty(written("null")),
          get(out),
          get(number),
          call(d.number),
          ...answer(WRITTEN),
        ],
      ),
      ...when(
        [objectIs(d.boxedBooleanTypeIdx)],
        [
          get(value),
          objectAs(d.boxedBooleanTypeIdx),
          recordGet(d.boxedBooleanTypeIdx, 0),
          ifEmpty(written("true"), written("false")),
        ],
      ),
      ...when([objectIs(d.anyValueTypeIdx)], answer(WITHOUT_TEXT)),
      n(CONTAINER),
    ],
  };
}

/** `(output, value, depth) -> i32`: an array or an object. */
export function buildJsonContainer(d: JsonPlainOperands): Definition {
  const [out, value, depth] = [0, 1, 2];
  const when = (type: TypeHandle, write: FuncHandle): NeutralInstr[] => [
    get(value),
    objectIs(type),
    ifEmpty([get(out), get(value), get(depth), call(write), { op: "return" }]),
  ];
  return {
    locals: [],
    body: [
      get(depth),
      n(LARGEST_DEPTH),
      { op: "i32.gt_u" },
      ifEmpty(answer(NOT_PLAIN)),
      ...(d.arrays ? when(d.arrays.types.arrayTypeIdx, d.arrays.write) : []),
      ...when(d.objectTypeIdx, d.object),
      n(NOT_PLAIN),
    ],
  };
}

const objectPrototype = (d: JsonPlainOperands): NeutralInstr[] => [
  ...d.objectPrototype,
  ...asOrdinaryObject(d.objectTypeIdx),
];

/** `(output, object) -> i32`: whether the object inherits from ordinary objects only, and no `toJSON`. */
export function buildJsonPlainPrototype(d: JsonPlainOperands): Definition {
  const [out, object] = [0, 1];
  const prototype = 2;
  const proto = recordGet(d.objectTypeIdx, OBJECT_FIELD.proto);
  const isObjectPrototype: NeutralInstr[] = [get(prototype), ...objectPrototype(d), { op: "object.same" }];
  const unless = (test: readonly NeutralInstr[]): NeutralInstr[] => [...test, ifEmpty(answer(0))];
  return {
    locals: [{ name: "prototype", type: nullableRef(d.objectTypeIdx) }],
    body: [
      get(object),
      proto,
      tee(prototype),
      ...outputField(d, out, "prototype"),
      { op: "object.same" },
      ...isObjectPrototype,
      { op: "i32.or" },
      ifEmpty(answer(1)),
      ...whileLoopInstrs<NeutralInstr>([
        ...isObjectPrototype,
        { op: "br_if", depth: 1 },
        ...unless([get(prototype), { op: "object.is_null" }]),
        ...unless(isExotic(d, prototype, INTEGRITY | flags.arrayExotic)),
        ...unless([get(prototype), { op: "object.non_null" }, ...hasToJson(d)]),
        get(prototype),
        proto,
        set(prototype),
      ]),
      ...writeOutputField(d, out, "prototype", [get(object), proto, { op: "object.non_null" }]),
      n(1),
    ],
  };
}

/** The text of the value `value` pushes, one level deeper: the answer goes to local `result`, and a value that is not plain ends. */
const nested = (
  d: JsonPlainOperands,
  { out, depth, result }: { readonly out: number; readonly depth: number; readonly result: number },
  value: readonly NeutralInstr[],
): NeutralInstr[] => [
  get(out),
  ...value,
  call(d.value),
  tee(result),
  n(CONTAINER),
  { op: "i32.eq" },
  ifEmpty<NeutralInstr>([get(out), ...value, get(depth), n(1), { op: "i32.add" }, call(d.container), set(result)]),
  get(result),
  { op: "i32.eqz" },
  ifEmpty(answer(NOT_PLAIN)),
];

/**
 * The value of a member whose name is written from `start` on. Afterwards local `separator` has the unit that comes before
 * the next one. A value without a text takes the name back.
 */
export const memberValue = (
  d: JsonPlainOperands,
  at: Readonly<Record<"out" | "depth" | "start" | "separator" | "result", number>>,
  value: readonly NeutralInstr[],
): NeutralInstr[] => {
  const written: NeutralInstr[] = [n(COMMA), set(at.separator)];
  return [
    ...value,
    objectIs(SMALL_INTEGER),
    ifEmpty<NeutralInstr>(
      [...smallInteger(d, at.out, value), ...written],
      [
        ...nested(d, at, value),
        ...equals(at.result, WITHOUT_TEXT),
        ifEmpty<NeutralInstr>(writeOutputField(d, at.out, "length", [get(at.start)]), written),
      ],
    ),
  ];
};

/** `[] -> [i32]`: the end of an object whose next member would come after the unit in `separator`. */
const closeObject = (d: JsonPlainOperands, out: number, separator: number): NeutralInstr[] => [
  ...equals(separator, OPEN),
  ifEmpty(units(d, out, "{}"), units(d, out, "}")),
  n(WRITTEN),
];
/** `(output, separator) -> i32`: {@link closeObject} as a function, for a record. */
export const buildJsonClose = (d: JsonPlainOperands): Definition => ({ locals: [], body: closeObject(d, 0, 1) });

/** `(output, array, depth) -> i32`: a dense array without holes. */
export function buildJsonArray(d: JsonPlainOperands, { types }: JsonArrayOperands): Definition {
  const [out, value, depth] = [0, 1, 2];
  const dense = denseLocals(types, 3);
  const { array, elements } = dense.at;
  const [size, index, result] = [5, 6, 7];
  return {
    locals: [...dense.locals, i32Local("size"), i32Local("index"), i32Local("result")],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...requireDense(types, [get(value)], dense.at),
          get(array),
          denseArrayField(types, "size"),
          tee(size),
          get(array),
          ...denseLength(types),
          { op: "i32.ne" },
          { op: "br_if", depth: 0 },
          get(out),
          get(array),
          call(d.plainPrototype),
          { op: "i32.eqz" },
          { op: "br_if", depth: 0 },
          get(array),
          { op: "object.non_null" },
          ...hasToJson(d),
          { op: "br_if", depth: 0 },
          ...units(d, out, "["),
          ...counterLoopInstrs<NeutralInstr>({
            i: index,
            bound: [get(size)],
            body: [
              get(index),
              ifEmpty(units(d, out, ",")),
              ...limitText(d, out, [n(0)]),
              ...nested(d, { out, depth, result }, [
                get(elements),
                get(index),
                { op: "sequence.get", type: types.elementsTypeIdx },
                { op: "value.to_object" },
              ]),
              ...equals(result, WITHOUT_TEXT),
              ifEmpty(units(d, out, "null")),
            ],
          }),
          ...units(d, out, "]"),
          ...answer(WRITTEN),
        ],
      },
      n(NOT_PLAIN),
    ],
  };
}

const INTEGRITY = flags.nonExtensible | flags.sealed | flags.frozen;
/** `[] -> [i32]`: whether the object in local `object` has other flags than `plain`. */
const isExotic = (d: JsonPlainOperands, object: number, plain = INTEGRITY): NeutralInstr[] => [
  get(object),
  recordGet(d.objectTypeIdx, OBJECT_FIELD.flags),
  n(~plain),
  { op: "i32.and" },
];

const endWhere = (test: readonly NeutralInstr[]): NeutralInstr[] => [...test, ifEmpty(answer(NOT_PLAIN))];

export const entryField = (
  d: JsonPlainOperands,
  entry: number,
  field: keyof typeof PROP_ENTRY_FIELD,
): NeutralInstr[] => [get(entry), recordGet(d.entryTypeIdx, PROP_ENTRY_FIELD[field])];

/**
 * The names of the object `object` in the order they came: `open` makes the places `base` to `top` of the order empty and
 * this object's, and `list` puts the number of the map's place `cursor`, from 1, where `entry`, which it holds, belongs.
 * It also tells whether an entry can be `toJSON`, by the length of its name or since it is hidden.
 */
function entryOrder(
  d: JsonPlainOperands,
  out: number,
  at: Readonly<Record<"object" | "capacity" | "cursor" | "entry" | "order" | "base" | "top" | "mayHaveToJson", number>>,
): { open: NeutralInstr[]; list: NeutralInstr[] } {
  const nextSeq: NeutralInstr[] = [get(at.object), recordGet(d.objectTypeIdx, OBJECT_FIELD.nextSeq)];
  const field = (name: keyof typeof PROP_ENTRY_FIELD) => entryField(d, at.entry, name);
  return {
    open: [
      ...endWhere([...nextSeq, get(at.capacity), n(LARGEST_ORDER_PER_PLACE), { op: "i32.mul" }, { op: "i32.gt_u" }]),
      ...outputField(d, out, "top"),
      tee(at.base),
      ...nextSeq,
      { op: "i32.add" },
      tee(at.top),
      ...outputField(d, out, "order"),
      tee(at.order),
      { op: "sequence.length" },
      { op: "i32.gt_u" },
      ifEmpty<NeutralInstr>([
        get(at.top),
        n(1),
        { op: "i32.shl" },
        { op: "sequence.new_default", type: d.order },
        tee(at.order),
        n(0),
        ...outputField(d, out, "order"),
        n(0),
        get(at.base),
        { op: "sequence.copy", to: d.order, from: d.order },
        ...writeOutputField(d, out, "order", [get(at.order), { op: "object.non_null" }]),
      ]),
      get(at.order),
      get(at.base),
      n(0),
      get(at.top),
      get(at.base),
      { op: "i32.sub" },
      { op: "sequence.fill", type: d.order },
      ...writeOutputField(d, out, "top", [get(at.top)]),
    ],
    list: [
      ...field("flags"),
      n(flags.enumerable),
      { op: "i32.and" },
      ifEmpty(
        [
          ...endWhere([
            ...field("flags"),
            n(flags.accessor | flags.moduleBinding),
            { op: "i32.and" },
            ...field("key"),
            objectIs(d.strings.anyStrTypeIdx),
            { op: "i32.eqz" },
            { op: "i32.or" },
          ]),
          get(at.order),
          get(at.base),
          ...field("seq"),
          { op: "i32.add" },
          get(at.cursor),
          n(1),
          { op: "i32.add" },
          { op: "sequence.set", type: d.order },
          ...field("key"),
          objectAs(d.strings.anyStrTypeIdx),
          recordGet(d.strings.anyStrTypeIdx, NATIVE_STR_FIELD_LEN),
          n("toJSON".length),
          { op: "i32.eq" },
          get(at.mayHaveToJson),
          { op: "i32.or" },
          set(at.mayHaveToJson),
        ],
        [n(1), set(at.mayHaveToJson)],
      ),
    ],
  };
}

/**
 * `(output, object, depth) -> i32`: an ordinary object whose enumerable properties are data properties with names. The
 * objects with fixed fields have a way of their own in front of this one (`record-json.ts`), and small ones are written
 * from what an earlier table taught (`json-known-tables.ts`).
 */
export function buildJsonObject(d: JsonPlainOperands): Definition {
  const [out, value, depth] = [0, 1, 2];
  const { at, locals } = localSlotTable(3, {
    object: { name: "object", type: nullableRef(d.objectTypeIdx) },
    map: { name: "map", type: nullableRef(d.mapTypeIdx) },
    capacity: i32Local("capacity"),
    cursor: i32Local("cursor"),
    entry: { name: "entry", type: nullableRef(d.entryTypeIdx) },
    order: { name: "order", type: nullableRef(d.order) },
    base: i32Local("base"),
    top: i32Local("top"),
    place: i32Local("place"),
    start: i32Local("start"),
    separator: i32Local("separator"),
    result: i32Local("result"),
    mayHaveToJson: i32Local("mayHaveToJson"),
    known: { name: "known", type: nullableRef(d.tableTypeIdx) },
  });
  const order = entryOrder(d, out, at);
  const key: NeutralInstr[] = [...entryField(d, at.entry, "key"), objectAs(d.strings.anyStrTypeIdx)];
  const writeEntry: NeutralInstr[] = [
    get(at.map),
    get(at.cursor),
    n(1),
    { op: "i32.sub" },
    { op: "sequence.get", type: d.mapTypeIdx },
    set(at.entry),
    ...outputField(d, out, "length"),
    set(at.start),
    ...quoted(d, out, key, [get(at.separator), n(COLON)]),
    // Index keys come first, in the order of their numbers. They start with a digit, which stands behind the quote now.
    ...outputField(d, out, "data"),
    get(at.start),
    n(2),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: d.strings.nativeStrDataTypeIdx },
    n("0".charCodeAt(0)),
    { op: "i32.sub" },
    n(10),
    { op: "i32.lt_u" },
    ifEmpty(endWhere(isIndex(d, key))),
    ...memberValue(d, { out, depth, ...at }, entryField(d, at.entry, "value")),
  ];
  return {
    locals,
    body: [
      get(value),
      objectAs(d.objectTypeIdx),
      set(at.object),
      ...endWhere(isExotic(d, at.object)),
      ...endWhere([get(out), get(at.object), call(d.plainPrototype), { op: "i32.eqz" }]),
      ...d.wrapperTypes.flatMap((type) => endWhere([get(value), objectIs(type)])),
      block([
        get(at.object),
        call(d.knownTable),
        tee(at.known),
        { op: "object.is_null" },
        miss,
        get(out),
        get(at.object),
        get(at.known),
        get(depth),
        call(d.knownObject),
        { op: "return" },
      ]),
      get(at.object),
      recordGet(d.objectTypeIdx, OBJECT_FIELD.props),
      tee(at.map),
      { op: "sequence.length" },
      set(at.capacity),
      ...order.open,
      ...scanLivePropertyEntries(
        { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
        at,
        order.list,
      ),
      get(at.mayHaveToJson),
      ifEmpty(endWhere([get(at.object), { op: "object.non_null" }, ...hasToJson(d)])),
      n(OPEN),
      set(at.separator),
      get(at.base),
      set(at.place),
      ...counterLoopInstrs<NeutralInstr>({
        i: at.place,
        bound: [get(at.top)],
        body: [
          // A nested object may have moved the order to a larger sequence.
          ...outputField(d, out, "order"),
          get(at.place),
          { op: "sequence.get", type: d.order },
          tee(at.cursor),
          ifEmpty(writeEntry),
        ],
      }),
      ...writeOutputField(d, out, "top", [get(at.base)]),
      ...closeObject(d, out, at.separator),
    ],
  };
}

/** `[] -> [i32]`: whether the buffer in local `data` may serve the next text. */
const isKeptRoom = (data: number): NeutralInstr[] => [
  get(data),
  { op: "sequence.length" },
  n(LARGEST_KEPT_ROOM),
  { op: "i32.le_u" },
];
const newRoom = (d: JsonPlainOperands, size: number): NeutralInstr[] => [
  n(size),
  { op: "sequence.new_default", type: d.strings.nativeStrDataTypeIdx },
];
/** `data` pushes the buffer. */
const newOutput = (d: JsonPlainOperands, data: readonly NeutralInstr[]): NeutralInstr[] => [
  ...data,
  n(0),
  globalGet(d.keptOrder),
  { op: "object.non_null" },
  n(0),
  ...objectPrototype(d),
  { op: "record.new", type: d.output },
];

/** The text that was written, as a string. It gets units of its own where the buffer serves the next text or is mostly empty. */
function outputText(d: JsonPlainOperands, out: number, data: number): NeutralInstr[] {
  const { nativeStrTypeIdx, nativeStrDataTypeIdx: type } = d.strings;
  const length = outputField(d, out, "length");
  return [
    ...outputField(d, out, "data"),
    set(data),
    ...isKeptRoom(data),
    ...length,
    n(1),
    { op: "i32.shl" },
    get(data),
    { op: "sequence.length" },
    { op: "i32.lt_u" },
    { op: "i32.or" },
    ifEmpty<NeutralInstr>([
      ...length,
      { op: "sequence.new_default", type },
      tee(data),
      n(0),
      ...outputField(d, out, "data"),
      n(0),
      ...length,
      { op: "sequence.copy", to: type, from: type },
    ]),
    ...length,
    n(0),
    get(data),
    { op: "object.non_null" },
    { op: "record.new", type: nativeStrTypeIdx },
  ];
}

/** `(output, text, separator) -> i32`: writes the quoted name `text` of a member and answers where that starts. */
export function buildJsonMemberName(d: JsonPlainOperands): Definition {
  const [out, name, separator] = [0, 1, 2];
  const { nativeStrTypeIdx, nativeStrDataTypeIdx: type } = d.strings;
  const { at, locals } = localSlotTable(3, {
    source: { name: "source", type: nullableRef(type) },
    data: { name: "data", type: nullableRef(type) },
    from: i32Local("from"),
    count: i32Local("count"),
    start: i32Local("start"),
    at: i32Local("at"),
    cursor: i32Local("cursor"),
  });
  return {
    locals,
    body: [
      get(name),
      recordGet(nativeStrTypeIdx, NATIVE_STR_FIELD_LEN),
      set(at.count),
      get(out),
      get(at.count),
      n(1),
      { op: "i32.add" },
      call(d.room),
      tee(at.data),
      ...outputField(d, out, "length"),
      tee(at.start),
      get(separator),
      { op: "sequence.set", type },
      get(at.start),
      n(1),
      { op: "i32.add" },
      set(at.at),
      ...copyFlat({ strTypeIdx: nativeStrTypeIdx, strDataTypeIdx: type }, name, at.count, at),
      ...writeOutputField(d, out, "length", [get(at.at), get(at.count), { op: "i32.add" }]),
      get(at.start),
    ],
  };
}

/**
 * `(output, value, depth, start, separator) -> i32`: {@link memberValue} as a function, for a member of a record. It
 * answers the unit that comes before the next member, or {@link NOT_PLAIN}.
 */
export function buildJsonMemberValue(d: JsonPlainOperands): Definition {
  const [out, value, depth, start, separator] = [0, 1, 2, 3, 4];
  const result = 5;
  return {
    locals: [i32Local("result")],
    body: [
      ...limitText(d, out, [n(0)]),
      ...memberValue(d, { out, depth, start, separator, result }, [get(value)]),
      get(separator),
    ],
  };
}

/**
 * `(key) -> string or null`: the quoted name and the colon of the members with this key. Null where such a member does
 * not stand where it came or can give its object a `toJSON`, and for long names.
 */
export function buildJsonQuotedKey(d: JsonPlainOperands): Definition {
  const [key, out, data] = [0, 1, 2];
  const none: NeutralInstr[] = [objectNull(d.strings.nativeStrTypeIdx), { op: "return" }];
  const text: NeutralInstr[] = [get(key), objectAs(d.strings.anyStrTypeIdx)];
  const hashOf = (pushed: readonly NeutralInstr[]): NeutralInstr[] => [...pushed, call(d.hashKey)];
  return {
    locals: [
      { name: "out", type: nullableRef(d.output) },
      { name: "data", type: nullableRef(d.strings.nativeStrDataTypeIdx) },
    ],
    body: [
      get(key),
      objectIs(d.strings.anyStrTypeIdx),
      { op: "i32.eqz" },
      ifEmpty(none),
      ...text,
      recordGet(d.strings.anyStrTypeIdx, NATIVE_STR_FIELD_LEN),
      n(LARGEST_QUOTED_KEY),
      { op: "i32.gt_u" },
      ifEmpty(none),
      ...isIndex(d, text),
      ifEmpty(none),
      // Another key with the same hash goes the longer way for nothing.
      ...hashOf([get(key), { op: "value.from_object" }]),
      ...hashOf(d.toJsonKey),
      { op: "i32.eq" },
      ifEmpty(none),
      ...newOutput(d, newRoom(d, FIRST_ROOM)),
      tee(out),
      ...text,
      n(0),
      n(COLON),
      call(d.longString),
      ...outputText(d, out, data),
    ],
  };
}

/** `(value) -> string or null`: the JSON text of plain data. */
export function buildJsonPlainText(d: JsonPlainOperands): Definition {
  const value = 0;
  const { at, locals } = localSlotTable(1, {
    out: { name: "out", type: nullableRef(d.output) },
    data: { name: "data", type: nullableRef(d.strings.nativeStrDataTypeIdx) },
  });
  const notPlain: NeutralInstr[] = [{ op: "value.null" }, { op: "return" }];
  const place: NeutralInstr[] = [globalGet(d.keptRoom.global), n(0)];
  const keptRoom: NeutralInstr[] = [...place, { op: "sequence.get", type: d.keptRoom.type }];
  const keepRoom = (data: readonly NeutralInstr[]): NeutralInstr[] => [
    ...place,
    ...data,
    { op: "sequence.set", type: d.keptRoom.type },
  ];
  return {
    locals,
    body: [
      // The general algorithm is quicker with a primitive.
      get(value),
      { op: "value.to_object" },
      objectIs(d.objectTypeIdx),
      { op: "i32.eqz" },
      ifEmpty(notPlain),
      ...d.ensureRealm,
      ...objectPrototype(d),
      ...hasToJson(d),
      ifEmpty(notPlain),
      ...keptRoom,
      { op: "object.is_null" },
      ifEmpty(keepRoom(newRoom(d, FIRST_ROOM))),
      ...newOutput(d, [...keptRoom, { op: "object.non_null" }]),
      tee(at.out),
      { op: "object.non_null" },
      get(value),
      { op: "value.to_object" },
      n(0),
      call(d.container),
      n(WRITTEN),
      { op: "i32.ne" },
      ifEmpty(notPlain),
      // It is a new one where the last was too small.
      ...outputField(d, at.out, "data"),
      tee(at.data),
      ...keptRoom,
      { op: "object.same" },
      { op: "i32.eqz" },
      ifEmpty<NeutralInstr>([
        ...isKeptRoom(at.data),
        ifEmpty<NeutralInstr>(keepRoom([get(at.data)]), [
          // One that is too large to be kept leaves the largest that is.
          ...keptRoom,
          { op: "sequence.length" },
          n(LARGEST_KEPT_ROOM),
          { op: "i32.lt_u" },
          ifEmpty(keepRoom(newRoom(d, LARGEST_KEPT_ROOM))),
        ]),
      ]),
      ...outputText(d, at.out, at.data),
      { op: "value.from_object" },
    ],
  };
}
