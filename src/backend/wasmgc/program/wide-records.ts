// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448) Objects of constructors as wide records, in programs whose constructors the compact records do not know
// (`compact-records.ts`). TypeScript's own compiler is one: its nodes come from functions that are chosen at run time.
import {
  i32Const as n,
  localGet as get,
  localTee as tee,
  nullableRef,
  objectAs,
  objectNull,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { WIDE_PLACES } from "./wide-record-places.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { type OrdinaryAllocation, ordinaryAllocation } from "./record-allocation.js";
import { absentOnParents, shadowsData } from "./record-shadowing.js";
import { type Block, distinctTypes, exposeMap, leaveRecord, mapReaders, profileProbe } from "./record-table-reads.js";
import { wideAccess, type WideAccess } from "./wide-record-access.js";
import { ownPropertyMemory, wideKeyReader } from "./wide-record-key-reads.js";
import { wideKeyWriter } from "./wide-record-key-writes.js";
import { type KeyAccess, rememberPlaces } from "./wide-record-sites.js";
import { wideLiterals } from "./wide-record-literals.js";
import { allocateWideRecord, wideAppend, wideMaterializer, type WideLayout, wideTypes } from "./wide-record-layout.js";
import { installShapeGlobals, wideAppends, wideRoot, wideSlot, wideStep, wideTable } from "./wide-record-shapes.js";

type Fn = WasmFunction<NeutralInstr>;

/** The constructor's allocation makes a record where the prototype has a root. */
function createWideRecord(creator: Fn, ordinary: OrdinaryAllocation, d: WideLayout, root: number): Fn {
  const shape = 1 + creator.locals.length;
  const row: NeutralInstr[] = [
    get(0),
    objectAs(d.object),
    { op: "call", funcIdx: root },
    tee(shape),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "anyref" } },
      then: [...ordinary.plain],
      else: allocateWideRecord(d, 0, shape),
    },
  ];
  return {
    ...creator,
    name: "__create_wide_record",
    locals: [...creator.locals, { name: "root", type: nullableRef(d.shape) }],
    body: [...ordinary.prefix, ...ordinary.choose(0, row)],
  };
}

/**
 * `fused` is the Get that takes a mark instead of its receiver, and `fast` the read that training copies to its callers
 * (`fused-property-read.ts`).
 */
