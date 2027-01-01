// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED, type BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { i32Const as n, localGet as get, localSet as set, localTee as tee } from "./emit-idioms.js";
import { objectField } from "./plain-own-entries.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { buildExactObjectKeyMatch, buildObjectHintedIndex } from "./object-key-bodies.js";
import { maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";

const miss: NeutralInstr = { op: "br_if", depth: 0 };
const absent: NeutralInstr = { op: "object.is_null" };
const eqz: NeutralInstr = { op: "i32.eqz" };

/** The live data that the prototype of a receiver holds under a key, null for a miss. A changed own data entry is still
 * a hit. Everything that may need the receiver as `this` or any further lookup is a miss.
 * `admit` leaves the block for a receiver whose own properties or type rule the prototype out; `prototype` pushes the
 * prototype. Both may keep an ordinary object in the local `held`. */
function buildPrototypeMethodRead(
  d: BuiltinFunctionPrototypeOperands,
  admit: (held: number) => readonly NeutralInstr[],
  prototype: (held: number) => readonly NeutralInstr[],
): BuiltinFunctionDefinition {
  const { hashedStringType, mapTypeIdx, entryTypeIdx, objectTypeIdx } = d;
  const [key, map, mask, cell, held] = [2, 3, 4, 5, 6];
  return {
    locals: [
      { name: "key", type: { kind: "anyref" } },
      { name: "map", type: { kind: "ref_null", typeIdx: mapTypeIdx } },
      { name: "size", type: { kind: "i32" } },
      { name: "cell", type: { kind: "ref_null", typeIdx: entryTypeIdx } },
      { name: "held", type: { kind: "ref_null", typeIdx: objectTypeIdx } },
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...admit(held),
          { op: "global.get", index: d.state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(1),
          { op: "value.to_object" },
          tee(key),
          { op: "object.is", type: hashedStringType },
          eqz,
          miss,
          ...prototype(held),
          { op: "record.get", type: objectTypeIdx, field: OBJECT_FIELD.props },
          tee(map),
          absent,
          miss,
          get(map),
          { op: "sequence.length" },
          tee(mask),
          eqz,
          miss,
          get(map),
          ...buildObjectHintedIndex(hashedStringType, key, [get(mask), n(1), { op: "i32.sub" }]),
          { op: "sequence.get", type: mapTypeIdx },
          tee(cell),
          absent,
          miss,
          ...buildExactObjectKeyMatch(entryTypeIdx, cell, key),
          eqz,
          miss,
          ...maskOwnDataEntryFlags(entryTypeIdx, cell),
          miss,
          get(cell),
          { op: "record.get", type: entryTypeIdx, field: PROP_ENTRY_FIELD.value },
          { op: "value.from_object" },
          { op: "return" },
        ],
      },
      { op: "value.null" },
    ],
  };
}

/** A primitive String starts its method lookup on the realm's linked String.prototype. */
export const buildStringPrototypeDataRead = (
  d: BuiltinFunctionPrototypeOperands,
  string: number,
  prototype: number,
): BuiltinFunctionDefinition =>
  buildPrototypeMethodRead(
    d,
    () => [get(0), { op: "value.to_object" }, { op: "object.is", type: string }, eqz, miss],
    () => [
      { op: "global.get", index: prototype },
      { op: "value.to_object" },
      { op: "object.as", type: d.objectTypeIdx },
    ],
  );

/**
 * (#10737) A keyed collection without a property of its own starts at the prototype it has now, whichever that is. The
 * read tests what the object holds, so no way of a program to give it another method has to be known.
 */
export const buildCollectionMethodRead = (
  d: BuiltinFunctionPrototypeOperands,
  collection: number,
): BuiltinFunctionDefinition =>
  buildPrototypeMethodRead(
    d,
    (held) => [
      get(0),
      { op: "value.to_object" },
      { op: "object.is", type: collection },
      eqz,
      miss,
      get(0),
      { op: "value.to_object" },
      { op: "object.as", type: d.objectTypeIdx },
      set(held),
      ...objectField(d, held, OBJECT_FIELD.count),
      miss,
    ],
    (held) => [...objectField(d, held, OBJECT_FIELD.proto), tee(held), absent, miss, get(held)],
  );
