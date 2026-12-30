// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { testEachKey } from "./builtin-function-property-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { buildExactObjectKeyMatch, buildObjectHintedIndex } from "./object-key-bodies.js";
import { guardOrdinaryObject } from "./fresh-ordinary-record-body.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  FROZEN_OBJECT,
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  storeOwnDataValue,
} from "./ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";
import { localGet as get, localSet as set, localTee as tee, i32Const as i32, nullableRef } from "./emit-idioms.js";

const empty = { kind: "empty" } as const;
const miss: NeutralInstr = { op: "br_if", depth: 0 };

/** Single reads also admit array tables and integrity flags. All writes still require unmarked ordinary storage. */
function admitOrdinaryReceiver(
  d: BuiltinFunctionPrototypeOperands,
  owner: number,
  receiver: number,
  allowed = 0,
): NeutralInstr[] {
  return [
    { op: "global.get", index: d.state },
    i32(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    get(0),
    { op: "value.to_object" },
    tee(receiver),
    { op: "object.is", type: d.objectTypeIdx },
    { op: "i32.eqz" },
    miss,
    get(receiver),
    { op: "object.as", type: d.objectTypeIdx },
    set(owner),
    ...guardOrdinaryObject(
      { objectType: d.objectTypeIdx, stringWrapperType: d.stringWrapperType },
      owner,
      miss,
      allowed,
    ),
  ];
}

const ownFlags = (
  d: BuiltinFunctionPrototypeOperands,
  entry: number,
  required: boolean | "fixed",
  depth = 0,
): NeutralInstr[] => [
  ...maskOwnDataEntryFlags(d.entryTypeIdx, entry, required),
  i32(required === true ? flags.writable : 0),
  { op: "i32.ne" },
  { op: "br_if", depth },
];

/** What an own data access answers where the ordinary one is to be made. */
export const OWN_DATA_MISS = {
  read: { op: "value.null" },
  fixed: { op: "value.null" },
  write: i32(0),
} as const satisfies Record<string, NeutralInstr>;

/** Resolve only existing data. The ordinary access owns every miss, including realm-wide excluded names, a read's data
 * payload of JS null and (#9153) a write to data that is read only. */
export function buildOrdinaryOwnDataAccess(
  d: BuiltinFunctionPrototypeOperands,
  string: number,
  excluded: ReadonlyMap<number, readonly (readonly NeutralInstr[])[]>,
  access: keyof typeof OWN_DATA_MISS,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const writing = access === "write";
  const writtenValue = 2;
  const [owner, scratch, entry, length] = writing ? [3, 4, 5, 6] : [2, 3, 4, 5];
  const answer: NeutralInstr[] = writing
    ? storeOwnDataValue(d.entryTypeIdx, entry, writtenValue)
    : [
        get(entry),
        { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
        { op: "value.from_object" },
      ];
  return {
    locals: [
      { name: "owner", type: nullableRef(d.objectTypeIdx) },
      { name: "scratch", type: { kind: "anyref" } },
      { name: "entry", type: nullableRef(d.entryTypeIdx) },
      ...(excluded.size ? [{ name: "length", type: { kind: "i32" } as const }] : []),
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          // An array's length and exposed indices are ordinary own entries.
          // A dense index absent from the table still takes the full access.
          ...admitOrdinaryReceiver(d, owner, scratch, writing ? 0 : FROZEN_OBJECT | flags.arrayExotic),
          get(1),
          { op: "value.to_object" },
          tee(scratch),
          { op: "object.is", type: string },
          { op: "i32.eqz" },
          miss,
          ...(excluded.size
            ? ([
                get(scratch),
                { op: "object.as", type: string },
                { op: "record.get", type: string, field: 0 },
                set(length),
                ...[...excluded].flatMap(([width, keys]): NeutralInstr[] => [
                  get(length),
                  i32(width),
                  { op: "i32.eq" },
                  { op: "if", blockType: empty, then: testEachKey(d.sameValue, 1, keys, [{ op: "br_if", depth: 1 }]) },
                ]),
              ] satisfies NeutralInstr[])
            : []),
          get(owner),
          { op: "object.non_null" },
          get(1),
          { op: "call", funcIdx: d.findOrdinary },
          tee(entry),
          { op: "object.is_null" },
          miss,
          ...ownFlags(d, entry, access === "fixed" ? "fixed" : writing),
          ...answer,
          { op: "return" },
        ],
      },
      OWN_DATA_MISS[access],
    ],
  };
}

export function admitOrdinaryTable(
  d: BuiltinFunctionPrototypeOperands,
  owner: number,
  map: number,
  mask: number,
): NeutralInstr[] {
  return [
    get(owner),
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.props },
    tee(map),
    { op: "object.is_null" },
    miss,
    get(map),
    { op: "sequence.length" },
    tee(mask),
    { op: "i32.eqz" },
    miss,
    get(mask),
    i32(1),
    { op: "i32.sub" },
    set(mask),
  ];
}

const exactEntryKey = (d: BuiltinFunctionPrototypeOperands, entry: number, key: number): NeutralInstr[] => [
  ...buildExactObjectKeyMatch(d.entryTypeIdx, entry, key),
  { op: "i32.eqz" },
  miss,
];

