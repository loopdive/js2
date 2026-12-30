// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  ifEmpty,
  unlessSame,
  block,
  eqz,
  globalGet,
  i32Local,
  miss,
  objectAs,
  objectIs,
  localSet as set,
  localSlotTable,
  i32Const as n,
  localGet as get,
  localTee as tee,
  recordGet as field,
  nullableRef as nullable,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  guardOrdinaryObject,
  guardRecordPrototypes,
} from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { hashedBucket, proveHashedOwnAbsence } from "../../../runtime/wasmgc/values/hashed-own-absence.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { ParentAbsence } from "./compact-record-parents.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

/**
 * (#10615) Only after normalizing a non-object in the fused literal reader.
 * A function stays a function. An ordinary base here is a primitive's
 * prototype (constantRead excludes the virtual string keys). Require the
 * realm root as its immediate, terminal parent. Check both live maps again
 * on every read. Even a tombstone or a collision uses the original getter.
 */
export function primitiveBaseMiss(
  d: NativeReceiverSlots | undefined,
  first: number,
  site?: { base: number; hash: number; exit: NeutralInstr },
) {
  const root = d?.records?.objectPrototype;
  if (!d?.records || root === undefined || forcesMiss()) return { locals: [], body: [] };
  const { at, locals } = localSlotTable(first, {
    owner: { name: "primitiveBase", type: nullable(d.object) },
    map: { name: "prototypeMap", type: nullable(d.propMap) },
    hash: i32Local("literalHash"),
  });
  const isNull = { op: "object.is_null" } as const;
  const read = (index: number) => [get(at.owner), field(d.object, index)];
  const emptyBucket = (): NeutralInstr[] => [
    ...read(O.flags),
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
    miss,
    ...read(O.props),
    tee(at.map),
    isNull,
    miss,
    get(at.map),
    { op: "sequence.length" },
    eqz,
    miss,
    ...hashedBucket(d.propMap, at.map, at.hash),
    isNull,
    eqz,
    miss,
  ];
  const base = site?.base ?? 0;
  const loadHash: NeutralInstr[] = site
    ? [n(site.hash), set(at.hash)]
    : [
        get(1),
        objectIs(d.hashedString),
        eqz,
        miss,
        get(1),
        objectAs(d.hashedString),
        field(d.hashedString, HASHED_STRING_HASH_FIELD),
        tee(at.hash),
        eqz,
        miss,
      ];
  const proof = block([
    globalGet(d.state),
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    get(base),
    objectIs(d.object),
    eqz,
    miss,
    ...loadHash,
    get(base),
    objectAs(d.object),
    set(at.owner),
    ...emptyBucket(),
    ...read(O.proto),
    tee(at.owner),
    isNull,
    miss,
    get(at.owner),
    globalGet(root),
    { op: "object.as", type: d.object, nullable: true },
    ...unlessSame,
    ...read(O.proto),
    isNull,
    eqz,
    miss,
    ...emptyBucket(),
    globalGet(d.records.undefinedGlobal),
    site?.exit ?? { op: "return" },
  ]);
  return { locals, body: [proof] };
}

// The full hash is stable for the lifetime of the evaluated key. Table contents are not.
export interface RecordKey {
  readonly key: number;
  readonly keyHash: number;
}

export function parentLocals(d: NativeReceiverSlots, first: number) {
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

export function parentGuard(
  d: NativeReceiverSlots,
  keys: readonly RecordKey[],
  object: number,
  at: ReturnType<typeof parentLocals>["at"],
): NeutralInstr[] {
  const types = { entryTypeIdx: d.propEntry, mapTypeIdx: d.propMap, hashedStringType: d.hashedString };
  const checkAt = (index: number, fullLookup: NeutralInstr[]): NeutralInstr[] => {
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
export function absentOnParents(
  d: NativeReceiverSlots,
  typeIdx: number,
  cache: ParentAbsence | undefined,
): WasmFunction<NeutralInstr> {
  const { at, locals } = parentLocals(d, 3);
  const body = parentGuard(d, [{ key: 1, keyHash: 2 }], 0, at);
  const knownPair = locals.length + 3;
  if (cache) locals.push({ name: "cachedParents", type: { kind: "i32" } });
  return {
    name: "__record_absent_on_parents",
    typeIdx,
    exported: false,
    locals,
    body: [...(cache ? cache.single(0, 1, 2, knownPair, body) : body), n(1)],
  };
}

/** How many prototypes the searches here go through. They answer no for a longer chain. */
export const LEVELS = 4;

/**
 * Whether the nearest prototype that has the key (parameter 1) holds it as a writable data property: then an assignment
 * creates an own property (§10.1.9.2), as it does for an absent key. The caller has proved that the record lacks it.
 */
export function shadowsData(d: NativeReceiverSlots, typeIdx: number): WasmFunction<NeutralInstr> {
  const [cursor, cell] = [3, 4];
  const no = ifEmpty([n(0), { op: "return" }]);
  const level: NeutralInstr[] = [
    get(cursor),
    field(d.object, O.proto),
    tee(cursor),
    { op: "object.is_null" },
    no,
    ...guardOrdinaryObject({ objectType: d.object, stringWrapperType: d.stringWrapper }, cursor, no),
    get(cursor),
    { op: "object.non_null" },
    get(1),
    { op: "call", funcIdx: d.findOwn },
    tee(cell),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    ifEmpty([
      get(cell),
      field(d.propEntry, PROP_ENTRY_FIELD.flags),
      n(flags.accessor | flags.tombstone | flags.writable),
      { op: "i32.and" },
      n(flags.writable),
      { op: "i32.eq" },
      { op: "return" },
    ]),
  ];
  return {
    name: "__record_shadows_data",
    typeIdx,
    exported: false,
    locals: [
      { name: "cursor", type: nullable(d.object) },
      { name: "cell", type: nullable(d.propEntry) },
    ],
    body: [get(0), set(cursor), ...Array.from({ length: LEVELS }, () => level).flat(), n(0)],
  };
}
