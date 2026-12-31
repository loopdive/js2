// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) The realm's half of `Object.defineProperty`, `Object.defineProperties` (and `Object.create`'s second
 * argument) and `Object.getOwnPropertyDescriptor`. The caller has already tested the target's kind (a TypeError for a
 * primitive, the run-time abort for a kind the kernel does not serve) and taken ToPropertyKey, in the specification's
 * order; these bodies continue from there over the Property Descriptor record (`descriptor-record-bodies.ts`).
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, type PlainInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { argumentVectorEach, argumentVectorElement } from "./argument-vector-bodies.js";
import {
  definePropertyOrThrow,
  descriptorRecordLocals,
  fromDescriptorRecord,
  fromPropertyDescriptor,
  getField,
  storeDescriptorRecord,
  type DescriptorRecordOperands,
} from "./descriptor-record-bodies.js";
import { abortUnmodelledRow } from "./builtin-function-property-bodies.js";
import { isHeldObject } from "./emit-idioms.js";
import { eachDetachedKey, TABLE_WALK_LOCALS, tableWalkFrom, type TableWalkLocals } from "./global-key-bodies.js";
import { targetOfProxy } from "./proxy-realm-bodies.js";
import { CREATE_DATA_PROPERTY, type SourceObjectDefinition } from "./source-object-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import {
  abortAtPartialReceivers,
  DESCRIBED_KEYS_LOCALS,
  describedKeys,
  eachOwnKey,
  type GlobalObjectNameOperands,
  type OwnKeyWalkOperands,
  type PartialOwnKeyReceiver,
} from "./own-key-walk-bodies.js";

export interface ObjectStaticOperands extends DescriptorRecordOperands, OwnKeyWalkOperands {
  readonly newVector: FuncHandle;
  readonly push: FuncHandle;
}

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });
const EXTERNREF = { kind: "externref" } as const;

/** Only the array length descriptor has a complete non-throwing rejection path.
 * Preserve exceptions from descriptor getters and both length conversions. */
export function buildReflectArrayLength(convert: FuncHandle, define: FuncHandle): SourceObjectDefinition {
  const record = descriptorRecordLocals(3);
  const [word, value, getter, setter] = record.slots as [number, number, number, number];
  return {
    locals: record.locals,
    body: [
      get(2),
      call(convert),
      ...storeDescriptorRecord(record.slots),
      get(0),
      get(1),
      get(value),
      get(getter),
      get(setter),
      get(word),
      { op: "f64.convert_i32_u" },
      n(0),
      call(define),
    ],
  };
}

/** `js.object.descriptor-define(object, key, attributes)`: ToPropertyDescriptor, then DefinePropertyOrThrow. */
export function buildDescriptorDefineDefinition(
  d: ObjectStaticOperands,
  toPropertyDescriptor: FuncHandle,
): SourceObjectDefinition {
  const record = descriptorRecordLocals(3);
  return {
    locals: record.locals,
    body: [
      get(2),
      call(toPropertyDescriptor),
      ...storeDescriptorRecord(record.slots),
      ...definePropertyOrThrow(d, [get(0)], [get(1)], record.slots),
    ],
  };
}

/**
 * `js.object.define-element-data(object, key, value, word)`: DefinePropertyOrThrow of a data property. An instance whose
 * prototype is a proxy is of the proxy kind (`proxy-realm-bodies.ts`), and its target has its properties.
 */
export const buildDefineElementDataDefinition = (d: ObjectStaticOperands): SourceObjectDefinition => ({
  locals: [],
  body: [
    ...(d.proxyTypeIdx === undefined ? [] : targetOfProxy(d.proxyTypeIdx)),
    get(0),
    get(1),
    get(2),
    get(3),
    call(d.defineData),
    { op: "drop" },
  ],
});

/**
 * `js.object.descriptors-define(object, properties)`: ObjectDefineProperties (§20.1.2.3.1). Every own enumerable
 * property of `properties` is read and converted (in own-key order) before the first define, so a TypeError in a later
 * descriptor defines nothing; (#7377) the keys come from the realm's own-key walk (`eachOwnKey`), Symbols included. The
 * records wait in an argument vector, five entries each (key, value, getter, setter, the word as an i31).
 */