/** Try one read followed by a copy or by two writes. Null means use the original operations. */
export function buildOrdinaryDataGroup(
  d: BuiltinFunctionPrototypeOperands,
  mode: "copy" | "replace",
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const replacing = mode === "replace";
  const first = replacing ? 5 : 3;
  const owner = first;
  const map = owner + 1;
  const mask = map + 1;
  const key = mask + 1;
  const initial = key + 1;
  const target = initial + 1;
  const previous = target + 1;
  const entry = (fieldIdx: number): NeutralInstr => ({ op: "record.get", type: d.entryTypeIdx, field: fieldIdx });
  const value = PROP_ENTRY_FIELD.value;
  const checkEntry = (keyArgument: number, entryLocal: number, writable: boolean): NeutralInstr[] => [
    get(keyArgument),
    { op: "value.to_object" },
    tee(key),
    { op: "object.is", type: d.hashedStringType },
    { op: "i32.eqz" },
    miss,
    get(map),
    get(key),
    { op: "object.as", type: d.hashedStringType },
    { op: "record.get", type: d.hashedStringType, field: HASHED_STRING_HASH_FIELD },
    get(mask),
    { op: "i32.and" },
    { op: "sequence.get", type: d.mapTypeIdx },
    tee(entryLocal),
    { op: "object.is_null" },
    miss,
    ...ownFlags(d, entryLocal, writable),
    ...exactEntryKey(d, entryLocal, key),
  ];
  const store = (destination: number, data: NeutralInstr[]): NeutralInstr[] => [
    get(destination),
    ...data,
    { op: "record.set", type: d.entryTypeIdx, field: value },
  ];
  const external = (index: number): NeutralInstr[] => [get(index), { op: "value.to_object" }];
  return {
    locals: [
      { name: "owner", type: nullableRef(d.objectTypeIdx) },
      { name: "entries", type: nullableRef(d.mapTypeIdx) },
      { name: "mask", type: { kind: "i32" } },
      { name: "key", type: { kind: "anyref" } },
      { name: "firstEntry", type: nullableRef(d.entryTypeIdx) },
      { name: "secondEntry", type: nullableRef(d.entryTypeIdx) },
      { name: "previous", type: { kind: "anyref" } },
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          ...admitOrdinaryReceiver(d, owner, key),
          ...admitOrdinaryTable(d, owner, map, mask),
          ...checkEntry(1, initial, replacing),
          ...checkEntry(2, target, true),
          // A null property value is a normal result. Leave both entries intact
          // and let the existing operations produce it rather than allocate a result wrapper.
          get(initial),
          entry(value),
          tee(previous),
          { op: "object.is_null" },
          miss,
          ...(replacing ? store(initial, external(3)) : []),
          ...store(target, replacing ? external(4) : [get(previous)]),
          get(previous),
          { op: "value.from_object" },
          { op: "return" },
        ],
      },
      { op: "value.null" },
    ],
  };
}

interface ProbedTable {
  readonly owner: number;
  readonly map: number;
  readonly mask: number;
  readonly key: number;
}

/** A stale slot hint must go through the ordinary own lookup, including collision probing. */
function resolveCopyEntry(
  d: BuiltinFunctionPrototypeOperands,
  { owner, map, mask, key }: ProbedTable,
  argument: number,
  entry: number,
  writable: boolean,
): NeutralInstr {
  return {
    op: "block",
    blockType: empty,
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          get(argument),
          { op: "value.to_object" },
          tee(key),
          { op: "object.is", type: d.hashedStringType },
          { op: "i32.eqz" },
          miss,
          get(map),
          ...buildObjectHintedIndex(d.hashedStringType, key, [get(mask)]),
          { op: "sequence.get", type: d.mapTypeIdx },
          tee(entry),
          { op: "object.is_null" },
          miss,
          // A tombstone may still hold this key after reinsertion elsewhere.
          ...ownFlags(d, entry, writable),
          ...exactEntryKey(d, entry, key),
          { op: "br", depth: 1 },
        ],
      },
      get(owner),
      { op: "object.non_null" },
      get(argument),
      { op: "call", funcIdx: d.findOrdinary },
      tee(entry),
      { op: "object.is_null" },
      { op: "br_if", depth: 1 },
      ...ownFlags(d, entry, writable, 1),
    ],
  };
}

/** Resolve all own data entries before writing, then read each source in assignment order. */
export function buildOrdinaryFourCopies(d: BuiltinFunctionPrototypeOperands): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  const owner = 9;
  const key = owner + 1;
  const map = key + 1;
  const mask = map + 1;
  const table = { owner, key, map, mask };
  const pairs = ["first", "second", "third", "fourth"].map((name, offset) => ({
    name,
    sourceKey: 1 + 2 * offset,
    source: mask + 1 + 2 * offset,
    target: mask + 2 + 2 * offset,
  }));
  const resolve = pairs.flatMap(({ sourceKey, source, target }) => [
    resolveCopyEntry(d, table, sourceKey, source, false),
    resolveCopyEntry(d, table, sourceKey + 1, target, true),
  ]);
  const write: NeutralInstr[] = pairs.flatMap(({ source, target }) => [
    get(target),
    get(source),
    { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
    { op: "record.set", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
  ]);
  return {
    locals: [
      { name: "owner", type: nullableRef(d.objectTypeIdx) },
      { name: "key", type: { kind: "anyref" } },
      { name: "entries", type: nullableRef(d.mapTypeIdx) },
      { name: "mask", type: { kind: "i32" } },
      ...pairs.flatMap(({ name }) => [
        { name: `${name}Source`, type: nullableRef(d.entryTypeIdx) },
        { name: `${name}Target`, type: nullableRef(d.entryTypeIdx) },
      ]),
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          ...admitOrdinaryReceiver(d, owner, key),
          ...admitOrdinaryTable(d, owner, map, mask),
          ...resolve,
          ...write,
          i32(1),
          { op: "return" },
        ],
      },
      i32(0),
    ],
  };
}
