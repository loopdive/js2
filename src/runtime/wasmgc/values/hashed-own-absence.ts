// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { entryField } from "./builtin-function-property-bodies.js";
import { PROP_ENTRY_FIELD } from "./object-layouts.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";
import { localGet as get, localSet as set, i32Const as n } from "./emit-idioms.js";

const empty = { kind: "empty" } as const;

export interface HashedProbeLocals {
  readonly entry: number;
  readonly map: number;
  readonly hash: number;
  readonly occupiedKey: number;
  readonly occupiedHash: number;
  readonly probe: number;
}

/** Leaves to `depth` unless the key of `entry` is surely another text than the one with `hash`: both know their hashes. */
export const unequalKeyHash = (
  { entryTypeIdx, hashedStringType }: Pick<BuiltinFunctionPrototypeOperands, "entryTypeIdx" | "hashedStringType">,
  {
    entry,
    hash,
    occupiedKey,
    occupiedHash,
  }: Pick<HashedProbeLocals, "entry" | "hash" | "occupiedKey" | "occupiedHash">,
  depth: number,
): NeutralInstr[] => {
  const uncertain: PlainInstr = { op: "br_if", depth };
  return [
    ...entryField({ entryTypeIdx }, entry, PROP_ENTRY_FIELD.key),
    { op: "local.tee", index: occupiedKey },
    { op: "object.is", type: hashedStringType },
    { op: "i32.eqz" },
    uncertain,
    get(occupiedKey),
    { op: "object.as", type: hashedStringType },
    { op: "record.get", type: hashedStringType, field: HASHED_STRING_HASH_FIELD },
    { op: "local.tee", index: occupiedHash },
    { op: "i32.eqz" },
    uncertain,
    get(hash),
    get(occupiedHash),
    { op: "i32.eq" },
    uncertain,
  ];
};

/** A null slot proves absence after a bounded run of unequal known hashes. An uncertain slot takes the full lookup. */
export function proveHashedOwnAbsence(
  d: Pick<BuiltinFunctionPrototypeOperands, "entryTypeIdx" | "mapTypeIdx" | "hashedStringType">,
  { entry, map, hash, occupiedKey, occupiedHash, probe }: HashedProbeLocals,
  uncertainDepth: number,
  lastOffset = 8,
): NeutralInstr {
  const localTee = (index: number): PlainInstr => ({ op: "local.tee", index });
  const uncertain = (depth: number): PlainInstr => ({ op: "br_if", depth });
  const load = (index: NeutralInstr[]): NeutralInstr[] => [
    get(map),
    ...index,
    get(map),
    { op: "sequence.length" },
    n(1),
    { op: "i32.sub" },
    { op: "i32.and" },
    { op: "sequence.get", type: d.mapTypeIdx },
    localTee(entry),
    { op: "object.is_null" },
  ];
  const unequalHash = (depth: number) => unequalKeyHash(d, { entry, hash, occupiedKey, occupiedHash }, depth);
  if (lastOffset === 1) {
    // The caller starts at the key hash. With no loop label, a miss is one
    // level closer. A second occupied slot is always uncertain.
    const miss = uncertainDepth - 1;
    return {
      op: "block",
      blockType: empty,
      body: [
        ...load([get(probe)]),
        { op: "br_if", depth: 0 },
        ...unequalHash(miss),
        ...load([get(probe), n(1), { op: "i32.add" }, localTee(probe)]),
        { op: "i32.eqz" },
        uncertain(miss),
      ],
    };
  }
  return {
    op: "block",
    blockType: empty,
    body: [
      {
        op: "loop",
        blockType: empty,
        body: [
          ...load([get(probe)]),
          { op: "br_if", depth: 1 },
          get(probe),
          get(hash),
          n(lastOffset),
          { op: "i32.add" },
          { op: "i32.eq" },
          uncertain(uncertainDepth),
          ...unequalHash(uncertainDepth),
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
