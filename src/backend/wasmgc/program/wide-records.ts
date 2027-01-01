// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448) Objects of constructors as wide records, in programs whose constructors the compact records do not know
// (`compact-records.ts`). TypeScript's own compiler is one: its nodes come from functions that are chosen at run time.
import { exportFieldCounts } from "./wide-field-training.js";
import type { FieldOrderProfile } from "./profiled-field-order.js";
import { distinctTypes } from "../../../wasm/physical/canonical-types.js";
import { arrayKeyWriter } from "./wide-record-array-keys.js";
import {
  block,
  localGet as get,
  localTee as tee,
  miss,
  nullableRef,
  objectAs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { Packed } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import type { NativeReceiverSlots, ReceiverReadTargets } from "./receiver-layout-bodies.js";
import type { PredicateAccess } from "./compact-record-inline.js";
import { deferArrayTable } from "./array-reads.js";
import { closedFieldInterface } from "./closed-projection.js";
import { compactRecords } from "./compact-records.js";
import { hasWideReceiver } from "./compact-record-sites.js";
import { type OrdinaryAllocation, ordinaryAllocation } from "./record-allocation.js";
import { absentOnParents, shadowsData } from "./record-shadowing.js";
import {
  type Block,
  type RecordModule,
  exposeMap,
  functionRewriter,
  leaveRecord,
  mapReaders,
  recordParent,
  profileProbe,
} from "./record-table-reads.js";
import type { NativeNumberSlots } from "./number-projection.js";
import { expectedFields } from "./wide-record-expected.js";
import { wideAccess, type WideAccess, type WideCalls } from "./wide-record-access.js";
import { chooseFixedKeys, useFixedFields } from "./wide-record-fixed-fields.js";
import { assignmentRuns, fillRecords } from "./wide-record-runs.js";
import { placedRead, wideKeyFallback } from "./wide-record-key-reads.js";
import { placedWrite, wideKeyWriter, wideWriteFallback } from "./wide-record-key-writes.js";
import { writeRecords } from "./record-json.js";
import { wideJson, wideMembers } from "./wide-record-json.js";
import { type WideLayout, wideTypes } from "./wide-record-layout.js";
import { allocateWideRecord, wideAppend, wideLoad, wideMaterializer, wideStore } from "./wide-record-values.js";
import { type PlacedAccess, usePlaces } from "./wide-record-places.js";
import {
  installShapeGlobals,
  PARSED_SHAPES,
  PROGRAM_SHAPES,
  type ShapeLimits,
  wideAppends,
  wideRoot,
  wideSlot,
  wideStep,
  wideTable,
} from "./wide-record-shapes.js";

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

/** The parser's object is a record, unless it captures what a reviver has to see. */
function createParsedRecord(maker: Fn, objectPrototype: number, d: WideLayout, root: number): Fn {
  const prototype = 1 + maker.locals.length;
  const shape = prototype + 1;
  const row: NeutralInstr[] = [
    { op: "call", funcIdx: objectPrototype },
    tee(prototype),
    objectAs(d.object),
    { op: "call", funcIdx: root },
    tee(shape),
    { op: "object.is_null" },
    miss,
    ...allocateWideRecord(d, prototype, shape),
    { op: "return" },
  ];
  return {
    ...maker,
    locals: [
      ...maker.locals,
      { name: "prototype", type: { kind: "anyref" } },
      { name: "root", type: nullableRef(d.shape) },
    ],
    body: [block([get(0), miss, ...row]), ...maker.body],
  };
}

/**
 * `fused` is the Get that takes a mark instead of its receiver, and `fast` the read that training copies to its callers
 * (`fused-property-read.ts`).
 */
export function wideRecords<M extends RecordModule>(
  mod: M,
  slots: NativeReceiverSlots,
  reads: ReceiverReadTargets,
  fast: Block,
  numbers?: NativeNumberSlots,
  numericLoop = false,
  wideFields?: FieldOrderProfile["wideFields"],
): {
  readonly module: M;
  readonly fast: Block;
  readonly placeKeys?: (complete: Packed<M>, projection?: number) => Packed<M>;
} {
  const old = { module: mod, fast };
  const source = slots.recordOperations;
  const original = indexPhysicalTypes(mod.types).entries;
  const object = recordParent(original, slots);
  if (!source || mod.imports.length || !object) return old;
  const constructors =
    slots.records && (!slots.recordsOnly || numericLoop || hasWideReceiver(mod, slots, slots.records));
  if (!constructors && !source.parser) return old;
  const guarded = profileProbe(fast, slots.object);
  const creator = source.create === undefined ? undefined : mod.functions[source.create]!;
  const ordinary = creator && ordinaryAllocation(creator, mod, slots);
  if (!guarded || (creator && !ordinary)) return old;
  const maps = mapReaders(mod, slots, closedFieldInterface(mod, mod.privateRecordReaders)?.flat);
  if (!maps) return old;

  const first = original.length;
  const d: WideLayout = {
    ...slots,
    shape: first,
    shapes: first + 1,
    values: first + 2,
    record: first + 3,
    place: first + 4,
    countReads: wideFields === "instrument",
    fill: first + 5,
    shapeField: object.fields.length,
    valuesField: object.fields.length + 1,
    fixedField: object.fields.length + 2,
    load: mod.functions.length,
    store: mod.functions.length + 1,
  };
  const types = [...mod.types, ...wideTypes(d, object)];
  if (!distinctTypes(types, [d.shape, d.record, d.object, d.propMap, d.propEntry, d.hashedString])) return old;
  const functions = [...mod.functions];
  const globals = [...mod.globals];
  const append = (fn: Fn) => functions.push(fn) - 1;
  const add = (make: (typeIdx: number) => Fn, params: ValType[], ...results: ValType[]): number => {
    const typeIdx = first - mod.types.length + types.push({ kind: "func", params, results }) - 1;
    return append(make(typeIdx));
  };
  const i32: ValType = { kind: "i32" };
  const any: ValType = { kind: "anyref" };
  const [shape, record, key] = [nullableRef(d.shape), nullableRef(d.record), nullableRef(d.hashedString)];
  const owner = nullableRef(d.object);
  const shapeGlobals = installShapeGlobals(d, globals);
  add((type) => wideLoad(d, type), [record, i32], any);
  add((type) => wideStore(d, type), [record, i32, any]);
  const expand = add((type) => wideMaterializer(d, type), [record], nullableRef(d.propMap));
  const table = add((type) => wideTable(d, type), [shape], nullableRef(d.shapes));
  const absent = add((type) => absentOnParents(d, type, undefined), [owner, any, i32], i32);
  const shadows = add((type) => shadowsData(d, type), [owner, any, i32], i32);
  const step = (limits: ShapeLimits) =>
    add((type) => wideStep(d, type, shapeGlobals, limits), [shape, any, i32], shape);
  const calls = {
    slot: add((type) => wideSlot(d, type, table), [shape, any, i32], i32),
    step: step(PROGRAM_SHAPES),
    appends: add((type) => wideAppends(d, type, absent, shadows), [record, shape, any, i32], i32),
    append: add((type) => wideAppend(d, type), [record, shape, { kind: "anyref" }]),
  };
  const root = add((type) => wideRoot(d, type, shapeGlobals), [owner], shape);

  const general = (index: number) => {
    const ordinary = append({ ...functions[index]!, exported: false });
    // The copy reads the tables of prototypes too.
    if (maps.readers.has(index)) maps.readers.add(ordinary);
    return { index, ordinary };
  };
  const place = nullableRef(d.place);
  const placed: PlacedAccess[] = [];
  for (const [kind, index] of [
    ["fused", reads.fused],
    ["get", reads.get],
    ["probe", source.fieldRead],
  ] as const) {
    if (index === undefined) continue;
    const read = { kind, ...general(index) };
    const fallback = (type: number) => wideKeyFallback(d, type, { slot: calls.slot, get: reads.get }, read);
    const slow = add(fallback, [any, any, place], any);
    placed.push(placedRead(d, read, functions[slow]!.typeIdx, slow, append));
  }
  const arrayExpand = maps.canDeferArrays(types) ? deferArrayTable(d, types, functions) : undefined;
  let write: number | undefined;
  if (source.set !== undefined) {
    const set = general(source.set);
    const lengthEntry = arrayExpand === undefined ? undefined : d.arrays?.lengthEntry;
    const arrays =
      d.arrays?.prototype === undefined
        ? undefined
        : { type: d.arrays.type, prototype: d.arrays.prototype, lengthEntry };
    const arrayWrite = arrays && add((type) => arrayKeyWriter(d, arrays, type), [any, key, any, place], i32);
    const slow = add((type) => wideWriteFallback(d, type, calls, set, arrayWrite), [any, any, any, place], i32);
    write = append(wideKeyWriter(d, functions[slow]!.typeIdx, calls.append, slow));
    placed.push(placedWrite(set, write));
  }

  const rewrite = functionRewriter(functions, indexPhysicalTypes(types).entries);
  // `absent` reads the tables of prototypes, which can be records too.
  for (const index of [...maps.readers, absent])
    rewrite(index, (fn, { params }) => exposeMap(fn, params.length, d, expand, rewriteChildren, arrayExpand));
  const accesses: [number | undefined, WideAccess][] = [
    [reads.get, { kind: "get", get: reads.get, receiver: 2 }],
    [reads.fused, { kind: "get", get: reads.get, receiver: 0 }],
    [source.fieldRead, { kind: "probe" }],
    [source.ownWrite, { kind: "ownWrite" }],
    [source.set, { kind: "set" }],
    [source.define, { kind: "define" }],
  ];
  const access = (index: number | undefined, kind: WideAccess, used: WideCalls = calls) =>
    rewrite(index, (fn, { params }) => wideAccess(fn, params.length, d, used, kind));
  for (const [index, kind] of accesses) access(index, kind);
  if (source.parser) access(source.parser.define, { kind: "parsed" }, { ...calls, step: step(PARSED_SHAPES) });
  const writer = source.jsonWriter;
  if (writer) {
    const members = add((type) => wideMembers(d, type, writer), [shape], nullableRef(d.shapes));
    rewrite(writer.object, (fn, { params, results }) => {
      const write = add((type) => wideJson(d, type, writer, members), params, ...results);
      return writeRecords(fn, d, write);
    });
  }
  for (const index of [source.replace, source.copy, source.copyFour, ...slots.initializers])
    rewrite(index, (fn, type) => leaveRecord(fn, type, d));
  const makers = new Map<number, (layout: WideLayout) => Fn>();
  if (creator && ordinary) makers.set(source.create!, (layout) => createWideRecord(creator, ordinary, layout, root));
  if (source.parser) {
    const { create, readObjectPrototype } = source.parser;
    const parsed = functions[create]!;
    makers.set(create, (layout) => createParsedRecord(parsed, readObjectPrototype, layout, root));
  }
  for (const [index, make] of makers) functions[index] = make(d);
  return {
    module: { ...mod, types, functions, globals },
    fast: guarded,
    placeKeys: (complete, projection) => {
      const { module, keys, allAccesses } = usePlaces(complete, d, placed, numbers?.boxNumber);
      const tests = { isOrdinary: source.construction?.isOrdinary, isProxy: source.construction?.isProxy };
      const runs =
        write === undefined
          ? []
          : assignmentRuns(module, d, {
              write,
              initializers: new Set(slots.initializers),
              ...tests,
              undefinedGlobal: source.undefinedGlobal,
            });
      const fixed = chooseFixedKeys(
        keys,
        new Set(runs.flatMap((run) => run?.keys ?? [])),
        shapeGlobals.fixedKeys,
        wideFields === "instrument" ? undefined : wideFields,
        !!source.parser,
      );
      const storage = { object, expand, makers };
      const selected = expectedFields(module, d, storage, keys, fixed, numbers);
      const filled = fillRecords(selected.module, selected.layout, runs, fixed);
      const result = useFixedFields(
        filled,
        selected.layout,
        allAccesses,
        keys,
        fixed,
        shapeGlobals.fixedKeys,
        tests,
        projection,
      );
      return d.countReads ? exportFieldCounts(result, selected.layout, keys, shapeGlobals.fixedKeys) : result;
    },
  };
}

/** A small record with repeated numeric reads can use the typed slots directly. Otherwise
 * let the compact representation take known constructors first, as before. */
export function recordsForReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  layout: NativeReceiverSlots | undefined,
  access: PredicateAccess,
  fused: number,
  fast: Block,
  numbers?: NativeNumberSlots,
  retire?: number,
  wideFields?: FieldOrderProfile["wideFields"],
): ReturnType<typeof compactRecords<M>> & ReturnType<typeof wideRecords<M>> {
  if (!layout?.recordOperations) return { module: mod, fast };
  const reads = { get: access.get, fused };
  const wide = (numericLoop: boolean) => wideRecords(mod, layout, reads, fast, numbers, numericLoop, wideFields);
  if (!layout.records) return wide(false);
  if (layout.recordsOnly && numbers && hasWideReceiver(mod, layout, layout.records, { fused, numbers })) {
    const typed = wide(true);
    if (typed.module !== mod) return typed;
  }
  const compact = compactRecords(mod, layout, access, fused, fast, rewriteChildren, retire, numbers);
  return compact.module === mod ? wide(false) : compact;
}
