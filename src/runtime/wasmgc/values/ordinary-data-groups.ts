// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { buildExactObjectKeyMatch } from "./object-key-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const tee = (index: number): Instr => ({ op: "local.tee", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });
const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const empty = { kind: "empty" } as const;
const miss: Instr = { op: "br_if", depth: 0 };
const eqHeapType = -19;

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
  const object = (fieldIdx: number): Instr => ({ op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx });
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
    get(entryLocal),
    entry(PROP_ENTRY_FIELD.flags),
    i32(flags.accessor | flags.tombstone | (writable ? flags.writable : 0)),
    { op: "i32.and" },
    i32(writable ? flags.writable : 0),
    { op: "i32.ne" },
    miss,
    get(entryLocal),
    entry(PROP_ENTRY_FIELD.key),
    { op: "ref.test", typeIdx: eqHeapType },
    { op: "i32.eqz" },
    miss,
    ...buildExactObjectKeyMatch(d.entryTypeIdx, entryLocal, key),
    { op: "i32.eqz" },
    miss,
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
          { op: "global.get", index: d.state },
          i32(2),
          { op: "i32.ne" },
          miss,
          ...external(0),
          tee(key),
          { op: "ref.test", typeIdx: d.objectTypeIdx },
          { op: "i32.eqz" },
          miss,
          get(key),
          { op: "ref.cast", typeIdx: d.objectTypeIdx },
          tee(owner),
          object(OBJECT_FIELD.flags),
          miss,
          ...(d.stringWrapperType === undefined
            ? []
            : [get(owner), { op: "ref.test", typeIdx: d.stringWrapperType } as const, miss]),
          get(owner),
          object(OBJECT_FIELD.props),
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
