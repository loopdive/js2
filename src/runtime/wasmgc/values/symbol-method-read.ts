// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import {
  block,
  miss,
  i32Const as n,
  i32If,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { entryField, hasOnlyArrayLength, objectField } from "./plain-own-entries.js";
import { objectSymbolHash, searchByIdentity } from "./object-key-bodies.js";
import {
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  maskOwnDataEntryFlags,
} from "./ordinary-object-descriptor-common.js";

/**
 * (#9590) `js.object.try-read-symbol-method(object, symbol)`: the data property an ordinary object or its prototype
 * holds under a well-known symbol, or null where the whole [[Get]] has to answer. An array finds its iterator so, and a
 * regular expression its `replace`, without a walk that first asks whether the realm knows all keys on the way.
 */
export function buildSymbolMethodRead(d: BuiltinFunctionPrototypeOperands): BuiltinFunctionDefinition {
  const [receiver, key, owner, entry, map, mask, slot, symbol, hash] = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  /** Whether `owner` lacks the key: every symbol is one object. */
  const find: NeutralInstr[] = [
    get(hash),
    ...objectField(d, owner, OBJECT_FIELD.props),
    tee(map),
    { op: "sequence.length" },
    n(1),
    { op: "i32.sub" },
    tee(mask),
    { op: "i32.and" },
    set(slot),
    block([
      searchByIdentity(
        { map, mask, slot, entry, entryType: d.entryTypeIdx, mapType: d.mapTypeIdx },
        [get(symbol)],
        [
          ...entryField(d, { entry }, PROP_ENTRY_FIELD.flags),
          n(flags.tombstone),
          { op: "i32.and" },
          { op: "i32.eqz" },
          { op: "br_if", depth: 3 },
        ],
      ),
    ]),
    get(entry),
    { op: "object.is_null" },
  ];
  const missInBlock: NeutralInstr = { op: "br_if", depth: 1 };
  return {
    locals: [
      { name: "owner", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "map", type: { kind: "ref_null", typeIdx: d.mapTypeIdx } },
      ...["mask", "slot"].map(i32Local),
      { name: "symbol", type: { kind: "ref_null", typeIdx: d.propertySymbolType } },
      i32Local("hash"),
    ],
    body: [
      block([
        get(receiver),
        { op: "value.to_object" },
        { op: "object.is", type: d.objectTypeIdx },
        { op: "i32.eqz" },
        miss,
        get(receiver),
        { op: "value.to_object" },
        { op: "object.as", type: d.objectTypeIdx },
        set(owner),
        get(key),
        { op: "value.to_object" },
        { op: "object.as", type: d.propertySymbolType },
        tee(symbol),
        ...objectSymbolHash(d.propertySymbolType),
        set(hash),
        ...hasOnlyArrayLength(d, owner),
        i32If([n(1)], find),
        ifEmpty([
          // Such an object can have the key without the realm's knowledge.
          ...objectField(d, owner, OBJECT_FIELD.flags),
          n(BUILTIN_IDENTITY_ONLY_FLAG),
          { op: "i32.and" },
          missInBlock,
          ...objectField(d, owner, OBJECT_FIELD.proto),
          tee(owner),
          { op: "object.is_null" },
          missInBlock,
          ...find,
          missInBlock,
        ]),
        ...maskOwnDataEntryFlags(d.entryTypeIdx, entry),
        miss,
        ...entryField(d, { entry }, PROP_ENTRY_FIELD.value),
        { op: "value.from_object" },
        { op: "return" },
      ]),
      { op: "value.null" },
    ],
  };
}