export function wideRecords<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  reads: { readonly get: number; readonly fused: number },
  fast: Block,
): {
  readonly module: M;
  readonly fast: Block;
  readonly readKeys?: (complete: M) => M;
} {
  const old = { module: mod, fast };
  const source = slots.records;
  const object = indexPhysicalTypes(mod.types).entries[slots.object]?.definition;
  if (!source || mod.imports.length || object?.kind !== "struct" || object.final) return old;
  const guarded = profileProbe(fast, slots.object);
  const creator = mod.functions[source.create]!;
  const ordinary = ordinaryAllocation(creator, mod, slots);
  const readers = mapReaders(mod, slots);
  if (!guarded || !ordinary || !readers) return old;

  const first = indexPhysicalTypes(mod.types).entries.length;
  const d: WideLayout = {
    ...slots,
    shape: first,
    shapes: first + 1,
    values: first + 2,
    record: first + 3,
    keys: first + 4,
    place: first + 5,
    places: first + 6,
    shapeField: object.fields.length,
    valuesField: object.fields.length + 1,
  };
  const types = [...mod.types, ...wideTypes(d, object)];
  if (!distinctTypes(types, [d.shape, d.record, d.object, d.propMap, d.propEntry, d.hashedString])) return old;
  const functions = [...mod.functions];
  const globals = [...mod.globals];
  const add = (make: (typeIdx: number) => Fn, params: ValType[], ...results: ValType[]): number => {
    const typeIdx = first - mod.types.length + types.push({ kind: "func", params, results }) - 1;
    return functions.push(make(typeIdx)) - 1;
  };
  const i32: ValType = { kind: "i32" };
  const any: ValType = { kind: "anyref" };
  const [shape, record, key] = [nullableRef(d.shape), nullableRef(d.record), nullableRef(d.hashedString)];
  const owner = nullableRef(d.object);
  const shapeGlobals = installShapeGlobals(d, globals);
  const expand = add((type) => wideMaterializer(d, type), [record], nullableRef(d.propMap));
  const table = add((type) => wideTable(d, type), [shape], nullableRef(d.shapes));
  const absent = add((type) => absentOnParents(d, type, undefined), [owner, key, i32], i32);
  const shadows = add((type) => shadowsData(d, type), [owner, key, i32], i32);
  const calls = {
    slot: add((type) => wideSlot(d, type, table), [shape, key, i32], i32),
    step: add((type) => wideStep(d, type, shapeGlobals), [shape, key], shape),
    appends: add((type) => wideAppends(d, type, absent, shadows), [record, shape, key, i32], i32),
    append: add((type) => wideAppend(d, type), [record, shape, { kind: "anyref" }]),
  };
  const root = add((type) => wideRoot(d, type, shapeGlobals), [owner], shape);

  const places = {
    all:
      globals.push({ name: WIDE_PLACES, type: nullableRef(d.places), mutable: false, init: [objectNull(d.places)] }) -
      1,
    remembered: globals.push({ name: "widePlacesRemembered", type: { kind: "i32" }, mutable: true, init: [n(0)] }) - 1,
  };
  const place = nullableRef(d.place);
  const readCalls = {
    slot: calls.slot,
    get: reads.get,
    absent,
    rememberOwn: add((type) => ownPropertyMemory(d, type, places), [any, any, place]),
  };
  const keyReads = [{ kind: "fused", index: reads.fused } as const, { kind: "get", index: reads.get } as const].map(
    (read) => {
      const general = { ...read, ordinary: functions.push({ ...functions[read.index]!, exported: false }) - 1 };
      const reader = (type: number) => wideKeyReader(d, type, readCalls, general, places);
      return { ...general, remembering: add(reader, [any, any, i32], any) };
    },
  );
  const writer = (type: number) => wideKeyWriter(d, type, { ...calls, set: source.set, absent }, places);
  const keyAccesses: KeyAccess[] = [
    ...keyReads,
    { kind: "set", index: source.set, remembering: add(writer, [any, any, any, i32], i32) },
  ];

  const signatures = indexPhysicalTypes(types).entries;
  const rewrite = (index: number | undefined, change: (fn: Fn, type: FuncTypeDef) => Fn) => {
    if (index === undefined) return;
    const fn = functions[index]!;
    functions[index] = change(fn, signatures[fn.typeIdx]!.definition as FuncTypeDef);
  };
  // `absent` reads the tables of prototypes, which can be records too.
  const copies = keyReads.filter(({ index }) => readers.has(index)).map(({ ordinary }) => ordinary);
  for (const index of [...readers, absent, ...copies])
    rewrite(index, (fn, { params }) => exposeMap(fn, params.length, d, expand, rewriteChildren));
  const accesses: [number | undefined, WideAccess][] = [
    [reads.get, { kind: "get", get: reads.get, receiver: 2 }],
    [reads.fused, { kind: "get", get: reads.get, receiver: 0 }],
    [source.fieldRead, { kind: "probe" }],
    [source.set, { kind: "set", set: source.set }],
    [source.define, { kind: "define" }],
  ];
  for (const [index, access] of accesses)
    rewrite(index, (fn, { params }) => wideAccess(fn, params.length, d, calls, access));
  for (const index of [source.replace, source.copy, source.copyFour, ...slots.initializers])
    rewrite(index, (fn, type) => leaveRecord(fn, type, d));
  functions[source.create] = createWideRecord(creator, ordinary, d, root);
  return {
    module: wideLiterals({ ...mod, types, functions, globals }, d, { root, step: calls.step }),
    fast: guarded,
    readKeys: (complete) => rememberPlaces(complete, d, keyAccesses, places.all),
  };
}
