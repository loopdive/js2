// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ANY_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  objectIs,
  objectAs,
  recordGet,
  nullableRef,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { FRESH_RECORD_VALUES, type FreshRecordInitializer } from "../../../shared/contracts/ordinary-record-layout.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { ParentAbsence } from "./compact-record-parents.js";
import { parentGuard, parentLocals, type RecordKey } from "./record-shadowing.js";
import { guardLiveRecord, guardRecord } from "./record-table-reads.js";
import { LOOKUP_ONLY_ORDINAL } from "./compact-record-shapes.js";
import {
  readKey,
  shapeKey,
  recordSlots as slots,
  RECORD_WIDTH,
  type RecordLayout,
  loadValue,
  lastInline,
  storeValue,
} from "./compact-record-storage.js";

const brIf = (depth: number): PlainInstr => ({ op: "br_if", depth });
const miss = brIf(0),
  eqz = { op: "i32.eqz" } as const,
  ret = { op: "return" } as const;

const hash = (d: RecordLayout) => recordGet(d.hashedString, HASHED_STRING_HASH_FIELD);

const DONE: NeutralInstr[] = [n(1), ret];

export function publishRecordLength(
  d: RecordLayout,
  owner: number,
  length: number,
  answer: NeutralInstr[] = DONE,
): NeutralInstr[] {
  return [
    get(owner),
    n(length),
    recordSet(d.object, O.count),
    get(owner),
    n(length),
    recordSet(d.object, O.nextSeq),
    ...answer,
  ];
}

// A failed transition leaves the owner untouched. The original setter or
// initializer resumes with its already evaluated operands.
function advance(
  d: RecordLayout,
  parent: NeutralInstr[],
  { key, keyHash }: RecordKey,
  ordinal: NeutralInstr,
  pending: number,
  depth: number,
): NeutralInstr[] {
  return [
    ...parent,
    get(key),
    objectAs(d.hashedString),
    ordinal,
    get(keyHash),
    { op: "call", funcIdx: d.transition },
    tee(pending),
    { op: "object.is_null" },
    brIf(depth),
  ];
}

export function installRecordShape(d: RecordLayout, owner: number, pending: number): NeutralInstr[] {
  return [get(owner), get(pending), { op: "object.non_null" }, recordSet(d.record, d.offset)];
}

function initialRow(
  d: RecordLayout,
  keys: readonly RecordKey[],
  pending: number,
  last: number,
  missDepth: number,
): NeutralInstr {
  // The initializer fixes the width. A cached row covers the entire group only
  // if all keys match in order. Parent descriptors are checked on either path.
  return {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      { op: "global.get", index: last },
      set(pending),
      ...keys.flatMap(({ key }, i): NeutralInstr[] => [
        get(pending),
        shapeKey(d, i),
        get(key),
        objectAs(d.hashedString),
        { op: "object.same" },
        ...(i ? [{ op: "i32.and" } as const] : []),
      ]),
      brIf(0),
      ...keys.flatMap((key, i) =>
        advance(
          d,
          i ? [get(pending), { op: "object.non_null" }] : [{ op: "global.get", index: d.emptyShape }],
          key,
          n(i),
          pending,
          missDepth,
        ),
      ),
      get(pending),
      { op: "object.non_null" },
      { op: "global.set", index: last },
    ],
  };
}

// This authenticated contract already proves distinct literal keys and no computed effects.
// Check all parents before committing any write, even if a later key would invoke a setter.
function fresh(
  d: RecordLayout,
  owner: number,
  initializer: FreshRecordInitializer,
  parents: ReturnType<typeof parentLocals>["at"],
  last: number,
  local: (type: ValType) => number,
  cache: ParentAbsence | undefined,
): NeutralInstr[] {
  const pending = local(nullableRef(d.shape));
  const values = FRESH_RECORD_VALUES[initializer];
  const keys = values.map((_, i) => ({ key: i + 1, keyHash: local({ kind: "i32" }) }));
  const guard = parentGuard(d, keys, owner, parents);
  const row = initialRow(d, keys, pending, last, cache ? 2 : 1);
  return [
    get(owner),
    recordGet(d.object, O.count),
    miss,
    ...keys.flatMap(({ key, keyHash }): NeutralInstr[] => [
      get(key),
      objectIs(d.hashedString),
      eqz,
      miss,
      get(key),
      objectAs(d.hashedString),
      hash(d),
      tee(keyHash),
      eqz,
      miss,
    ]),
    ...(cache ? cache.group(initializer, owner, keys, parents, pending, guard, row) : [...guard, row]),
    ...installRecordShape(d, owner, pending),
    ...values.flatMap((value, i) => storeValue(d, owner, i, value, "append")),
    ...publishRecordLength(d, owner, values.length),
  ];
}

interface RecordAccess extends RecordKey {
  readonly owner: number;
  readonly length: number;
  /** A write has a local for its next shape, and defines the own property or assigns to it. */
  readonly write?: { readonly pending: number; readonly defines: boolean };
  readonly absent: number;
  readonly undefinedGlobal: number;
}

