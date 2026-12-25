// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9332) The keys a for-in visits where the walked object is an ordinary one and no object on its chain has an
 * enumerable property: its own enumerable names in creation order. Nothing inherited can be listed then, and nothing
 * can be hidden, so no list of seen keys is needed. Every other receiver takes the general walk behind this.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { ArgumentVectorTypes } from "./argument-vector-bodies.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import {
  globalGet,
  i32Const as n,
  i32Local,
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
  whileLoopInstrs,
} from "./emit-idioms.js";
import { eachOrdinaryParent, guardOrdinaryObject } from "./fresh-ordinary-record-body.js";
import type { GlobalObjectOperands } from "./global-key-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { asOrdinaryObject, ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { scanLivePropertyEntries } from "./ordinary-object-storage-bodies.js";

type PlainForInOperands = BuiltinFunctionPrototypeOperands &
  ArgumentVectorTypes & { readonly globalObject?: GlobalObjectOperands };

/** Marks that change neither which keys an object has nor their order. */
const ALLOWED_MARKS = flags.nonExtensible | flags.sealed | flags.frozen | flags.nullPrototype;
/** Names come from an array over all numbers the object gave to keys: as many as this per key, beside its table's length. */
const NUMBERS_PER_KEY = 4;
/** How many blocks lie around the body of a scan: its two tests, its loop and its block. */
const SCAN_DEPTH = 4;

const slotTable = (d: PlainForInOperands, first: number) =>
  localSlotTable(first, {
    owner: { name: "plainOwner", type: nullableRef(d.objectTypeIdx) },
    parent: { name: "plainParent", type: nullableRef(d.objectTypeIdx) },
    link: { name: "plainLink", type: nullableRef(d.objectTypeIdx) },
    map: { name: "plainMap", type: nullableRef(d.mapTypeIdx) },
    entry: { name: "plainEntry", type: nullableRef(d.entryTypeIdx) },
    names: { name: "plainNames", type: nullableRef(d.vectorArrayTypeIdx) },
    cursor: i32Local("plainCursor"),
    capacity: i32Local("plainCapacity"),
    span: i32Local("plainSpan"),
    count: i32Local("plainCount"),
  });
type Slots = ReturnType<typeof slotTable>["at"];

const objectField = (d: PlainForInOperands, object: number, index: number): NeutralInstr[] => [
  get(object),
  recordGet(d.objectTypeIdx, index),
];
const entryField = (d: PlainForInOperands, { entry }: Slots, index: number): NeutralInstr[] => [
  get(entry),
  recordGet(d.entryTypeIdx, index),
];
const entryFlag = (d: PlainForInOperands, at: Slots, flag: number): NeutralInstr[] => [
  ...entryField(d, at, PROP_ENTRY_FIELD.flags),
  n(flag),
  { op: "i32.and" },
];
const isObject = (d: PlainForInOperands, object: number, global: number): NeutralInstr[] => [
  get(object),
  globalGet(global),
  ...asOrdinaryObject(d.objectTypeIdx),
  { op: "object.same" },
];
/** The global object lists names its storage does not hold. */
const refuseGlobalObject = (d: PlainForInOperands, object: number, depth: number): NeutralInstr[] =>
  d.globalObject ? [...isObject(d, object, d.globalObject.object), { op: "br_if", depth }] : [];

