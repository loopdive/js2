// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { guardRecordPrototypes } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { proveHashedOwnAbsence } from "../../../runtime/wasmgc/values/hashed-own-absence.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { FRESH_RECORD_VALUES, type FreshRecordInitializer } from "../../../shared/contracts/ordinary-record-layout.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { LOOKUP_ONLY_ORDINAL } from "./compact-record-shapes.js";
import {
  field,
  readKey,
  shapeKey,
  recordSlots as slots,
  nullable,
  RECORD_WIDTH,
  type RecordLayout,
  store,
  valueSlot,
} from "./compact-record-storage.js";

const test = (typeIdx: number): Instr => ({ op: "ref.test", typeIdx });
const cast = (typeIdx: number): Instr => ({ op: "ref.cast", typeIdx });
const brIf = (depth: number): Instr => ({ op: "br_if", depth });
const miss = brIf(0),
  eqz = { op: "i32.eqz" } as const,
  ret = { op: "return" } as const;

const hash = (d: RecordLayout) => field(d.hashedString, HASHED_STRING_HASH_FIELD);

// The full hash is stable for the lifetime of the evaluated key. Table contents are not.
interface RecordKey {
  readonly key: number;
  readonly keyHash: number;
}

function parentLocals(d: RecordLayout, first: number) {
  const i32 = { kind: "i32" } as const;
  return localSlotTable(first, {
    cursor: { name: "cursor", type: nullable(d.object) },
    next: { name: "parent", type: nullable(d.object) },
    depth: { name: "depth", type: i32 },
    map: { name: "liveMap", type: nullable(d.propMap) },
    entry: { name: "entry", type: nullable(d.propEntry) },
    occupiedKey: { name: "occupiedKey", type: { kind: "anyref" } },
    occupiedHash: { name: "occupiedHash", type: i32 },
    probe: { name: "probe", type: i32 },
  });
}

function parentGuard(
  d: RecordLayout,
  keys: readonly RecordKey[],
  object: number,
  at: ReturnType<typeof parentLocals>["at"],
): Instr[] {
  const types = { entryTypeIdx: d.propEntry, mapTypeIdx: d.propMap, hashedStringType: d.hashedString };
  const block = (body: Instr[]): Instr => ({ op: "block", blockType: { kind: "empty" }, body });
  const checkAt = (index: number, fullLookup: Instr[]): Instr[] => {
    const hash = keys[index]!.keyHash;
    return [
      get(hash),
      set(at.probe),
      block([block([proveHashedOwnAbsence(types, { ...at, hash }, 2), { op: "br", depth: 1 }]), ...fullLookup]),
    ];
  };
  return guardRecordPrototypes(
    { objectType: d.object, findOwn: d.findOwn, stringWrapperType: d.stringWrapper },
    keys.map(({ key }) => key),
    { object, cursor: at.cursor, next: at.next, depth: at.depth },
    { map: at.map, checkAt },
  );
}

/** Recheck the live chain before each append or negative read. The grouped initializer
 * shares the same walk and checks all its keys before the first store. */
export function absentOnParents(d: RecordLayout, typeIdx: number): WasmFunction {
  const { at, locals } = parentLocals(d, 3);
  return {
    name: "__record_absent_on_parents",
    typeIdx,
    exported: false,
    locals,
    body: [...parentGuard(d, [{ key: 1, keyHash: 2 }], 0, at), n(1)],
  };
}

function publish(d: RecordLayout, owner: number, length: number): Instr[] {
  return [
    get(owner),
    n(length),
    store(d.object, O.count),
    get(owner),
    n(length),
    store(d.object, O.nextSeq),
    n(1),
    ret,
  ];
}

// A failed transition leaves the owner untouched. The original setter or
// initializer resumes with its already evaluated operands.
function advance(
  d: RecordLayout,
  parent: Instr[],
  { key, keyHash }: RecordKey,
  ordinal: Instr,
  pending: number,
  depth: number,
): Instr[] {
  return [
    ...parent,
    get(key),
    cast(d.hashedString),
    ordinal,
    get(keyHash),
    { op: "call", funcIdx: d.transition },
    tee(pending),
    { op: "ref.is_null" },
    brIf(depth),
  ];
}

function install(d: RecordLayout, owner: number, pending: number): Instr[] {
  return [get(owner), get(pending), { op: "ref.as_non_null" }, store(d.record, d.offset)];
}

