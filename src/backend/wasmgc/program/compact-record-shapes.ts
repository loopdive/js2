// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  localSlotTable,
  whileLoopInstrs,
  globalGet,
  recordGet,
  objectNull,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { arrayIndexOfKey } from "../../../shared/contracts/array-index.js";
import { literalName } from "./literal-property-key.js";
import { noQuotedNames, recordSlots, shapeKey, type RecordLayout } from "./compact-record-storage.js";

const edgeBits = 9,
  literalProbes = 16,
  multiplier = 0x9e3779b1 | 0;
const ref = (typeIdx: number) => ({ kind: "ref", typeIdx }) as const;
const i32 = { kind: "i32" } as const;
export const LOOKUP_ONLY_ORDINAL = -1;

// A shared row may outlive every instance using it. Admit only references already
// rooted by immutable globals. The hash selects candidates, never proves membership.
// Array indices come before all names in a list of keys, so without them the slots of
// a shape have the order of the list. No known program brings one here.
function literalPool(d: RecordLayout, globals: GlobalDef<NeutralInstr>[], hashOffset: number) {
  // Every nonempty shape comes from a verified transition or reuses its
  // exact edge. Identity proves absence only for a unique spelling in this
  // pool. Count even candidates that might lose a collision during insertion.
  const first = new Map<string, number>();
  const unique = new Set<number>();
  const keys = globals.flatMap((key, index) => {
    const { type, init } = key;
    const hash = init.at(-hashOffset);
    const text = literalName(key, d);
    if (
      text === undefined ||
      arrayIndexOfKey(text) !== undefined ||
      (type.kind !== "ref" && type.kind !== "ref_null") ||
      hash?.op !== "i32.const"
    )
      return [];
    const previous = first.get(text);
    if (previous === undefined) {
      first.set(text, index);
      unique.add(index);
    } else unique.delete(previous);
    return [{ index, hash: hash.value }];
  });
  const bits = Math.min(13, Math.max(4, Math.ceil(Math.log2(keys.length * 2))));
  const size = 1 << bits;
  const pool = Array.from({ length: size }, () => objectNull(d.hashedString));
  for (const { index, hash } of keys) {
    const start = Math.imul(hash, multiplier) >>> (32 - bits);
    for (let i = 0; i < literalProbes; i++) {
      const slot = (start + i) & (size - 1);
      if (pool[slot]!.op !== "object.null") continue;
      pool[slot] = globalGet(index);
      break;
    }
  }
  return { bits, pool, unique };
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
      ifEmpty([objectNull(shape), { op: "return" }]),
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
    candidate: { name: "candidate", type: nullableRef(d.shape) },
    literal: { name: "literal", type: i32 },
  });
  const keyHash = 3;
  // The parent link and key order fix the next ordinal. Only a miss needs to
  // authenticate the literal. Cache hits check both identities, including collisions.
  return {
    name: "__record_transition",
    typeIdx: literals + 1,
    exported: false,
    locals,
    body: [
      get(0),
      recordGet(d.shape, 2),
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
          globalGet(d.emptyShape + 1),
          get(at.slot),
          { op: "sequence.get", type: edges },
          tee(at.candidate),
          { op: "object.is_null" },
          { op: "br_if", depth: 1 },
          get(at.candidate),
          recordGet(d.shape, 0),
          get(0),
          { op: "object.same" },
          get(at.candidate),
          recordGet(d.shape, 1),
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
      ifEmpty([objectNull(d.shape), { op: "return" }]),
      get(keyHash),
      ...probe(
        bits,
        literalProbes,
        at.literal,
        at.budget,
        [
          globalGet(d.emptyShape + 2),
          get(at.literal),
          { op: "sequence.get", type: literals },
          get(1),
          { op: "object.same" },
          { op: "br_if", depth: 1 },
        ],
        d.shape,
      ),
      globalGet(d.emptyShape + 1),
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
          blockType: { kind: "val", type: nullableRef(d.hashedString) },
          then: [get(1)],
          else: [get(0), shapeKey(d, i)],
        },
      ]),
      ...noQuotedNames(d),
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
  const { bits, pool, unique } = literalPool(d, globals, stringFields - HASHED_STRING_HASH_FIELD + 1);
  types.push(
    { kind: "array", name: "$RecordTransitions", element: nullableRef(d.shape), mutable: true },
    { kind: "array", name: "$RecordLiterals", element: { kind: "eqref" }, mutable: false },
    { kind: "func", params: [ref(d.shape), nullableRef(d.hashedString), i32, i32], results: [nullableRef(d.shape)] },
  );
  const keyless = (name: string): GlobalDef<NeutralInstr> => ({
    name,
    type: ref(d.shape),
    mutable: false,
    init: [
      objectNull(d.shape),
      objectNull(d.hashedString),
      n(0),
      ...recordSlots.map(() => objectNull(d.hashedString)),
      ...noQuotedNames(d),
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
  const initialShape = () =>
    globals.push({
      name: "initialShape" + globals.length,
      type: ref(d.shape),
      mutable: true,
      init: [globalGet(d.emptyShape)],
    }) - 1;
  return { initialShape, unique };
}
