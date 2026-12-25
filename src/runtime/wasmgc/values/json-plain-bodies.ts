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
  blockLoop,
  counterLoopInstrs,
  equals,
  i32Const as n,
  i32Local,
  i64Const,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
  recordSet,
} from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { asOrdinaryObject, ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { scanLivePropertyEntries } from "./ordinary-object-storage-bodies.js";
import { NATIVE_STR_FIELD_LEN } from "./string-layouts.js";
import {
  type JsonOutputOperands,
  type JsonWriterDefinition as Definition,
  outputField,
  units,
  writeOutputField,
} from "./json-output-bodies.js";

/** What the writer of a value answers: the value is not plain, its text is written, or it has none (`undefined`). */
const NOT_PLAIN = 0;
const WRITTEN = 1;
const WITHOUT_TEXT = 2;

/** Deeper data, and so every cycle, is the general algorithm's. */
const LARGEST_DEPTH = 200;
/**
 * Longer texts are the general algorithm's, which needs no buffer for the whole. Even if every unit takes six to write,
 * a buffer of twice the text's size is one that engines allocate.
 */
const LARGEST_TEXT = 2 ** 25;
/** The order of an object's entries needs a place per name it ever had; one that had many more is the general algorithm's. */
const LARGEST_ORDER_PER_PLACE = 4;
const FIRST_ROOM = 64;
const FIRST_ORDER = 32;

const I32: ValType = { kind: "i32" };
const call = (funcIdx: FuncHandle): NeutralInstr => ({ op: "call", funcIdx });
const answer = (value: number): NeutralInstr[] => [n(value), { op: "return" }];

export const createJsonOrderType = (): TypeDef => ({
  kind: "array",
  name: "$JsonOrder",
  element: I32,
  mutable: true,
});

interface JsonArrayOperands {
  readonly types: DenseArrayTypes;
  /** %Array.prototype%, as {@link JsonPlainOperands.objectPrototype}. */
  readonly prototype: readonly NeutralInstr[];
  readonly write: FuncHandle;
}
export interface JsonPlainOperands extends JsonOutputOperands {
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
  /** `(f64) -> string`. */
  readonly numberToString: FuncHandle;
  readonly value: FuncHandle;
  readonly object: FuncHandle;
}

/** `[object] -> [i32]`: whether the ordinary object itself has a property `toJSON`. */
const hasToJson = (d: JsonPlainOperands): NeutralInstr[] => [
  ...d.toJsonKey,
  call(d.findOwn),
  { op: "object.is_null" },
  { op: "i32.eqz" },
];

/** Ends the writing where the text would get too long with the code units `more` pushes. */
const limitText = (d: JsonPlainOperands, out: number, more: readonly NeutralInstr[]): NeutralInstr[] => [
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
): NeutralInstr[] => [
  ...limitText(d, out, [...text, recordGet(d.strings.anyStrTypeIdx, NATIVE_STR_FIELD_LEN)]),
  get(out),
  ...text,
  ...around,
  call(d.string),
];

/** `(output, value, depth) -> i32`: one value. */
export function buildJsonValue(d: JsonPlainOperands): Definition {
  const [out, value, depth] = [0, 1, 2];
  const [number, integer] = [3, 4];
  const when = (test: readonly NeutralInstr[], then: NeutralInstr[]): NeutralInstr[] => [
    get(value),
    ...test,
    ifEmpty(then),
  ];
  const written = (text: string): NeutralInstr[] => [...units(d, out, text), ...answer(WRITTEN)];
  const container = (fn: FuncHandle): NeutralInstr[] => [get(out), get(value), get(depth), call(fn), { op: "return" }];
  return {
    locals: [{ name: "number", type: { kind: "f64" } }, i32Local("integer")],
    body: [
      ...when([{ op: "object.is_null" }], written("null")),
      ...when(
        [objectIs(d.strings.anyStrTypeIdx)],
        [...quoted(d, out, [get(value), objectAs(d.strings.anyStrTypeIdx)], [n(0), n(0)]), ...answer(WRITTEN)],
      ),
      ...when(
        [objectIs(SMALL_INTEGER)],
        [get(out), get(value), objectAs(SMALL_INTEGER), { op: "integer.unbox" }, call(d.integer), ...answer(WRITTEN)],
      ),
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
          call(d.numberToString),
          call(d.append),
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
      ...when(
        [objectIs(d.anyValueTypeIdx)],
        [
          get(value),
          objectAs(d.anyValueTypeIdx),
          recordGet(d.anyValueTypeIdx, 0),
          n(1),
          { op: "i32.eq" },
          ifEmpty(answer(WITHOUT_TEXT)),
          ...answer(NOT_PLAIN),
        ],
      ),
      get(depth),
      n(LARGEST_DEPTH),
      { op: "i32.gt_u" },
      ifEmpty(answer(NOT_PLAIN)),
      ...(d.arrays ? when([objectIs(d.arrays.types.arrayTypeIdx)], container(d.arrays.write)) : []),
      ...when([objectIs(d.objectTypeIdx)], container(d.object)),
      n(NOT_PLAIN),
    ],
  };
}

/** The [[Prototype]] of the object in local `object` is the one `prototype` pushes. */
const inheritsFrom = (d: JsonPlainOperands, object: number, prototype: readonly NeutralInstr[]): NeutralInstr[] => [
  get(object),
  recordGet(d.objectTypeIdx, OBJECT_FIELD.proto),
  ...prototype,
  ...asOrdinaryObject(d.objectTypeIdx),
  { op: "object.same" },
];

/** The text of the value `value` pushes, one level deeper: the answer goes to local `result`, and a value that is not plain ends. */
const nested = (
  d: JsonPlainOperands,
  { out, depth, result }: { readonly out: number; readonly depth: number; readonly result: number },
  value: readonly NeutralInstr[],
): NeutralInstr[] => [
  ...limitText(d, out, [n(0)]),
  get(out),
  ...value,
  get(depth),
  n(1),
  { op: "i32.add" },
  call(d.value),
  tee(result),
  { op: "i32.eqz" },
  ifEmpty(answer(NOT_PLAIN)),
];

/** `(output, array, depth) -> i32`: a dense array without holes. */
export function buildJsonArray(d: JsonPlainOperands, { types, prototype }: JsonArrayOperands): Definition {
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
          ...inheritsFrom(d, array, prototype),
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

const endWhere = (test: readonly NeutralInstr[]): NeutralInstr[] => [...test, ifEmpty(answer(NOT_PLAIN))];

const entryField = (d: JsonPlainOperands, entry: number, field: keyof typeof PROP_ENTRY_FIELD): NeutralInstr[] => [
  get(entry),
  recordGet(d.entryTypeIdx, PROP_ENTRY_FIELD[field]),
];

/**
 * The names of the object `object` in the order they came: `open` makes the places `base` to `top` of the order empty and
 * this object's, and `list` puts the number of the map's place `cursor`, from 1, where `entry`, which it holds, belongs.
 */
function entryOrder(
  d: JsonPlainOperands,
  out: number,
  at: Readonly<Record<"object" | "capacity" | "cursor" | "entry" | "order" | "base" | "top", number>>,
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
      ifEmpty([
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
      ]),
    ],
  };
}