export function buildDescriptorsDefineDefinition(
  d: ObjectStaticOperands & GlobalObjectNameOperands,
  toPropertyDescriptor: FuncHandle,
): SourceObjectDefinition {
  const [keys, list, index, key, field] = [2, 3, 4, 5, 6];
  const record = descriptorRecordLocals(7);
  const [word, value, getter, setter] = record.slots as [number, number, number, number];
  const element = (offset: number): NeutralInstr[] =>
    argumentVectorElement(d, [get(list)], offset ? [get(index), n(offset), { op: "i32.add" }] : [get(index)]);
  const push = (value: NeutralInstr[]): NeutralInstr[] => [get(list), ...value, call(d.push)];
  // Only the attribute word of [[GetOwnProperty]] decides: an absent key's word is 0, not enumerable.
  const collect: NeutralInstr[] = [
    get(word),
    n(flags.enumerable),
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...getField(d, 1, [get(key)], field),
        get(field),
        call(toPropertyDescriptor),
        ...storeDescriptorRecord(record.slots),
        ...push([get(key)]),
        ...push([get(value)]),
        ...push([get(getter)]),
        ...push([get(setter)]),
        ...push([get(word), { op: "integer.box" }, { op: "value.from_object" }]),
      ],
    },
  ];
  const apply: NeutralInstr[] = [
    ...element(0),
    set(key),
    ...element(1),
    set(value),
    ...element(2),
    set(getter),
    ...element(3),
    set(setter),
    ...element(4),
    { op: "value.to_object" },
    { op: "object.as", type: SMALL_INTEGER },
    { op: "integer.unbox" },
    set(word),
    ...definePropertyOrThrow(d, [get(0)], [get(key)], record.slots),
  ];
  const own: LocalDef[] = [
    ...["keys", "list"].map((name) => ({ name, type: EXTERNREF })),
    { name: "index", type: { kind: "i32" } },
    ...["key", "field"].map((name) => ({ name, type: EXTERNREF })),
    ...record.locals,
  ];
  const walk = { keys, index, key, word };
  return {
    locals: [...own, ...(d.globalObject ? DESCRIBED_KEYS_LOCALS : [])],
    body: [
      call(d.newVector),
      set(list),
      ...eachOwnKey(d, [get(1)], walk, collect, describedKeys(d, [get(1)], walk, 2 + own.length)),
      ...argumentVectorEach(d, [get(list)], index, 5, apply),
    ],
  };
}

/** CreateDataProperty(the object in `object`, `name`, the value) through the descriptor pack's public define. */
const dataField =
  (d: ObjectStaticOperands, defineOwn: FuncHandle, object: number) =>
  (name: string, fieldValue: NeutralInstr[]): NeutralInstr[] => [
    get(object),
    ...d.key(name),
    ...fieldValue,
    { op: "f64.const", value: CREATE_DATA_PROPERTY },
    call(defineOwn),
  ];

/**
 * (#8166) `js.object.descriptor-fields(object, attributes)`: FromPropertyDescriptor(ToPropertyDescriptor(attributes))
 * onto `object`, with only the fields the descriptor has (a proxy's [[DefineOwnProperty]] passes its trap such an
 * object).
 */
export function buildDescriptorFieldsDefinition(
  d: ObjectStaticOperands,
  toPropertyDescriptor: FuncHandle,
  defineOwn: FuncHandle,
): SourceObjectDefinition {
  const record = descriptorRecordLocals(2);
  return {
    locals: record.locals,
    body: [
      get(1),
      call(toPropertyDescriptor),
      ...storeDescriptorRecord(record.slots),
      ...fromDescriptorRecord(d, dataField(d, defineOwn, 0), record.slots),
    ],
  };
}

/**
 * `js.object.own-descriptor(object, key)`: [[GetOwnProperty]], then FromPropertyDescriptor onto a new ordinary object
 * (`create`, the realm's `create-default`), or `undefined` for an absent key. Each field is CreateDataProperty through
 * the descriptor pack's public define, `defineOwn`.
 */
export function buildOwnDescriptorDefinition(
  d: ObjectStaticOperands,
  create: readonly NeutralInstr[],
  defineOwn: FuncHandle,
): SourceObjectDefinition {
  const [entryFlags, value, getter, setter, result] = [2, 3, 4, 5, 6];
  return {
    locals: [
      { name: "flags", type: { kind: "i32" } },
      ...["value", "getter", "setter", "result"].map((name) => ({ name, type: EXTERNREF })),
    ],
    body: [
      get(0),
      get(1),
      call(d.ownDescriptor),
      set(setter),
      set(getter),
      set(value),
      set(entryFlags),
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: [...d.undefinedValue, { op: "return" }] },
      ...create,
      set(result),
      ...fromPropertyDescriptor(d, dataField(d, defineOwn, result), [entryFlags, value, getter, setter]),
      get(result),
    ],
  };
}

/** The held receivers whose own keys the integrity walk cannot see all of. */
interface OwnKeyCompleteness {
  readonly partialReceivers: readonly PartialOwnKeyReceiver[];
}

type IntegrityOperands = OwnKeyWalkOperands &
  OwnKeyCompleteness & {
    /** (#9262) Where the program freezes the built-ins: whether the object is one of them (`isFrozenBuiltIn`). */
    readonly isFrozenBuiltIn?: readonly NeutralInstr[];
  };

const INTEGRITY_OBJECT = 0;
const INTEGRITY_FROZEN = 1;
const INTEGRITY_KEYS = { keys: 2, index: 3, key: 4, word: 5 } as const;
const INTEGRITY_LOCALS: SourceObjectDefinition["locals"] = [
  { name: "keys", type: EXTERNREF },
  { name: "index", type: { kind: "i32" } },
  { name: "key", type: EXTERNREF },
  { name: "word", type: { kind: "i32" } },
];

