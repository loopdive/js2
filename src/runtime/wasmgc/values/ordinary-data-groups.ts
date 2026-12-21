// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { testEachKey } from "./builtin-function-property-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { buildExactObjectKeyMatch, buildObjectHintedIndex } from "./object-key-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "./ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const tee = (index: number): Instr => ({ op: "local.tee", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });
const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const empty = { kind: "empty" } as const;
const miss: Instr = { op: "br_if", depth: 0 };

/** The entire group requires ordinary, unmarked storage. */
function admitOrdinaryReceiver(d: BuiltinFunctionPrototypeOperands, owner: number, receiver: number): Instr[] {
  return [
    { op: "global.get", index: d.state },
    i32(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    get(0),
    { op: "any.convert_extern" },
    tee(receiver),
    { op: "ref.test", typeIdx: d.objectTypeIdx },
    { op: "i32.eqz" },
    miss,
    get(receiver),
    { op: "ref.cast", typeIdx: d.objectTypeIdx },
    tee(owner),
    { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx: OBJECT_FIELD.flags },
    miss,
    ...(d.stringWrapperType === undefined
      ? []
      : [get(owner), { op: "ref.test", typeIdx: d.stringWrapperType } as const, miss]),
  ];
}

const ownFlags = (d: BuiltinFunctionPrototypeOperands, entry: number, writable: boolean, depth = 0): Instr[] => [
  ...maskOwnDataEntryFlags(d.entryTypeIdx, entry, writable),
  i32(writable ? flags.writable : 0),
  { op: "i32.ne" },
  { op: "br_if", depth },
];

/** Resolve only existing data. The ordinary access owns every miss,
 * including realm-wide excluded names and a data payload of JS null. */
export function buildOrdinaryOwnDataRead(
  d: BuiltinFunctionPrototypeOperands,
  string: number,
  excluded: ReadonlyMap<number, readonly (readonly Instr[])[]>,
): { locals: LocalDef[]; body: Instr[] } {
  const [owner, scratch, entry, length] = [2, 3, 4, 5];
  return {
    locals: [
      { name: "owner", type: nullable(d.objectTypeIdx) },
      { name: "scratch", type: { kind: "anyref" } },
      { name: "entry", type: nullable(d.entryTypeIdx) },
      ...(excluded.size ? [{ name: "length", type: { kind: "i32" } as const }] : []),
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          ...admitOrdinaryReceiver(d, owner, scratch),
          get(1),
          { op: "any.convert_extern" },
          tee(scratch),
          { op: "ref.test", typeIdx: string },
          { op: "i32.eqz" },
          miss,
          ...(excluded.size
            ? ([
                get(scratch),
                { op: "ref.cast", typeIdx: string },
                { op: "struct.get", typeIdx: string, fieldIdx: 0 },
                set(length),
                ...[...excluded].flatMap(([width, keys]): Instr[] => [
                  get(length),
                  i32(width),
                  { op: "i32.eq" },
                  { op: "if", blockType: empty, then: testEachKey(d.sameValue, 1, keys, [{ op: "br_if", depth: 1 }]) },
                ]),
              ] satisfies Instr[])
            : []),
          get(owner),
          { op: "ref.as_non_null" },
          get(1),
          { op: "call", funcIdx: d.findOrdinary },
          tee(entry),
          { op: "ref.is_null" },
          miss,
          ...ownFlags(d, entry, false),
          get(entry),
          { op: "struct.get", typeIdx: d.entryTypeIdx, fieldIdx: PROP_ENTRY_FIELD.value },
          { op: "extern.convert_any" },
          { op: "return" },
        ],
      },
      { op: "ref.null.extern" },
    ],
  };
}

function admitOrdinaryTable(d: BuiltinFunctionPrototypeOperands, owner: number, map: number, mask: number): Instr[] {
  return [
    get(owner),
    { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx: OBJECT_FIELD.props },
    tee(map),
    { op: "ref.is_null" },
    miss,
    get(map),
    { op: "array.len" },
    tee(mask),
    { op: "i32.eqz" },
    miss,
    get(mask),
    i32(1),
    { op: "i32.sub" },
    set(mask),
  ];
}

const exactEntryKey = (d: BuiltinFunctionPrototypeOperands, entry: number, key: number): Instr[] => [
  ...buildExactObjectKeyMatch(d.entryTypeIdx, entry, key),
  { op: "i32.eqz" },
  miss,
];

