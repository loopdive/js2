// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { entryField } from "./builtin-function-property-bodies.js";
import { PROP_ENTRY_FIELD } from "./object-layouts.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";
import { localGet as get, localSet as set, i32Const as n } from "./emit-idioms.js";

const empty = { kind: "empty" } as const;
/** How far behind the slot of its hash a key may sit before the proof gives up. */
const LAST_OFFSET = 8;

export interface HashedProbeLocals {
  readonly entry: number;
  readonly map: number;
  readonly hash: number;
  readonly occupiedKey: number;
  readonly occupiedHash: number;
  readonly probe: number;
}

/** A null slot proves absence after a bounded run of unequal known hashes. An uncertain slot takes the full lookup. */
export function proveHashedOwnAbsence(
  d: Pick<BuiltinFunctionPrototypeOperands, "entryTypeIdx" | "mapTypeIdx" | "hashedStringType">,
  { entry, map, hash, occupiedKey, occupiedHash, probe }: HashedProbeLocals,
  uncertainDepth: number,
): NeutralInstr {
  const { hashedStringType } = d;
  const localTee = (index: number): PlainInstr => ({ op: "local.tee", index });
  const uncertain: PlainInstr = { op: "br_if", depth: uncertainDepth };
  return {
    op: "block",
    blockType: empty,
    body: [
      {
        op: "loop",
        blockType: empty,
        body: [
          get(map),
          get(probe),
          get(map),
          { op: "sequence.length" },
          n(1),
          { op: "i32.sub" },
          { op: "i32.and" },
          { op: "sequence.get", type: d.mapTypeIdx },
          localTee(entry),
          { op: "object.is_null" },
          { op: "br_if", depth: 1 },
          get(probe),
          get(hash),
          n(LAST_OFFSET),
          { op: "i32.add" },
          { op: "i32.eq" },
          uncertain,
          ...entryField(d, entry, PROP_ENTRY_FIELD.key),
          localTee(occupiedKey),
          { op: "object.is", type: hashedStringType },
          { op: "i32.eqz" },
          uncertain,
          get(occupiedKey),
          { op: "object.as", type: hashedStringType },
          { op: "record.get", type: hashedStringType, field: HASHED_STRING_HASH_FIELD },
          localTee(occupiedHash),
          { op: "i32.eqz" },
          uncertain,
          get(hash),
          get(occupiedHash),
          { op: "i32.eq" },
          uncertain,
          get(probe),
          n(1),
          { op: "i32.add" },
          set(probe),
          { op: "br", depth: 0 },
        ],
      },
    ],
  };
}