/**
 * The attributes of the own property whose descriptor word is in `INTEGRITY_KEYS.word` that the integrity level
 * clears: `configurable`, and `writable` too where the level is frozen (an accessor has no `writable`). Zero where the
 * property already has that level.
 */
const attributesAboveLevel = (): NeutralInstr[] => [
  get(INTEGRITY_KEYS.word),
  n(flags.configurable | flags.writable),
  n(flags.configurable),
  get(INTEGRITY_FROZEN),
  { op: "select" },
  { op: "i32.and" },
];

/** A frozen built-in has every level, also where the realm does not know all of its own keys. */
const returnAtFrozenBuiltIn = ({ isFrozenBuiltIn }: IntegrityOperands): NeutralInstr[] =>
  isFrozenBuiltIn
    ? [...isFrozenBuiltIn, { op: "if", blockType: { kind: "empty" }, then: [n(1), { op: "return" }] }]
    : [];

/**
 * The own keys of the object that SetIntegrityLevel visits. (#9787) The global object's are those it stores: a global its
 * storage lacks has a named stop at every write by a key, and a declared key with a binding of its own that code writes
 * stops here, since the level would not reach the binding.
 */
function integrityKeys(d: SetIntegrityOperands, walk: TableWalkLocals): NeutralInstr[] {
  const object = [get(INTEGRITY_OBJECT)];
  const ownKeys = [...object, call(d.ownKeys)];
  if (!d.globalObject) return ownKeys;
  const abort = (): NeutralInstr[] => abortUnmodelledRow(d, [...object, { op: "value.to_object" }]);
  return [
    ...isHeldObject(object, [{ op: "global.get", index: d.globalObject.object }]),
    {
      op: "if",
      blockType: { kind: "val", type: EXTERNREF },
      then: [...eachDetachedKey(d, walk, abort(), abort), ...object, call(d.storedOwnKeys!)],
      else: ownKeys,
    },
  ];
}

/** TestIntegrityLevel needs only extensibility and own descriptor attributes. */
export function buildTestIntegrityDefinition(
  d: IntegrityOperands & { readonly isExtensible: FuncHandle },
): SourceObjectDefinition {
  const object = [get(INTEGRITY_OBJECT)];
  const returnFalse: NeutralInstr = { op: "if", blockType: { kind: "empty" }, then: [n(0), { op: "return" }] };
  return {
    locals: [...INTEGRITY_LOCALS],
    body: [
      ...returnAtFrozenBuiltIn(d),
      ...object,
      call(d.isExtensible),
      returnFalse,
      ...abortAtPartialReceivers(d.partialReceivers, object),
      ...eachOwnKey(d, object, INTEGRITY_KEYS, [...attributesAboveLevel(), returnFalse]),
      n(1),
    ],
  };
}

interface SetIntegrityOperands
  extends IntegrityOperands, Pick<GlobalObjectNameOperands, "globalObject" | "storedOwnKeys" | "unmodelled"> {
  readonly preventExtensions: FuncHandle;
  readonly defineAttributes: FuncHandle;
  readonly defineData: FuncHandle;
}

/**
 * SetIntegrityLevel, answering true: the kernel's PreventExtensions of an ordinary object always succeeds. A property
 * already at the level is left alone, its define a no-op: so (#7350 B3c) are a String object's virtual indices, which
 * are frozen and which no define may store.
 */
export function buildSetIntegrityDefinition(d: SetIntegrityOperands): SourceObjectDefinition {
  const object = INTEGRITY_OBJECT;
  const { key, word } = INTEGRITY_KEYS;
  const define: NeutralInstr[] = [
    get(INTEGRITY_FROZEN),
    get(word),
    n(flags.accessor),
    { op: "i32.and" },
    { op: "i32.eqz" },
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "val", type: EXTERNREF },
      then: [
        get(object),
        get(key),
        { op: "value.null" },
        { op: "f64.const", value: flags.configurableSpecified | flags.writableSpecified },
        call(d.defineData),
      ],
      else: [get(object), get(key), { op: "f64.const", value: flags.configurableSpecified }, call(d.defineAttributes)],
    },
    { op: "drop" },
  ];
  const visit: NeutralInstr[] = [...attributesAboveLevel(), { op: "if", blockType: { kind: "empty" }, then: define }];
  return {
    locals: [...INTEGRITY_LOCALS, ...(d.globalObject ? TABLE_WALK_LOCALS : [])],
    body: [
      ...returnAtFrozenBuiltIn(d),
      ...abortAtPartialReceivers(d.partialReceivers, [get(object)]),
      get(object),
      call(d.preventExtensions),
      { op: "drop" },
      ...eachOwnKey(d, [get(object)], INTEGRITY_KEYS, visit, integrityKeys(d, tableWalkFrom(INTEGRITY_KEYS.word + 1))),
      n(1),
    ],
  };
}