/** Match only exact live own keys. Callers establish a live compact record
 * and a non-null key before checking its immutable shape. */
function scanOwnRecordKeys(
  d: RecordLayout,
  owner: number,
  key: number,
  hit: (position: number) => NeutralInstr[],
  order = slots,
): NeutralInstr[] {
  return order.flatMap((position): NeutralInstr[] => [
    get(key),
    get(owner),
    ...readKey(d, position),
    { op: "object.same" },
    ifEmpty(hit(position)),
  ]);
}

/** A matching live key hash may still denote an equal key at a different
 * identity. Leave those lookups to the general continuation. */
function guardNoRecordHashMatch(
  d: RecordLayout,
  owner: number,
  length: number,
  keyHash: number,
  depth: number,
): NeutralInstr[] {
  return slots.flatMap((position): NeutralInstr[] => [
    get(length),
    n(position),
    { op: "i32.gt_u" },
    ifEmpty([get(owner), ...readKey(d, position), hash(d), get(keyHash), { op: "i32.eq" }, brIf(depth + 1)]),
  ]);
}

export interface CompactFields {
  layout: RecordLayout;
  absent: number;
  unique?: ReadonlySet<number>;
}

// Predicates often test flags appended after the constructor's fields.
// Prefer the most recent inline slots, keeping spilled values last.
const predicateOrder = [...slots.slice(0, lastInline + 1).reverse(), ...slots.slice(lastInline + 1)];

export function readCompactPredicate(
  { layout: d, absent, unique }: CompactFields,
  owner: number,
  key: number,
  length: number,
  keyHash: number,
  depth: number,
): NeutralInstr[] {
  return [
    ...scanOwnRecordKeys(
      d,
      owner,
      key,
      (position) => [...loadValue(d, owner, position), { op: "br", depth }],
      predicateOrder,
    ),
    get(key),
    hash(d),
    tee(keyHash),
    eqz,
    brIf(depth),
    // The literal caller admits only proven identities when a closed pool
    // is available. The prototype can change independently of the shape.
    ...(unique
      ? []
      : [
          get(owner),
          recordGet(d.object, O.count),
          set(length),
          ...guardNoRecordHashMatch(d, owner, length, keyHash, depth),
        ]),
    get(owner),
    get(key),
    get(keyHash),
    { op: "call", funcIdx: absent },
    eqz,
    brIf(depth),
  ];
}

function readOrWrite(d: RecordLayout, a: RecordAccess): NeutralInstr[] {
  const { owner, key, keyHash, length, write, absent, undefinedGlobal } = a;
  const defines = write?.defines === true;
  const count = [get(owner), recordGet(d.object, O.count), set(length)];
  const scanDepth = write ? 1 : 0;
  const answer = defines ? [ret] : DONE;
  // object.same is sufficient for a hit. Equal strings may have different identities. On a
  // miss require a distinct computed hash for every occupied slot or use full lookup.
  const scan: NeutralInstr[] = [
    ...scanOwnRecordKeys(d, owner, key, (position) =>
      write ? [...storeValue(d, owner, position, 2, "replace"), ...answer] : [...loadValue(d, owner, position), ret],
    ),
    ...(write ? [get(length), n(RECORD_WIDTH), { op: "i32.ge_u" } as const, brIf(scanDepth)] : count),
    ...(write ? [get(keyHash)] : [get(key), hash(d), tee(keyHash)]),
    eqz,
    brIf(scanDepth),
    ...guardNoRecordHashMatch(d, owner, length, keyHash, scanDepth),
  ];
  // Set writes to its receiver, which must be the record. A define names the attributes that every slot has.
  const operand: NeutralInstr[] = defines
    ? [get(3), { op: "f64.const", value: FULL_DATA_DESCRIPTOR }, { op: "f64.ne" }, miss]
    : [get(3), objectIs(d.record), eqz, miss, get(owner), get(3), objectAs(d.record), { op: "object.same" }, eqz, miss];
  // A define never asks the prototypes.
  const parents: NeutralInstr[] = defines
    ? []
    : [
        get(owner),
        get(key),
        get(keyHash),
        { op: "call", funcIdx: absent },
        eqz,
        ...(write && d.shadows !== undefined
          ? [ifEmpty([get(owner), get(key), get(keyHash), { op: "call", funcIdx: d.shadows }, eqz, brIf(1)])]
          : [miss]),
      ];
  return [
    ...(write ? operand : []),
    get(1),
    objectIs(d.hashedString),
    eqz,
    miss,
    get(1),
    objectAs(d.hashedString),
    set(key),
    // The exact parent and key prove own absence. Prototypes remain mutable.
    ...(write
      ? [
          ...count,
          get(owner),
          recordGet(d.record, d.offset),
          get(key),
          n(LOOKUP_ONLY_ORDINAL),
          get(key),
          hash(d),
          tee(keyHash),
          { op: "call", funcIdx: d.transition } as const,
          tee(write.pending),
          { op: "object.is_null" } as const,
          ifEmpty(scan),
        ]
      : scan),
    ...parents,
    ...(write
      ? [
          get(write.pending),
          { op: "object.is_null" } as const,
          ifEmpty(advance(d, [get(owner), recordGet(d.record, d.offset)], a, get(length), write.pending, 1)),
          ...installRecordShape(d, owner, write.pending),
          ...slots.flatMap((i): NeutralInstr[] => [
            get(length),
            n(i),
            { op: "i32.eq" },
            ifEmpty([...storeValue(d, owner, i, 2, "append"), ...publishRecordLength(d, owner, i + 1, answer)]),
          ]),
        ]
      : [{ op: "global.get", index: undefinedGlobal } as const, ret]),
  ];
}

