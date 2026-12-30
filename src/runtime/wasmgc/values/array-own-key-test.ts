// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import {
  asEq,
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
} from "./emit-idioms.js";
import { unequalKeyHash } from "./hashed-own-absence.js";
import { searchByIdentity } from "./object-key-bodies.js";
import { admitOrdinaryTable } from "./ordinary-data-groups.js";
import { admitPlainObject, entryFlag, hasOnlyArrayLength, passedObject } from "./plain-own-entries.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags, PLAIN_MARKS } from "./ordinary-object-descriptor-common.js";
import {
  flatStringField,
  flatStringStart,
  NATIVE_STR_FIELD_LEN,
  HASHED_STRING_HASH_FIELD,
  type NativeStringLayout,
} from "./string-layouts.js";

/** What `js.object.try-array-has-own` answers where the general lookup has to. */
export const UNKNOWN_OWN_KEY = 2;

/**
 * (#9695) `js.object.try-array-has-own(object, key)`: 1 where a plain object or array owns the name, 0 where it has
 * none, else {@link UNKNOWN_OWN_KEY}. The key has to be a text that knows its hash and, for arrays alone,
 * cannot be an index. Ordinary objects hold even numeric names in their table.
 */
export function buildArrayOwnKeyTest(
  d: BuiltinFunctionPrototypeOperands,
  { nativeStrDataTypeIdx }: Pick<NativeStringLayout, "nativeStrDataTypeIdx">,
  lengthKey: readonly NeutralInstr[],
): BuiltinFunctionDefinition {
  const KEY = 1;
  const { at, locals } = localSlotTable(2, {
    owner: { name: "owner", type: nullableRef(d.objectTypeIdx) },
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
  const length = flatStringField(at.key, d.hashedStringType, NATIVE_STR_FIELD_LEN);
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...admitPlainObject(d, at.owner, passedObject(0), PLAIN_MARKS | flags.arrayExotic),
          ...passedObject(KEY),
          objectIs(d.hashedStringType),
          ...unless,
          ...passedObject(KEY),
          objectAs(d.hashedStringType),
          set(at.key),
          ...flatStringField(at.key, d.hashedStringType, HASHED_STRING_HASH_FIELD),
          tee(at.hash),
          ...unless,
          ...hasOnlyArrayLength(d, at.owner, [
            ...length,
            { op: "i32.eqz" },
            { op: "br_if", depth: 1 },
            ...flatStringStart(at.key, d.hashedStringType),
            { op: "sequence.get_unsigned", type: nativeStrDataTypeIdx },
            n(48),
            { op: "i32.sub" },
            n(10),
            { op: "i32.lt_u" },
            { op: "br_if", depth: 1 },
          ]),
          ifEmpty([
            ...length,
            n("length".length),
            { op: "i32.ne" },
            ifEmpty([n(0), { op: "return" }]),
            // A distinct string may still spell "length". Only identity proves a hit here.
            get(at.key),
            ...asEq(...lengthKey),
            { op: "object.same" },
            ifEmpty([n(1), { op: "return" }]),
          ]),
          ...admitOrdinaryTable(d, at.owner, at.map, at.mask),
          get(at.mask),
          get(at.hash),
          { op: "i32.and" },
          set(at.slot),
          searchByIdentity(
            { ...at, entryType: d.entryTypeIdx, mapType: d.mapTypeIdx },
            [get(at.key)],
            [
              ...entryFlag(d, at, flags.moduleBinding | flags.tombstone),
              { op: "br_if", depth: 3 },
              n(1),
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
