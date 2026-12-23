// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { i32Const as n, localGet as get, recordGet, nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  SHARED_RECORD_INITIALIZER,
} from "../../../shared/contracts/ordinary-record-layout.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import {
  indexRead,
  stackGet,
  stackDefine,
  stackPop,
  planPacked,
  packedType,
  packedAllocation,
  packedPush,
  expandPacked,
} from "./packed-arrays.js";
import { registerRecordFactory } from "./realm-state.js";
import { specializeConstructors } from "./record-construction.js";
import { specializeRecordAllocations } from "./compact-record-sites.js";
import { compactReadPositions, groupRecordReads, specializeSingleRecordReads } from "./compact-record-reads.js";
import { specializeSingleRecordWrites } from "./compact-record-writes.js";
import { replaceCompactRecordPairs } from "./compact-record-pair-writes.js";
import { specializeCompactRecordAppends } from "./compact-record-appends.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { installRecordShapes } from "./compact-record-shapes.js";
import { absentOnParents, recordAccess } from "./compact-record-access.js";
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

// The source operation receives the evaluated constructor prototype. Only specialize
// this exact ordinary allocation. Default, null, exotic and internal factories are separate.
function allocation(fn: WasmFunction<NeutralInstr>, mod: PhysicalModuleStorage<NeutralInstr>, d: RecordLayout) {
  const [base, cast, create] = fn.body;
  if (
    fn.body.length !== 3 ||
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
    parent.fields.length !== Object.keys(O).length
  )
    return old;
  const props = parent.fields[O.props]?.type;
  if (props?.kind !== "ref_null" || props.typeIdx !== slots.propMap) return old;
  const string = table[slots.hashedString]?.definition;
  if (string?.kind !== "struct") return old;
  const tail = table.length,
    shape = tail + 1,
    record = shape + 1;
  const packed = planPacked(slots, record + 3, mod.functions.length + 2);
  const d = {
    packed,
    ...slots,
    tail,
    shape,
    record,
    offset: parent.fields.length,
    emptyShape: mod.globals.length,
    transition: mod.functions.length + (packed ? 3 : 2),
    ...(retireParents === undefined ? {} : { appendWitness: true as const }),
  };
  const alloc = allocation(mod.functions[source.create]!, mod, d);
  if (!alloc) return old;
  const readers = mapReaders(mod, d);
  if (!readers?.has(slots.findOwn) || !readers.has(getter) || !readers.has(fused) || !readers.has(source.fresh))
    return old;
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
  if (packed) {
    const inline = packedType(parent, slots);
    types.push(
      inline,
      {
        kind: "func",
        params: [nullableRef(packed.type)],
        results: [nullableRef(d.propMap)],
      },
      { kind: "array", name: "$ArrayElements", element: { kind: "anyref" }, mutable: true },
      {
        kind: "struct",
        name: "$DenseArray",
        final: true,
        superTypeIdx: packed.type,
        fields: [...inline.fields, { name: "elements", type: nullableRef(packed.vector), mutable: true }],
      },
    );
  }
  const ids = canonicalTypes(types, new Map(), { id: 0 });
  for (const i of [
    shape,
    record,
    d.object,
    d.propMap,
    d.propEntry,
    d.hashedString,
    ...(packed ? [packed.type, packed.dense] : []),
  ]) {
    if (ids.indexOf(ids[i]!) !== ids.lastIndexOf(ids[i]!)) return old;
  }
  for (const i of readers) {
    const fn = functions[i]!,
      sig = table[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return old;
    functions[i] = exposeMap(fn, sig.params.length, d, expand, children);
  }
  functions.push(materializer(d, record + 1), absentOnParents(d, record + 2, undefined));
  if (packed) {
    const alloc = packedAllocation(mod, functions[packed.create]!, slots, packed);
    if (!alloc) return old;
    functions[packed.create] = alloc;
    const push = packed.push.function;
    functions[push] = packedPush(functions[push]!, slots, packed);
    functions.push(expandPacked(slots, packed));
    functions[getter] = stackGet(functions[getter]!, slots, packed);
    const read = slots.cursor?.indexRead;
    if (read !== undefined) functions[read] = indexRead(functions[read]!, slots, packed);
    if (slots.arrayDefine !== undefined)
      functions[slots.arrayDefine] = stackDefine(functions[slots.arrayDefine]!, slots, packed);
    const pop = slots.descriptorWriters?.pop;
    if (pop !== undefined) functions[pop] = stackPop(functions[pop]!, slots, packed);
  }
  const globals = [...mod.globals];
  const initialShape = installRecordShapes(
    d,
    { types, globals, functions },
    record + (packed ? 7 : 3),
    string.fields.length,
  );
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
  const sites = specializeRecordAllocations(mod, slots, source, getter, fused, functions, alloc.creator, children);
  if (!sites) return old;
  specializeConstructors(mod, d, getter, types, functions, sites, cache, boxNumber);
  for (const i of sites.readers) {
    const fn = functions[i]!;
    const sig = table[fn.typeIdx]?.definition;
    if (sig?.kind === "func")
      functions[i] = groupRecordReads(fn, sig.params.length, mod, d, fused, sites.layouts, children);
  }
  const prediction = compactReadPositions(mod, d, sites.layouts);
  const module = { ...mod, types, functions, globals };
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
