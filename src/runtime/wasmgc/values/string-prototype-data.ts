// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED, type BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { i32Const as n, localGet as get, localTee as tee } from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { buildExactObjectKeyMatch, buildObjectHintedIndex } from "./object-key-bodies.js";
import { maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";

const miss: NeutralInstr = { op: "br_if", depth: 0 };
const absent: NeutralInstr = { op: "object.is_null" };
const eqz: NeutralInstr = { op: "i32.eqz" };

/** A primitive String starts its method lookup on the realm's linked
 * String.prototype. A changed own data entry is still a hit. Everything
 * that may need the receiver as `this` or any further lookup is a miss. */
export function buildStringPrototypeDataRead(
  d: BuiltinFunctionPrototypeOperands,
  string: number,
  prototype: number,
): BuiltinFunctionDefinition {
  const { hashedStringType, mapTypeIdx, entryTypeIdx, objectTypeIdx } = d;
  const [key, map, mask, cell] = [2, 3, 4, 5];
  return {
    locals: [
      { name: "key", type: { kind: "anyref" } },
      { name: "map", type: { kind: "ref_null", typeIdx: mapTypeIdx } },
      { name: "size", type: { kind: "i32" } },
      { name: "cell", type: { kind: "ref_null", typeIdx: entryTypeIdx } },
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          get(0),
          { op: "value.to_object" },
          { op: "object.is", type: string },
          eqz,
          miss,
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
          { op: "global.get", index: prototype },
          { op: "value.to_object" },
          { op: "object.as", type: objectTypeIdx },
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