const INTEGRITY = flags.nonExtensible | flags.sealed | flags.frozen;

/** `(output, object, depth) -> i32`: an ordinary object whose enumerable properties are data properties with names. */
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
  });
  const field = (name: keyof typeof PROP_ENTRY_FIELD) => entryField(d, at.entry, name);
  const order = entryOrder(d, out, at);
  const key: NeutralInstr[] = [...field("key"), objectAs(d.strings.anyStrTypeIdx)];
  const plain: NeutralInstr[] = [
    ...endWhere([get(at.object), recordGet(d.objectTypeIdx, OBJECT_FIELD.flags), n(~INTEGRITY), { op: "i32.and" }]),
    ...endWhere([...inheritsFrom(d, at.object, d.objectPrototype), { op: "i32.eqz" }]),
    ...d.wrapperTypes.flatMap((type) => endWhere([get(value), objectIs(type)])),
    ...endWhere([get(at.object), { op: "object.non_null" }, ...hasToJson(d)]),
  ];
  const writeEntry: NeutralInstr[] = [
    get(at.map),
    get(at.cursor),
    n(1),
    { op: "i32.sub" },
    { op: "sequence.get", type: d.mapTypeIdx },
    set(at.entry),
    // Index keys come first, in the order of their numbers.
    ...endWhere([...key, { op: "value.from_object" }, call(d.arrayIndex), i64Const(0n), { op: "i64.ge_s" }]),
    ...outputField(d, out, "length"),
    set(at.start),
    ...quoted(d, out, key, [get(at.separator), n(":".charCodeAt(0))]),
    ...nested(d, { out, depth, result: at.result }, field("value")),
    ...equals(at.result, WITHOUT_TEXT),
    ifEmpty<NeutralInstr>(writeOutputField(d, out, "length", [get(at.start)]), [
      n(",".charCodeAt(0)),
      set(at.separator),
    ]),
  ];
  return {
    locals,
    body: [
      get(value),
      objectAs(d.objectTypeIdx),
      set(at.object),
      ...plain,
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
      n("{".charCodeAt(0)),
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
      ...equals(at.separator, "{".charCodeAt(0)),
      ifEmpty(units(d, out, "{}"), units(d, out, "}")),
      ...writeOutputField(d, out, "top", [get(at.base)]),
      n(WRITTEN),
    ],
  };
}

