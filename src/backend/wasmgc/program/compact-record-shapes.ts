// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  localSlotTable,
  whileLoopInstrs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { field, nil, nullable, recordSlots, shapeKey, type RecordLayout } from "./compact-record-storage.js";

const edgeBits = 9,
  literalProbes = 16,
  multiplier = 0x9e3779b1 | 0;
const ref = (typeIdx: number) => ({ kind: "ref", typeIdx }) as const;
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const i32 = { kind: "i32" } as const;
export const LOOKUP_ONLY_ORDINAL = -1;

// A shared row may outlive every instance using it. Admit only references already
// rooted by immutable globals. The hash selects candidates, never proves membership.
function literalPool(d: RecordLayout, globals: GlobalDef<NeutralInstr>[], hashOffset: number) {
  const keys = globals.flatMap((key, index) => {
    const { type, init } = key;
    const hash = init.at(-hashOffset);
    return literalPropertyKey(key, d.hashedString) &&
      (type.kind === "ref" || type.kind === "ref_null") &&
      hash?.op === "i32.const"
      ? [{ index, hash: hash.value }]
      : [];
  });
  const bits = Math.min(13, Math.max(4, Math.ceil(Math.log2(keys.length * 2))));
  const size = 1 << bits;
  const pool = Array.from({ length: size }, () => nil(d.hashedString));
  for (const { index, hash } of keys) {
    const start = Math.imul(hash, multiplier) >>> (32 - bits);
    for (let i = 0; i < literalProbes; i++) {
      const slot = (start + i) & (size - 1);
      if (pool[slot]!.op !== "object.null") continue;
      pool[slot] = global(index);
      break;
    }
  }
  return { bits, pool };
}

function probe(
  bits: number,
  limit: number,
  index: number,
  budget: number,
  body: NeutralInstr[],
  shape: number,
): NeutralInstr[] {
  return [
    n(multiplier),
    { op: "i32.mul" },
    n(32 - bits),
    { op: "i32.shr_u" },
    set(index),
    n(limit),
    set(budget),
    ...whileLoopInstrs([
      ...body,
      get(budget),
      n(1),
      { op: "i32.sub" },
      tee(budget),
      { op: "i32.eqz" },
      ifEmpty([nil(shape), { op: "return" }]),
      get(index),
      n(1),
      { op: "i32.add" },
      n((1 << bits) - 1),
      { op: "i32.and" },
      set(index),
    ]),
  ];
}

function transition(d: RecordLayout, edges: number, literals: number, bits: number): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(4, {
    hash: { name: "hash", type: i32 },
    slot: { name: "slot", type: i32 },
    budget: { name: "budget", type: i32 },
    candidate: { name: "candidate", type: nullable(d.shape) },
    literal: { name: "literal", type: i32 },
  });
  const keyHash = 3;
  // A parent is immutable and fixes the next ordinal. Only a miss needs to
  // authenticate the literal. Cache hits check both identities, including collisions.
  return {
    name: "__record_transition",
    typeIdx: literals + 1,
    exported: false,
    locals,
    body: [
      get(0),
      field(d.shape, 2),
      n(0x01000193),
      { op: "i32.mul" },
      get(keyHash),
      { op: "i32.xor" },
      tee(at.hash),
      get(at.hash),
      n(16),
      { op: "i32.shr_u" },
      { op: "i32.xor" },
      ...probe(
        edgeBits,
        8,
        at.slot,
        at.budget,
        [
          global(d.emptyShape + 1),
          get(at.slot),
          { op: "sequence.get", type: edges },
          tee(at.candidate),
          { op: "object.is_null" },
          { op: "br_if", depth: 1 },
          get(at.candidate),
          field(d.shape, 0),
          get(0),
          { op: "object.same" },
          get(at.candidate),
          field(d.shape, 1),
          get(1),
          { op: "object.same" },
          { op: "i32.and" },
          ifEmpty([get(at.candidate), { op: "return" }]),
        ],
        d.shape,
      ),
      // An unverified append may reuse an existing edge, never create one.
      get(2),
      n(LOOKUP_ONLY_ORDINAL),
      { op: "i32.eq" },
      ifEmpty([nil(d.shape), { op: "return" }]),
      get(keyHash),
      ...probe(
        bits,
        literalProbes,
        at.literal,
        at.budget,
        [
          global(d.emptyShape + 2),
          get(at.literal),
          { op: "sequence.get", type: literals },
          get(1),
          { op: "object.same" },
          { op: "br_if", depth: 1 },
        ],
        d.shape,
      ),
      global(d.emptyShape + 1),
      get(at.slot),
      get(0),
      get(1),
      get(at.hash),
      ...recordSlots.flatMap((i): NeutralInstr[] => [
        get(2),
        n(i),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "val", type: nullable(d.hashedString) },
          then: [get(1)],
          else: [get(0), shapeKey(d, i)],
        },
      ]),
      { op: "record.new", type: d.shape },
      tee(at.candidate),
      { op: "sequence.set", type: edges },
      get(at.candidate),
    ],
  };
}

export function installRecordShapes(
  d: RecordLayout,
  { types, globals, functions }: Pick<PhysicalModuleStorage<NeutralInstr>, "types" | "globals" | "functions">,
  edges: number,
  stringFields: number,
) {
  const literals = edges + 1;
  const { bits, pool } = literalPool(d, globals, stringFields - HASHED_STRING_HASH_FIELD + 1);
  types.push(
    { kind: "array", name: "$RecordTransitions", element: nullable(d.shape), mutable: true },
    { kind: "array", name: "$RecordLiterals", element: { kind: "eqref" }, mutable: false },
    { kind: "func", params: [ref(d.shape), nullable(d.hashedString), i32, i32], results: [nullable(d.shape)] },
  );
  const keyless = (name: string): GlobalDef<NeutralInstr> => ({
    name,
    type: ref(d.shape),
    mutable: false,
    init: [
      nil(d.shape),
      nil(d.hashedString),
      n(0),
      ...recordSlots.map(() => nil(d.hashedString)),
      { op: "record.new", type: d.shape },
    ],
  });
  globals.push(
    keyless("emptyRecordShape"),
    {
      name: "recordTransitions",
      type: ref(edges),
      mutable: false,
      init: [n(1 << edgeBits), { op: "sequence.new_default", type: edges }],
    },
    {
      name: "recordLiterals",
      type: ref(literals),
      mutable: false,
      init: [...pool, { op: "sequence.new_fixed", type: literals, length: pool.length }],
    },
  );
  if (d.leftShape !== d.emptyShape) globals.push(keyless("leftRecordShape"));
  functions.push(transition(d, edges, literals, bits));
  return () =>
    globals.push({
      name: "initialShape" + globals.length,
      type: ref(d.shape),
      mutable: true,
      init: [global(d.emptyShape)],
    }) - 1;
}
