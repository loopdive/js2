// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../../wasm/model/instructions.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { entryField } from "./builtin-function-property-bodies.js";
import { PROP_ENTRY_FIELD } from "./object-layouts.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const empty = { kind: "empty" } as const;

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
  lastOffset = 8,
): Instr {
  const { hashedStringType } = d;
  const localTee = (index: number): Instr => ({ op: "local.tee", index });
  const uncertain = (depth: number): Instr => ({ op: "br_if", depth });
  const load = (index: Instr[]): Instr[] => [
    get(map),
    ...index,
    get(map),
    { op: "array.len" },
    n(1),
    { op: "i32.sub" },
    { op: "i32.and" },
    { op: "array.get", typeIdx: d.mapTypeIdx },
    localTee(entry),
    { op: "ref.is_null" },
  ];
  const unequalHash = (depth: number): Instr[] => [
    ...entryField(d, entry, PROP_ENTRY_FIELD.key),
    localTee(occupiedKey),
    { op: "ref.test", typeIdx: hashedStringType },
    { op: "i32.eqz" },
    uncertain(depth),
    get(occupiedKey),
    { op: "ref.cast", typeIdx: hashedStringType },
    { op: "struct.get", typeIdx: hashedStringType, fieldIdx: HASHED_STRING_HASH_FIELD },
    localTee(occupiedHash),
    { op: "i32.eqz" },
    uncertain(depth),
    get(hash),
    get(occupiedHash),
    { op: "i32.eq" },
    uncertain(depth),
  ];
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
