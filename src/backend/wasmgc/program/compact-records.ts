// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  nullableRef,
  objectNull,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { OBJECT_FIELD as O, OBJECT_FIELD_COUNT } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  SHARED_RECORD_INITIALIZER,
} from "../../../shared/contracts/ordinary-record-layout.js";
import { isLocalAccess, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { registerRecordFactory } from "./realm-state.js";
import { specializeConstructors } from "./record-construction.js";
import { specializeRecordAllocations } from "./compact-record-sites.js";
import { shadowsData } from "./record-shadowing.js";
import { specializeRecordSites } from "./record-site-access.js";
import { compactReadPositions, groupRecordReads, specializeSingleRecordReads } from "./compact-record-reads.js";
import { specializeSingleRecordWrites } from "./compact-record-writes.js";
import { replaceCompactRecordPairs } from "./compact-record-pair-writes.js";
import { specializeCompactRecordAppends } from "./compact-record-appends.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { installRecordShapes } from "./compact-record-shapes.js";
import { absentOnParents, guardLiveRecord, recordAccess } from "./compact-record-access.js";
import { inlineCompactRecordSites } from "./compact-record-inline.js";
import { installParentAbsence } from "./compact-record-parents.js";
import {
  allocateRecord,
  mapRead,
  materializer,
  recordType,
  shapeType,
  tailType,
  type RecordLayout,
} from "./compact-record-storage.js";
import { remapReceiverLocals } from "./receiver-arguments.js";
import { MIN_PROTOTYPE_SIZE, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

type RewriteChildren = (op: NeutralInstr, rewrite: (a: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
type Block = Extract<NeutralInstr, { op: "block" }>;

/** Only reads of the actual property table need an escape. Count, prototype, flags and
 * nextSeq remain up to date, including during reentrant calls from user code. */
function mapReaders(mod: PhysicalModuleStorage<NeutralInstr>, d: RecordLayout): Set<number> | undefined {
  const readers = new Set<number>();
  for (const [i, fn] of mod.functions.entries()) {
    let unknown = false;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "record.get" && op.type === d.object && op.field === O.props) readers.add(i);
      if (op.op === "record.set" && op.type === d.object && op.field === O.props && i !== d.grow) unknown = true;
    });
    if (unknown) return;
  }
  return readers;
}

function exposeMap(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  d: RecordLayout,
  expand: number,
  children: RewriteChildren,
): WasmFunction<NeutralInstr> {
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const base = arity + fn.locals.length;
  const read = mapRead(d, expand, base, base + 1);
  function rewrite(a: NeutralInstr[]): NeutralInstr[] {
    const cached = memo.get(a);
    if (cached) return cached;
    const out: NeutralInstr[] = [];
    memo.set(a, out);
    for (const op of a) {
      if (op.op === "record.get" && op.type === d.object && op.field === O.props) out.push(...read);
      else out.push(children(op, rewrite));
    }
    return out;
  }
  return {
    ...fn,
    locals: [
      ...fn.locals,
      { name: "mapOwner", type: nullableRef(d.object) },
      { name: "originalTable", type: nullableRef(d.propMap) },
    ],
    body: rewrite(fn.body),
  };
}

/** Whether `ops` can run before each copy of an allocation: they read the prototype (local 0) and go on. */
function onlyChecksPrototype(ops: NeutralInstr[]): boolean {
  let holds = true;
  walkInstructionDag(ops, (op) => {
    if (op.op === "return" || (isLocalAccess(op) && (op.op !== "local.get" || op.index !== 0))) holds = false;
  });
  return holds;
}

// The source operation receives the evaluated constructor prototype. Only specialize
// this exact ordinary allocation. Default, null, exotic and internal factories are separate.
// (#9362) A realm with TypedArrays checks the prototype first (`withTypedArrayAccess`), and so does every copy.
function allocation(fn: WasmFunction<NeutralInstr>, mod: PhysicalModuleStorage<NeutralInstr>, d: RecordLayout) {
  const checks = fn.body.slice(0, -3);
  const [base, cast, create] = fn.body.slice(-3);
  if (
    !onlyChecksPrototype(checks) ||
    base?.op !== "local.get" ||
    base.index !== 0 ||
    cast?.op !== "object.as" ||
    cast.nullable ||
    cast.type !== d.object ||
    create?.op !== "call" ||
    physicalFunctionIndex(mod, create.funcIdx) !== d.createWithPrototype
  )
    return;
  const at = (prototype: number): NeutralInstr[] => {
    const row = allocateRecord(d, prototype);
    registerRecordFactory(row.at(-1)!, d);
    return [
      ...remapReceiverLocals(checks, () => prototype),
      get(prototype),
      cast,
      recordGet(d.object, O.count),
      n(MIN_PROTOTYPE_SIZE),
      { op: "i32.lt_u" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "anyref" } },
        then: row,
        else: [get(prototype), cast, create],
      },
    ];
  };
  return { creator: { ...fn, body: at(0) }, at };
}