function initialRow(d: RecordLayout, keys: readonly RecordKey[], pending: number, last: number): Instr {
  // The initializer fixes the width. A cached row covers the entire group only
  // if all keys match in order. Parent descriptors are checked on either path.
  return {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      { op: "global.get", index: last },
      set(pending),
      ...keys.flatMap(({ key }, i): Instr[] => [
        get(pending),
        shapeKey(d, i),
        get(key),
        cast(d.hashedString),
        { op: "ref.eq" },
        ...(i ? [{ op: "i32.and" } as const] : []),
      ]),
      brIf(0),
      ...keys.flatMap((key, i) =>
        advance(
          d,
          i ? [get(pending), { op: "ref.as_non_null" }] : [{ op: "global.get", index: d.emptyShape }],
          key,
          n(i),
          pending,
          1,
        ),
      ),
      get(pending),
      { op: "ref.as_non_null" },
      { op: "global.set", index: last },
    ],
  };
}

function setSlot(d: RecordLayout, owner: number, i: number, value: number): Instr[] {
  return [get(owner), get(value), store(d.record, valueSlot(d, i))];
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
): Instr[] {
  const pending = local(nullable(d.shape));
  const values = FRESH_RECORD_VALUES[initializer];
  const keys = values.map((_, i) => ({ key: i + 1, keyHash: local({ kind: "i32" }) }));
  return [
    get(owner),
    field(d.object, O.count),
    miss,
    ...keys.flatMap(({ key, keyHash }): Instr[] => [
      get(key),
      test(d.hashedString),
      eqz,
      miss,
      get(key),
      cast(d.hashedString),
      hash(d),
      tee(keyHash),
      eqz,
      miss,
    ]),
    ...parentGuard(d, keys, owner, parents),
    initialRow(d, keys, pending, last),
    ...install(d, owner, pending),
    ...values.flatMap((value, i) => setSlot(d, owner, i, value)),
    ...publish(d, owner, values.length),
  ];
}

interface RecordAccess extends RecordKey {
  readonly owner: number;
  readonly length: number;
  readonly pending: number | undefined;
  readonly absent: number;
  readonly undefinedGlobal: number;
}

function readOrSet(d: RecordLayout, a: RecordAccess): Instr[] {
  const { owner, key, keyHash, length, pending, absent, undefinedGlobal } = a;
  const write = pending !== undefined;
  const count = [get(owner), field(d.object, O.count), set(length)];
  const scanDepth = write ? 1 : 0;
  // ref.eq is sufficient for a hit. Equal strings may have different identities. On a
  // miss require a distinct computed hash for every occupied slot or use full lookup.
  const scan: Instr[] = [
    ...slots.flatMap((i): Instr[] => [
      get(key),
      get(owner),
      ...readKey(d, i),
      { op: "ref.eq" },
      ifEmpty(
        write
          ? [get(owner), get(2), store(d.record, valueSlot(d, i)), n(1), ret]
          : [get(owner), field(d.record, valueSlot(d, i)), ret],
      ),
    ]),
    ...(write ? [get(length), n(RECORD_WIDTH), { op: "i32.ge_u" } as const, brIf(scanDepth)] : count),
    ...(write ? [get(keyHash)] : [get(key), hash(d), tee(keyHash)]),
    eqz,
    brIf(scanDepth),
    ...slots.flatMap((i): Instr[] => [
      get(length),
      n(i),
      { op: "i32.gt_u" },
      ifEmpty([get(owner), ...readKey(d, i), hash(d), get(keyHash), { op: "i32.eq" }, brIf(scanDepth + 1)]),
    ]),
  ];
  return [
    ...(write
      ? [get(3), test(d.record), eqz, miss, get(owner), get(3), cast(d.record), { op: "ref.eq" } as const, eqz, miss]
      : []),
    get(1),
    test(d.hashedString),
    eqz,
    miss,
    get(1),
    cast(d.hashedString),
    set(key),
    // The exact parent and key prove own absence. Prototypes remain mutable.
    ...(write
      ? [
          ...count,
          get(owner),
          field(d.record, d.offset),
          get(key),
          n(LOOKUP_ONLY_ORDINAL),
          get(key),
          hash(d),
          tee(keyHash),
          { op: "call", funcIdx: d.transition } as const,
          tee(pending),
          { op: "ref.is_null" } as const,
          ifEmpty(scan),
        ]
      : scan),
    get(owner),
    get(key),
    get(keyHash),
    { op: "call", funcIdx: absent },
    eqz,
    miss,
    ...(write
      ? [
          get(pending),
          { op: "ref.is_null" } as const,
          ifEmpty(advance(d, [get(owner), field(d.record, d.offset)], a, get(length), pending, 1)),
          ...install(d, owner, pending),
          ...slots.flatMap((i): Instr[] => [
            get(length),
            n(i),
            { op: "i32.eq" },
            ifEmpty([...setSlot(d, owner, i, 2), ...publish(d, owner, i + 1)]),
          ]),
        ]
      : [{ op: "global.get", index: undefinedGlobal } as const, ret]),
  ];
}