/** `(value) -> string or null`: the JSON text of plain data. */
export function buildJsonPlainText(d: JsonPlainOperands): Definition {
  const value = 0;
  const { nativeStrTypeIdx, nativeStrDataTypeIdx: type } = d.strings;
  const { at, locals } = localSlotTable(1, {
    out: { name: "out", type: nullableRef(d.output) },
    data: { name: "data", type: nullableRef(type) },
  });
  const notPlain: NeutralInstr[] = [{ op: "value.null" }, { op: "return" }];
  const length = outputField(d, at.out, "length");
  const mayInheritToJson = (prototype: readonly NeutralInstr[]): NeutralInstr[] => [
    ...prototype,
    ...asOrdinaryObject(d.objectTypeIdx),
    ...hasToJson(d),
    ifEmpty(notPlain),
  ];
  const arrayPrototype = ({ prototype }: JsonArrayOperands): NeutralInstr[] => [
    ...mayInheritToJson(prototype),
    ...prototype,
    ...asOrdinaryObject(d.objectTypeIdx),
    recordGet(d.objectTypeIdx, OBJECT_FIELD.proto),
    ...d.objectPrototype,
    ...asOrdinaryObject(d.objectTypeIdx),
    { op: "object.same" },
    { op: "i32.eqz" },
    ifEmpty(notPlain),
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
      ...mayInheritToJson(d.objectPrototype),
      ...(d.arrays ? arrayPrototype(d.arrays) : []),
      n(FIRST_ROOM),
      { op: "sequence.new_default", type },
      n(0),
      n(FIRST_ORDER),
      { op: "sequence.new_default", type: d.order },
      n(0),
      { op: "record.new", type: d.output },
      tee(at.out),
      { op: "object.non_null" },
      get(value),
      { op: "value.to_object" },
      n(0),
      call(d.value),
      n(WRITTEN),
      { op: "i32.ne" },
      ifEmpty(notPlain),
      ...outputField(d, at.out, "data"),
      set(at.data),
      // A short text does not keep a buffer that is mostly empty.
      ...length,
      n(1),
      { op: "i32.shl" },
      get(at.data),
      { op: "sequence.length" },
      { op: "i32.lt_u" },
      ifEmpty<NeutralInstr>([
        ...length,
        { op: "sequence.new_default", type },
        tee(at.data),
        n(0),
        ...outputField(d, at.out, "data"),
        n(0),
        ...length,
        { op: "sequence.copy", to: type, from: type },
      ]),
      ...length,
      n(0),
      get(at.data),
      { op: "object.non_null" },
      { op: "record.new", type: nativeStrTypeIdx },
      { op: "value.from_object" },
    ],
  };
}