// Find both current own fields before committing either store. A miss returns the
// existing null sentinel, preserving the inline representation for ordered fallback.
function replacePair(d: RecordLayout, owner: number, position: number, previous: number): NeutralInstr[] {
  const decline: NeutralInstr[] = [{ op: "object.null", type: ANY_OBJECT }, ret];
  const match = (key: number, hit: (i: number) => NeutralInstr[]): NeutralInstr => ({
    op: "block",
    blockType: { kind: "empty" },
    body: [
      ...slots.flatMap((i): NeutralInstr[] => [
        get(key),
        objectAs(d.hashedString),
        get(owner),
        ...readKey(d, i),
        { op: "object.same" },
        ifEmpty([...hit(i), { op: "br", depth: 1 }]),
      ]),
      ...decline,
    ],
  });
  return [
    get(1),
    objectIs(d.hashedString),
    eqz,
    ifEmpty(decline),
    get(2),
    objectIs(d.hashedString),
    eqz,
    ifEmpty(decline),
    match(2, (i) => [n(i), set(position)]),
    match(1, (i) => [
      ...loadValue(d, owner, i),
      tee(previous),
      { op: "object.is_null" },
      ifEmpty(decline),
      ...storeValue(d, owner, i, 3, "replace"),
    ]),
    ...slots.flatMap((i): NeutralInstr[] => [
      get(position),
      n(i),
      { op: "i32.eq" },
      ifEmpty([...storeValue(d, owner, i, 4, "replace"), get(previous), ret]),
    ]),
    { op: "unreachable" },
  ];
}

interface ExistingKey {
  readonly position: number;
  readonly key: NeutralInstr;
}

/** Require exact, non-null hashed keys before reading or overwriting existing
 * slots. The empty shape has a null in every position and the materializer
 * resets to it before publishing O.props. A successful inline key comparison
 * therefore proves live compact storage. Tail access keeps the map check. */
export function guardExistingRecord(
  d: RecordLayout,
  receiver: number,
  owner: number,
  keys: readonly ExistingKey[],
): NeutralInstr[] {
  const checkMap = !keys.length || keys.some(({ position }) => position >= lastInline);
  return [
    ...guardRecord(d, receiver, owner, checkMap),
    ...keys.flatMap(({ position, key }) => [
      get(owner),
      ...readKey(d, position),
      key,
      objectAs(d.hashedString),
      { op: "object.same" } as const,
      eqz,
      miss,
    ]),
  ];
}

export function recordAccess(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  d: RecordLayout,
  absent: number,
  undefinedGlobal: number,
  kind: "get" | "set" | "define" | "replace" | FreshRecordInitializer,
  initialShape: () => number,
  cache?: ParentAbsence,
): WasmFunction<NeutralInstr> {
  const locals = [...fn.locals];
  const local = (type: ValType) => arity + locals.push({ type, name: "rc" + locals.length }) - 1;
  const owner = local({ kind: "ref_null", typeIdx: d.record });
  const initializer = kind !== "get" && kind !== "set" && kind !== "define" && kind !== "replace";
  const parents = parentLocals(d, owner + 1);
  if (initializer) locals.push(...parents.locals);
  const body: NeutralInstr[] = [
    ...guardLiveRecord(d, 0, owner),
    ...(initializer
      ? fresh(d, owner, kind, parents.at, initialShape(), local, cache)
      : kind === "replace"
        ? replacePair(d, owner, local({ kind: "i32" }), local({ kind: "anyref" }))
        : readOrWrite(d, {
            owner,
            ...(kind !== "get" && {
              write: { pending: local(nullableRef(d.shape)), defines: kind === "define" },
            }),
            absent,
            undefinedGlobal,
            key: local({ kind: "ref_null", typeIdx: d.hashedString }),
            keyHash: local({ kind: "i32" }),
            length: local({ kind: "i32" }),
          })),
  ];
  return { ...fn, locals, body: [{ op: "block", blockType: { kind: "empty" }, body }, ...fn.body] };
}
