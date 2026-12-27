// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import {
  i32Const as n,
  i32Local,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
} from "./emit-idioms.js";
import { unequalKeyHash } from "./hashed-own-absence.js";
import { searchByIdentity } from "./object-key-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD, type NativeStringLayout } from "./string-layouts.js";

/** What `js.object.try-array-has-own` answers where the general lookup has to. */
export const UNKNOWN_OWN_KEY = 2;

/**
 * (#9695) `js.object.try-array-has-own(object, key)`: 1 where an array has an own property of the name, 0 where it has
 * none, else {@link UNKNOWN_OWN_KEY}. The key has to be a text that knows its hash and begins with no digit: an array
 * keeps its elements outside of its table.
 */
export function buildArrayOwnKeyTest(
  d: BuiltinFunctionPrototypeOperands,
  { nativeStrDataTypeIdx }: Pick<NativeStringLayout, "nativeStrDataTypeIdx">,
): BuiltinFunctionDefinition {
  const [OBJECT, KEY] = [0, 1];
  const { at, locals } = localSlotTable(2, {
    array: { name: "array", type: nullableRef(d.objectTypeIdx) },
    key: { name: "name", type: nullableRef(d.hashedStringType) },
    map: { name: "map", type: nullableRef(d.mapTypeIdx) },
    entry: { name: "entry", type: nullableRef(d.entryTypeIdx) },
    hash: i32Local("hash"),
    mask: i32Local("mask"),
    slot: i32Local("slot"),
    occupiedKey: { name: "occupiedKey", type: { kind: "eqref" } },
    occupiedHash: i32Local("occupiedHash"),
  });
  const unknown: NeutralInstr = { op: "br_if", depth: 0 };
  const unless: NeutralInstr[] = [{ op: "i32.eqz" }, unknown];
  const operand = (index: number, type: number, into: number): NeutralInstr[] => [
    ...[get(index), { op: "value.to_object" } as const, objectIs(type), ...unless],
    ...[get(index), { op: "value.to_object" } as const, objectAs(type), set(into)],
  ];
  const name = (field: number): NeutralInstr[] => [get(at.key), recordGet(d.hashedStringType, field)];
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...operand(OBJECT, d.objectTypeIdx, at.array),
          get(at.array),
          recordGet(d.objectTypeIdx, OBJECT_FIELD.flags),
          n(flags.arrayExotic | BUILTIN_IDENTITY_ONLY_FLAG),
          { op: "i32.and" },
          n(flags.arrayExotic),
          { op: "i32.ne" },
          unknown,
          ...operand(KEY, d.hashedStringType, at.key),
          ...[...name(HASHED_STRING_HASH_FIELD), tee(at.hash), ...unless],
          ...[...name(0), ...unless],
          ...[...name(2), ...name(1), { op: "sequence.get_unsigned", type: nativeStrDataTypeIdx } as const],
          ...[n(48), { op: "i32.sub" } as const, n(10), { op: "i32.lt_u" } as const, unknown],
          get(at.array),
          recordGet(d.objectTypeIdx, OBJECT_FIELD.props),
          tee(at.map),
          { op: "sequence.length" },
          n(1),
          { op: "i32.sub" },
          tee(at.mask),
          get(at.hash),
          { op: "i32.and" },
          set(at.slot),
          searchByIdentity(
            { ...at, entryType: d.entryTypeIdx, mapType: d.mapTypeIdx },
            [get(at.key)],
            [
              get(at.entry),
              recordGet(d.entryTypeIdx, PROP_ENTRY_FIELD.flags),
              n(flags.tombstone),
              { op: "i32.and" },
              { op: "i32.eqz" },
              { op: "return" },
            ],
            unequalKeyHash(d, at, 2),
          ),
          n(0),
          { op: "return" },
        ],
      },
      n(UNKNOWN_OWN_KEY),
    ],
  };
}