// Find both current own fields before committing either store. A miss returns the
// existing null sentinel, preserving the inline representation for ordered fallback.
function replacePair(d: RecordLayout, owner: number, position: number, previous: number): Instr[] {
  const decline: Instr[] = [{ op: "ref.null", typeIdx: flags.noneHeap }, ret];
  const match = (key: number, hit: (i: number) => Instr[]): Instr => ({
    op: "block",
    blockType: { kind: "empty" },
    body: [
      ...slots.flatMap((i): Instr[] => [
        get(key),
        cast(d.hashedString),
        get(owner),
        ...readKey(d, i),
        { op: "ref.eq" },
        ifEmpty([...hit(i), { op: "br", depth: 1 }]),
      ]),
      ...decline,
    ],
  });
  return [
    get(1),
    test(d.hashedString),
    eqz,
    ifEmpty(decline),
    get(2),
    test(d.hashedString),
    eqz,
    ifEmpty(decline),
    match(2, (i) => [n(i), set(position)]),
    match(1, (i) => [
      get(owner),
      field(d.record, valueSlot(d, i)),
      tee(previous),
      { op: "ref.is_null" },
      ifEmpty(decline),
      get(owner),
      get(3),
      store(d.record, valueSlot(d, i)),
    ]),
    ...slots.flatMap((i): Instr[] => [
      get(position),
      n(i),
      { op: "i32.eq" },
      ifEmpty([get(owner), get(4), store(d.record, valueSlot(d, i)), get(previous), ret]),
    ]),
    { op: "unreachable" },
  ];
}

/** A miss exits the innermost block before publishing a value or invoking user code. */
export function guardLiveRecord(d: RecordLayout, receiver: number, owner: number): Instr[] {
  return [
    get(receiver),
    test(d.record),
    eqz,
    miss,
    get(receiver),
    cast(d.record),
    tee(owner),
    field(d.object, O.props),
    { op: "ref.is_null" },
    eqz,
    miss,
    get(owner),
    field(d.object, O.flags),
    miss,
    { op: "global.get", index: d.state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
  ];
}

export function recordAccess(
  fn: WasmFunction,
  arity: number,
  d: RecordLayout,
  absent: number,
  undefinedGlobal: number,
  kind: "get" | "set" | "replace" | FreshRecordInitializer,
  initialShape: () => number,
): WasmFunction {
  const locals = [...fn.locals];
  const local = (type: ValType) => arity + locals.push({ type, name: "rc" + locals.length }) - 1;
  const owner = local({ kind: "ref_null", typeIdx: d.record });
  const initializer = kind !== "get" && kind !== "set" && kind !== "replace";
  const parents = parentLocals(d, owner + 1);
  if (initializer) locals.push(...parents.locals);
  const body: Instr[] = [
    ...guardLiveRecord(d, 0, owner),
    ...(initializer
      ? fresh(d, owner, kind, parents.at, initialShape(), local)
      : kind === "replace"
        ? replacePair(d, owner, local({ kind: "i32" }), local({ kind: "anyref" }))
        : readOrSet(d, {
            owner,
            pending: kind === "set" ? local(nullable(d.shape)) : undefined,
            absent,
            undefinedGlobal,
            key: local({ kind: "ref_null", typeIdx: d.hashedString }),
            keyHash: local({ kind: "i32" }),
            length: local({ kind: "i32" }),
          })),
  ];
  return { ...fn, locals, body: [{ op: "block", blockType: { kind: "empty" }, body }, ...fn.body] };
}