// The training probe copies a pure prefix of the original getter. Skip only a missing
// table. Once materialized, the same object can hit at this very site again.
function profileProbe(fast: Block, object: number): Block | undefined {
  const i = fast.body.findIndex((op) => op.op === "record.get" && op.type === object && op.field === O.props);
  const save = fast.body[i + 1];
  if (i < 0 || save?.op !== "local.set") return;
  return {
    ...fast,
    body: [
      ...fast.body.slice(0, i + 2),
      get(save.index),
      { op: "object.is_null" },
      { op: "br_if", depth: 0 },
      ...fast.body.slice(i + 2),
    ],
  };
}

// A grouped copy reads both tables. Answer "not copied" for a record, so the caller reads and writes one by one.
function leaveRecord(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  d: RecordLayout,
  missed: NeutralInstr,
): WasmFunction<NeutralInstr> {
  const guard = guardLiveRecord(d, 0, arity + fn.locals.length);
  const body: NeutralInstr = { op: "block", blockType: { kind: "empty" }, body: [...guard, missed, { op: "return" }] };
  return { ...fn, locals: [...fn.locals, { name: "record", type: nullableRef(d.record) }], body: [body, ...fn.body] };
}

/** Only the closed GC projection reaches this pass. Sites predict cost. All accesses still check the actual object. */
export function compactRecords<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  getter: number,
  fused: number,
  fast: Block,
  children: RewriteChildren,
  retireParents?: number,
  boxNumber?: number,
): {
  module: M;
  fast: Block;
  compactFields?: { layout: RecordLayout; absent: number };
  specializeWrites?: (complete: M) => M;
  accessSites?: (complete: M) => M;
  specializeReads?: (complete: M, publish?: (target: number) => void) => M;
  inlineSites?: (complete: M) => M;
} {
  const old = { module: mod, fast };
  const source = slots.records;
  if (!source || mod.imports.length) return old;
  const guarded = profileProbe(fast, slots.object);
  if (!guarded) return old;
  const table = indexPhysicalTypes(mod.types).entries;
  const parent = table[slots.object]?.definition;
  if (
    parent?.kind !== "struct" ||
    parent.final ||
    parent.superTypeIdx !== -1 ||
    parent.fields.length < OBJECT_FIELD_COUNT
  )
    return old;
  const props = parent.fields[O.props]?.type;
  if (props?.kind !== "ref_null" || props.typeIdx !== slots.propMap) return old;
  const string = table[slots.hashedString]?.definition;
  if (string?.kind !== "struct") return old;
  const tail = table.length,
    shape = tail + 1,
    record = shape + 1;
  const d = {
    ...slots,
    tail,
    shape,
    record,
    offset: parent.fields.length,
    emptyShape: mod.globals.length,
    transition: mod.functions.length + 2,
    ...(retireParents === undefined ? {} : { appendWitness: true as const }),
    shadows: slots.recordsOnly ? mod.functions.length + 3 : undefined,
  };
  const alloc = allocation(mod.functions[source.create]!, mod, d);
  if (!alloc) return old;
  const readers = mapReaders(mod, d);
  if (!readers || ![slots.findOwn, getter, fused].every((reader) => readers.has(reader))) return old;
  if (source.fresh !== undefined && !readers.has(source.fresh)) return old;
  const types = [...mod.types, tailType(), shapeType(d), recordType(parent, d)];
  const functions = [...mod.functions];
  const expand = functions.length,
    absent = expand + 1;
  types.push(
    { kind: "func", params: [nullableRef(record)], results: [nullableRef(d.propMap)] },
    {
      kind: "func",
      params: [nullableRef(d.object), nullableRef(d.hashedString), { kind: "i32" }],
      results: [{ kind: "i32" }],
    },
  );
  const ids = canonicalTypes(types, new Map(), { id: 0 });
  for (const i of [shape, record, d.object, d.propMap, d.propEntry, d.hashedString]) {
    if (ids.indexOf(ids[i]!) !== ids.lastIndexOf(ids[i]!)) return old;
  }
  for (const i of readers) {
    const fn = functions[i]!,
      sig = table[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return old;
    functions[i] = exposeMap(fn, sig.params.length, d, expand, children);
  }
  functions.push(materializer(d, record + 1), absentOnParents(d, record + 2, undefined));
  const globals = [...mod.globals];
  const initialShape = installRecordShapes(d, { types, globals, functions }, record + 3, string.fields.length);
  if (d.shadows !== undefined) functions.push(shadowsData(d, record + 2));
  const cache =
    retireParents === undefined
      ? undefined
      : installParentAbsence(d, { types, globals, functions }, retireParents, children);
  if (cache) functions[absent] = absentOnParents(d, record + 2, cache);
  for (const [i, kind] of [
    [getter, "get"],
    [fused, "get"],
    ...(source.fieldRead === undefined ? [] : [[source.fieldRead, "get"] as const]),
    [source.set, "set"],
    ...(source.define === undefined ? [] : [[source.define, "define"] as const]),
    ...(source.replace === undefined ? [] : [[source.replace, "replace"] as const]),
    ...slots.initializers.map(
      (i) => [i, i === source.fresh ? DISTINCT_RECORD_INITIALIZER : SHARED_RECORD_INITIALIZER] as const,
    ),
  ] as const) {
    const fn = functions[i]!,
      sig = table[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return old;
    functions[i] = recordAccess(fn, sig.params.length, d, absent, source.undefinedGlobal, kind, initialShape, cache);
  }
  for (const i of slots.recordsOnly ? [source.copy, source.copyFour] : []) {
    if (i === undefined) continue;
    const fn = functions[i]!,
      sig = table[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return old;
    const missed = sig.results[0]?.kind === "i32" ? n(0) : objectNull(flags.noneHeap);
    functions[i] = leaveRecord(fn, sig.params.length, d, missed);
  }
  const sites = specializeRecordAllocations(mod, slots, source, getter, fused, functions, alloc.creator, children);
  if (!sites) return old;
  specializeConstructors(mod, d, getter, types, functions, sites, cache, boxNumber);
  for (const i of sites.readers) {
    const fn = functions[i]!;
    const sig = table[fn.typeIdx]?.definition;
    if (sig?.kind === "func")
      functions[i] = groupRecordReads(fn, sig.params.length, mod, d, fused, sites.layouts, children);
  }
  const module = { ...mod, types, functions, globals };
  // Large prototypes have receiver layouts of their own, which already answer the reads of their methods. Without them
  // each site keeps a cache. Appends of the other kind beside these caches made Octane's richards a fifth slower.
  if (slots.recordsOnly)
    return {
      module,
      fast: guarded,
      accessSites: (complete) =>
        specializeRecordSites(complete, d, { get: getter, fused, set: source.set }, sites.layouts, children),
    };
  const prediction = compactReadPositions(mod, d, sites.layouts);
  const replace = source.replace;
  const slotReaders = new Map<number, number>();
  return {
    module,
    fast: guarded,
    compactFields: { layout: d, absent },
    // Existing receiver groups get first claim on their pair calls. Only
    // consider original callers, leaving the new helpers' fallback intact.
    specializeWrites(complete) {
      if (replace !== undefined && sites.replacements.size) {
        const remaining = [...complete.functions];
        for (const i of sites.replacements) {
          const fn = remaining[i]!;
          const sig = table[fn.typeIdx]?.definition;
          if (sig?.kind === "func") {
            remaining[i] = replaceCompactRecordPairs(
              fn,
              sig.params.length,
              complete,
              d,
              replace,
              sites.layouts,
              children,
            );
          }
        }
        complete = { ...complete, functions: remaining };
      }
      const appended = specializeCompactRecordAppends(
        complete,
        d,
        source.set,
        absent,
        sites.constructorLayouts,
        cache,
        prediction.observeAppend,
      );
      return specializeSingleRecordWrites(appended, d, source.set, prediction.initialPosition, children);
    },
    specializeReads: (complete, publish) =>
      specializeSingleRecordReads(complete, d, fused, prediction, children, (target, position) => {
        slotReaders.set(target, position);
        publish?.(target);
      }),
    inlineSites: (complete) =>
      inlineCompactRecordSites(complete, d, fused, slotReaders, sites.factory, alloc.at, children),
  };
}
