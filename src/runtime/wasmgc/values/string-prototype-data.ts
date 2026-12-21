// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr } from "../../../wasm/model/instructions.js";
import { BUILTIN_REALM_INITIALIZED, type BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { i32Const as n, localGet as get, localTee as tee } from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { buildExactObjectKeyMatch, buildObjectHintedIndex } from "./object-key-bodies.js";
import { maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";

const miss: Instr = { op: "br_if", depth: 0 };
const absent: Instr = { op: "ref.is_null" };
const eqz: Instr = { op: "i32.eqz" };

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
          { op: "any.convert_extern" },
          { op: "ref.test", typeIdx: string },
          eqz,
          miss,
          { op: "global.get", index: d.state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(1),
          { op: "any.convert_extern" },
          tee(key),
          { op: "ref.test", typeIdx: hashedStringType },
          eqz,
          miss,
          { op: "global.get", index: prototype },
          { op: "any.convert_extern" },
          { op: "ref.cast", typeIdx: objectTypeIdx },
          { op: "struct.get", typeIdx: objectTypeIdx, fieldIdx: OBJECT_FIELD.props },
          tee(map),
          absent,
          miss,
          get(map),
          { op: "array.len" },
          tee(mask),
          eqz,
          miss,
          get(map),
          ...buildObjectHintedIndex(hashedStringType, key, [get(mask), n(1), { op: "i32.sub" }]),
          { op: "array.get", typeIdx: mapTypeIdx },
          tee(cell),
          absent,
          miss,
          ...buildExactObjectKeyMatch(entryTypeIdx, cell, key),
          eqz,
          miss,
          ...maskOwnDataEntryFlags(entryTypeIdx, cell),
          miss,
          get(cell),
          { op: "struct.get", typeIdx: entryTypeIdx, fieldIdx: PROP_ENTRY_FIELD.value },
          { op: "extern.convert_any" },
          { op: "return" },
        ],
      },
      { op: "ref.null.extern" },
    ],
  };
}