/** `body`, {@link SCAN_DEPTH} blocks deep, for every entry of `object`. */
function eachEntry(d: PlainForInOperands, at: Slots, object: number, body: NeutralInstr[]): NeutralInstr[] {
  return [
    ...objectField(d, object, OBJECT_FIELD.props),
    tee(at.map),
    { op: "sequence.length" },
    set(at.capacity),
    ...scanLivePropertyEntries(
      { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
      at,
      body,
    ),
  ];
}

/** Leaves the block around it where the receiver or an object on its chain is not a plain one or would add a key. */
function admitReceiver(d: PlainForInOperands, at: Slots): NeutralInstr[] {
  const { owner, parent, link } = at;
  const plain = { objectType: d.objectTypeIdx, stringWrapperType: d.stringWrapperType };
  const fail = (depth: number): NeutralInstr => ({ op: "br_if", depth });
  return [
    globalGet(d.state),
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    fail(0),
    get(0),
    { op: "value.to_object" },
    objectIs(d.objectTypeIdx),
    { op: "i32.eqz" },
    fail(0),
    get(0),
    { op: "value.to_object" },
    objectAs(d.objectTypeIdx),
    tee(owner),
    set(parent),
    ...guardOrdinaryObject(plain, owner, fail(0), ALLOWED_MARKS),
    ...refuseGlobalObject(d, owner, 0),
    eachOrdinaryParent(
      plain,
      { cursor: parent, next: link },
      {
        fail,
        endsAt: isObject(d, parent, d.objectPrototype),
        allowed: ALLOWED_MARKS,
        body: [
          ...refuseGlobalObject(d, parent, 2),
          ...objectField(d, parent, OBJECT_FIELD.count),
          ifEmpty<NeutralInstr>(
            eachEntry(d, at, parent, [...entryFlag(d, at, flags.enumerable), fail(SCAN_DEPTH + 3)]),
          ),
        ],
      },
    ),
  ];
}

/**
 * Puts each enumerable name at the number it was created by. Leaves the block around it for a key with an order of its
 * own, for a module's binding, whose read may throw, and for few keys among many numbers.
 */
function collectNames(d: PlainForInOperands, at: Slots): NeutralInstr[] {
  const { owner, names, span } = at;
  const key: NeutralInstr[] = entryField(d, at, PROP_ENTRY_FIELD.key);
  return [
    ...objectField(d, owner, OBJECT_FIELD.nextSeq),
    tee(span),
    ...objectField(d, owner, OBJECT_FIELD.count),
    n(NUMBERS_PER_KEY),
    { op: "i32.mul" },
    ...objectField(d, owner, OBJECT_FIELD.props),
    { op: "sequence.length" },
    { op: "i32.add" },
    { op: "i32.gt_u" },
    { op: "br_if", depth: 0 },
    get(span),
    { op: "sequence.new_default", type: d.vectorArrayTypeIdx },
    set(names),
    ...eachEntry(d, at, owner, [
      ...entryFlag(d, at, flags.moduleBinding),
      { op: "br_if", depth: SCAN_DEPTH },
      ...key,
      objectIs(d.propertySymbolType),
      { op: "i32.eqz" },
      ifEmpty<NeutralInstr>([
        ...key,
        { op: "value.from_object" },
        { op: "call", funcIdx: d.arrayIndex },
        { op: "i64.const", value: 0n },
        { op: "i64.ge_s" },
        { op: "br_if", depth: SCAN_DEPTH + 1 },
        ...entryFlag(d, at, flags.enumerable),
        ifEmpty<NeutralInstr>([
          get(names),
          ...entryField(d, at, PROP_ENTRY_FIELD.seq),
          ...key,
          { op: "value.from_object" },
          { op: "sequence.set", type: d.vectorArrayTypeIdx },
        ]),
      ]),
    ]),
  ];
}

/** Closes the gaps numbers without a listed name leave, and returns the list. */
function returnNames(d: PlainForInOperands, { names, cursor, span, count }: Slots): NeutralInstr[] {
  const name: NeutralInstr[] = [get(names), get(cursor), { op: "sequence.get", type: d.vectorArrayTypeIdx }];
  return [
    n(0),
    set(count),
    n(0),
    set(cursor),
    ...whileLoopInstrs<NeutralInstr>([
      get(cursor),
      get(span),
      { op: "i32.ge_u" },
      { op: "br_if", depth: 1 },
      ...name,
      { op: "object.is_null" },
      { op: "i32.eqz" },
      ifEmpty<NeutralInstr>([
        get(names),
        get(count),
        ...name,
        { op: "sequence.set", type: d.vectorArrayTypeIdx },
        ...increment(count),
      ]),
      ...increment(cursor),
    ]),
    get(count),
    get(names),
    { op: "object.non_null" },
    { op: "record.new", type: d.vectorTypeIdx },
    { op: "value.from_object" },
    { op: "return" },
  ];
}

/** Returns the list, or falls through where the general walk has to answer. */
export function plainForInKeys(d: PlainForInOperands, first: number): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { locals, at } = slotTable(d, first);
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [...admitReceiver(d, at), ...collectNames(d, at), ...returnNames(d, at)],
      },
    ],
  };
}
