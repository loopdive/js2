// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9332) The keys a for-in visits where the walked object is an ordinary one and no object on its chain has an
 * enumerable property: its own enumerable names in creation order. Nothing inherited can be listed then, and nothing
 * can be hidden, so no list of seen keys is needed. Every other receiver leaves the block and takes the general walk.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { ArgumentVectorTypes } from "./argument-vector-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import {
  blockLoop,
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
  recordGet,
  whileLoopInstrs,
} from "./emit-idioms.js";
import type { GlobalObjectOperands } from "./global-key-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { admitOrdinaryReceiver, refuseMarks } from "./ordinary-data-groups.js";
import { asOrdinaryObject, ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { scanLivePropertyEntries } from "./ordinary-object-storage-bodies.js";

type PlainForInOperands = BuiltinFunctionPrototypeOperands &
  ArgumentVectorTypes & { readonly globalObject?: GlobalObjectOperands };

const empty = { kind: "empty" } as const;
/** Marks that change neither which keys an object has nor their order. */
const HARMLESS_MARKS = flags.nonExtensible | flags.sealed | flags.frozen | flags.nullPrototype;
/** Numbers per stored key beyond which an array over them costs more than the general walk. */
const NUMBERS_PER_KEY = 4;
/** How many blocks lie around the body of a scan: its two tests, its loop and its block. */
const SCAN_DEPTH = 4;

/** Returns the list, or falls through where the general walk has to answer. */
export function plainForInKeys(d: PlainForInOperands, first: number): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { locals, at } = localSlotTable(first, {
    owner: { name: "plainOwner", type: nullableRef(d.objectTypeIdx) },
    scratch: { name: "plainScratch", type: { kind: "anyref" } },
    link: { name: "plainLink", type: nullableRef(d.objectTypeIdx) },
    map: { name: "plainMap", type: nullableRef(d.mapTypeIdx) },
    entry: { name: "plainEntry", type: nullableRef(d.entryTypeIdx) },
    names: { name: "plainNames", type: nullableRef(d.vectorArrayTypeIdx) },
    cursor: i32Local("plainCursor"),
    capacity: i32Local("plainCapacity"),
    span: i32Local("plainSpan"),
    count: i32Local("plainCount"),
  });
  const { owner, scratch, link, map, entry, names, cursor, capacity, span, count } = at;
  const field = (object: number, index: number): NeutralInstr[] => [get(object), recordGet(d.objectTypeIdx, index)];
  const entryField = (index: number): NeutralInstr[] => [get(entry), recordGet(d.entryTypeIdx, index)];
  const isObject = (object: number, global: number): NeutralInstr[] => [
    get(object),
    globalGet(global),
    ...asOrdinaryObject(d.objectTypeIdx),
    { op: "object.same" },
  ];
  const isEnumerable: NeutralInstr[] = [...entryField(PROP_ENTRY_FIELD.flags), n(flags.enumerable), { op: "i32.and" }];
  const eachEntry = (object: number, body: NeutralInstr[]): NeutralInstr[] => [
    ...field(object, OBJECT_FIELD.props),
    tee(map),
    { op: "sequence.length" },
    set(capacity),
    ...scanLivePropertyEntries(
      { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
      { map, cursor, capacity, entry },
      body,
    ),
  ];
  // The global object lists names its storage does not hold.
  const refuseGlobalObject = (object: number, depth: number): NeutralInstr[] =>
    d.globalObject ? [...isObject(object, d.globalObject.object), { op: "br_if", depth }] : [];

  const chain: NeutralInstr[] = [
    get(owner),
    set(link),
    blockLoop<NeutralInstr>([
      ...field(link, OBJECT_FIELD.proto),
      { op: "object.is_null" },
      ifEmpty<NeutralInstr>([
        // A null link that is not marked as the end of the chain stands for a parent the general walk finds.
        ...isObject(link, d.objectPrototype),
        ...field(link, OBJECT_FIELD.flags),
        n(flags.nullPrototype),
        { op: "i32.and" },
        { op: "i32.or" },
        { op: "br_if", depth: 2 },
        { op: "br", depth: 3 },
      ]),
      ...field(link, OBJECT_FIELD.proto),
      set(link),
      ...refuseMarks(d, link, HARMLESS_MARKS, 2),
      ...refuseGlobalObject(link, 2),
      ...field(link, OBJECT_FIELD.count),
      ifEmpty<NeutralInstr>(eachEntry(link, [...isEnumerable, { op: "br_if", depth: SCAN_DEPTH + 3 }])),
      { op: "br", depth: 0 },
    ]),
  ];
  const nameOf = (slot: number): NeutralInstr[] => [
    get(names),
    get(slot),
    { op: "sequence.get", type: d.vectorArrayTypeIdx },
  ];
  const ownNames: NeutralInstr[] = [
    // An object that kept few of the many keys it was given has few names among many numbers.
    ...field(owner, OBJECT_FIELD.nextSeq),
    tee(span),
    ...field(owner, OBJECT_FIELD.count),
    n(NUMBERS_PER_KEY),
    { op: "i32.mul" },
    ...field(owner, OBJECT_FIELD.props),
    { op: "sequence.length" },
    { op: "i32.add" },
    { op: "i32.gt_u" },
    { op: "br_if", depth: 0 },
    get(span),
    { op: "sequence.new_default", type: d.vectorArrayTypeIdx },
    set(names),
    ...eachEntry(owner, [
      ...isEnumerable,
      ...entryField(PROP_ENTRY_FIELD.key),
      { op: "object.is", type: d.propertySymbolType },
      { op: "i32.eqz" },
      { op: "i32.mul" },
      ifEmpty<NeutralInstr>([
        // An array index comes before every name, whatever its number.
        ...entryField(PROP_ENTRY_FIELD.key),
        { op: "value.from_object" },
        { op: "call", funcIdx: d.arrayIndex },
        { op: "i64.const", value: 0n },
        { op: "i64.ge_s" },
        { op: "br_if", depth: SCAN_DEPTH + 1 },
        get(names),
        ...entryField(PROP_ENTRY_FIELD.seq),
        ...entryField(PROP_ENTRY_FIELD.key),
        { op: "value.from_object" },
        { op: "sequence.set", type: d.vectorArrayTypeIdx },
      ]),
    ]),
    // Numbers without a listed name leave gaps.
    n(0),
    set(count),
    n(0),
    set(cursor),
    ...whileLoopInstrs<NeutralInstr>([
      get(cursor),
      get(span),
      { op: "i32.ge_u" },
      { op: "br_if", depth: 1 },
      ...nameOf(cursor),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      ifEmpty<NeutralInstr>([
        get(names),
        get(count),
        ...nameOf(cursor),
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
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          ...admitOrdinaryReceiver(d, owner, scratch, HARMLESS_MARKS),
          ...refuseGlobalObject(owner, 0),
          ...chain,
          ...ownNames,
        ],
      },
    ],
  };
}