/** Try one read followed by a copy or by two writes. Null means use the original operations. */
export function buildOrdinaryDataGroup(
  d: BuiltinFunctionPrototypeOperands,
  mode: "copy" | "replace",
): { locals: LocalDef[]; body: Instr[] } {
  const replacing = mode === "replace";
  const first = replacing ? 5 : 3;
  const owner = first;
  const map = owner + 1;
  const mask = map + 1;
  const key = mask + 1;
  const initial = key + 1;
  const target = initial + 1;
  const previous = target + 1;
  const entry = (fieldIdx: number): Instr => ({ op: "struct.get", typeIdx: d.entryTypeIdx, fieldIdx });
  const value = PROP_ENTRY_FIELD.value;
  const checkEntry = (keyArgument: number, entryLocal: number, writable: boolean): Instr[] => [
    get(keyArgument),
    { op: "any.convert_extern" },
    tee(key),
    { op: "ref.test", typeIdx: d.hashedStringType },
    { op: "i32.eqz" },
    miss,
    get(map),
    get(key),
    { op: "ref.cast", typeIdx: d.hashedStringType },
    { op: "struct.get", typeIdx: d.hashedStringType, fieldIdx: HASHED_STRING_HASH_FIELD },
    get(mask),
    { op: "i32.and" },
    { op: "array.get", typeIdx: d.mapTypeIdx },
    tee(entryLocal),
    { op: "ref.is_null" },
    miss,
    ...ownFlags(d, entryLocal, writable),
    ...exactEntryKey(d, entryLocal, key),
  ];
  const store = (destination: number, data: Instr[]): Instr[] => [
    get(destination),
    ...data,
    { op: "struct.set", typeIdx: d.entryTypeIdx, fieldIdx: value },
  ];
  const external = (index: number): Instr[] => [get(index), { op: "any.convert_extern" }];
  return {
    locals: [
      { name: "owner", type: nullable(d.objectTypeIdx) },
      { name: "entries", type: nullable(d.mapTypeIdx) },
      { name: "mask", type: { kind: "i32" } },
      { name: "key", type: { kind: "anyref" } },
      { name: "firstEntry", type: nullable(d.entryTypeIdx) },
      { name: "secondEntry", type: nullable(d.entryTypeIdx) },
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
          { op: "ref.is_null" },
          miss,
          ...(replacing ? store(initial, external(3)) : []),
          ...store(target, replacing ? external(4) : [get(previous)]),
          get(previous),
          { op: "extern.convert_any" },
          { op: "return" },
        ],
      },
      { op: "ref.null.extern" },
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
): Instr {
  return {
    op: "block",
    blockType: empty,
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          get(argument),
          { op: "any.convert_extern" },
          tee(key),
          { op: "ref.test", typeIdx: d.hashedStringType },
          { op: "i32.eqz" },
          miss,
          get(map),
          ...buildObjectHintedIndex(d.hashedStringType, key, [get(mask)]),
          { op: "array.get", typeIdx: d.mapTypeIdx },
          tee(entry),
          { op: "ref.is_null" },
          miss,
          // A tombstone may still hold this key after reinsertion elsewhere.
          ...ownFlags(d, entry, writable),
          ...exactEntryKey(d, entry, key),
          { op: "br", depth: 1 },
        ],
      },
      get(owner),
      { op: "ref.as_non_null" },
      get(argument),
      { op: "call", funcIdx: d.findOrdinary },
      tee(entry),
      { op: "ref.is_null" },
      { op: "br_if", depth: 1 },
      ...ownFlags(d, entry, writable, 1),
    ],
  };
}

/** Resolve all own data entries before writing, then read each source in assignment order. */
export function buildOrdinaryFourCopies(d: BuiltinFunctionPrototypeOperands): { locals: LocalDef[]; body: Instr[] } {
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
  const write: Instr[] = pairs.flatMap(({ source, target }) => [
    get(target),
    get(source),
    { op: "struct.get", typeIdx: d.entryTypeIdx, fieldIdx: PROP_ENTRY_FIELD.value },
    { op: "struct.set", typeIdx: d.entryTypeIdx, fieldIdx: PROP_ENTRY_FIELD.value },
  ]);
  return {
    locals: [
      { name: "owner", type: nullable(d.objectTypeIdx) },
      { name: "key", type: { kind: "anyref" } },
      { name: "entries", type: nullable(d.mapTypeIdx) },
      { name: "mask", type: { kind: "i32" } },
      ...pairs.flatMap(({ name }) => [
        { name: `${name}Source`, type: nullable(d.entryTypeIdx) },
        { name: `${name}Target`, type: nullable(d.entryTypeIdx) },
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
