// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { distinctTypes } from "../../../wasm/physical/canonical-types.js";
import {
  ifEmpty,
  localGet as get,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O, OBJECT_FIELD_COUNT } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  SHARED_RECORD_INITIALIZER,
} from "../../../shared/contracts/ordinary-record-layout.js";
import type { NeutralInstr, RecordFactory } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { deferArrayTable } from "./array-reads.js";
import { closedFieldInterface } from "./closed-projection.js";
import { ordinaryAllocation } from "./record-allocation.js";
import {
  type Block,
  exposeMap,
  leaveRecord,
  mapReaders,
  profileProbe,
  type RewriteChildren,
} from "./record-table-reads.js";
import { specializeConstructors } from "./record-construction.js";
import { specializeRecordAllocations } from "./compact-record-sites.js";
import { absentOnParents, shadowsData } from "./record-shadowing.js";
import { specializeRecordSites } from "./record-site-access.js";
import { compactReadPositions, groupRecordReads, specializeSingleRecordReads } from "./compact-record-reads.js";
import { specializeSingleRecordWrites } from "./compact-record-writes.js";
import { replaceCompactRecordPairs } from "./compact-record-pair-writes.js";
import { specializeCompactRecordAppends } from "./compact-record-appends.js";
import { installRecordShapes } from "./compact-record-shapes.js";
import { recordAccess, type CompactFields } from "./compact-record-access.js";
import { listRecordFields } from "./compact-record-lists.js";
import { inlineCompactRecordSites, type PredicateAccess } from "./compact-record-inline.js";
import { installParentAbsence } from "./compact-record-parents.js";
import { allocateRecord, materializer, recordType, shapeType, tailType } from "./compact-record-storage.js";
import type { NativeNumberSlots } from "./number-projection.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

// The code of records costs a module 9 KB. One that has only constructors of a single field, such as an error class,
// has no use for it.
const MIN_KNOWN_FIELDS = 2;

/** Only the closed GC projection reaches this pass. Sites predict cost. All accesses still check the actual object. */
export function compactRecords<
  M extends PhysicalModuleStorage<NeutralInstr> & { readonly privateRecordReaders?: ReadonlySet<string> },
>(
  mod: M,
  slots: NativeReceiverSlots,
  access: PredicateAccess,
  fused: number,
  fast: Block,
  children: RewriteChildren,
  retireParents?: number,
  numbers?: NativeNumberSlots,
): {
  module: M;
  fast: Block;
  compactFields?: CompactFields;
  specializeWrites?: (complete: M) => M;
  accessSites?: (complete: M) => M;
  specializeReads?: (complete: M, publish?: (target: number) => void) => M;
  inlineSites?: (complete: M) => M;
} {
  const getter = access.get;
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
  // The receiver plan supplies this barrier only after checking all
  // structural writers, including accesses through subclasses. Exclude
  // outside code able to introduce or mutate an instance of the GC type.
  const retireBeforeFlags =
    retireParents !== undefined && !slots.recordsOnly && !!closedFieldInterface(mod, mod.privateRecordReaders);
  const d = {
    retireBeforeFlags,
    ...slots,
    tail,
    shape,
    record,
    offset: parent.fields.length,
    emptyShape: mod.globals.length,
    leftShape: mod.globals.length + (slots.recordsOnly ? 3 : 0),
    transition: mod.functions.length + 2,
    shadows: slots.recordsOnly ? mod.functions.length + 3 : undefined,
  };
  const creator = mod.functions[source.create]!;
  const ordinary = ordinaryAllocation(creator, mod, d);
  // Constructor sites repeat the allocation, so it has to be all that the operation does.
  if (!ordinary || ordinary.prefix.length) return old;
  const { state, initialize, object, createWithPrototype } = slots;
  const factory: RecordFactory = { state, initialize, object, record, createWithPrototype };
  const allocate = (prototype: number): NeutralInstr[] =>
    ordinary.choose(prototype, allocateRecord(d, prototype, undefined, factory));
  const array = d.arrays && table[d.arrays.type]?.definition;
  const deferredArray =
    retireBeforeFlags && array?.kind === "struct" && array.final && array.superTypeIdx === d.object
      ? d.arrays?.type
      : undefined;
  const readers = mapReaders(mod, d, deferredArray);
  if (!readers || ![slots.findOwn, getter, fused, ...slots.initializers].every((i) => readers.has(i))) return old;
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
  if (!distinctTypes(types, [shape, record, d.object, d.propMap, d.propEntry, d.hashedString])) return old;
  functions.push(materializer(d, record + 1), absentOnParents(d, record + 2, undefined));
  const globals = [...mod.globals];
  const { initialShape, unique } = installRecordShapes(
    d,
    { types, globals, functions },
    record + 3,
    string.fields.length,
  );
  if (d.shadows !== undefined) functions.push(shadowsData(d, record + 2));
  const arrayExpand =
    deferredArray !== undefined && distinctTypes(types, [deferredArray])
      ? deferArrayTable(d, types, functions)
      : undefined;
  for (const i of readers) {
    const fn = functions[i]!,
      sig = table[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return old;
    functions[i] = exposeMap(fn, sig.params.length, d, expand, children, arrayExpand);
  }
  // objectHeader starts every compact object with flags = 0. Materialize
  // before an effective structural change can invalidate this fact. The
  // materializer does not call JS and clears all shape keys permanently.
  // An owner whose table was already published must never be copied again.
  if (retireBeforeFlags) {
    const retire = functions[retireParents]!;
    functions[retireParents] = {
      ...retire,
      body: [
        get(0),
        objectIs(d.record),
        ifEmpty([
          get(0),
          recordGet(d.object, O.props),
          { op: "object.is_null" },
          ifEmpty([get(0), objectAs(d.record), { op: "call", funcIdx: expand }, { op: "drop" }]),
        ]),
        ...retire.body,
      ],
    };
  }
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
  for (const listed of ["keys", "values"] as const) {
    const i = source.ownElements[listed];
    if (i === undefined) continue;
    const fn = functions[i]!,
      sig = table[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return old;
    functions[i] = listRecordFields(fn, sig, d, listed);
  }
  for (const i of slots.recordsOnly ? [source.copy, source.copyFour] : []) {
    if (i === undefined) continue;
    const fn = functions[i]!,
      sig = table[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return old;
    functions[i] = leaveRecord(fn, sig, d);
  }
  const sites = specializeRecordAllocations(
    mod,
    slots,
    source,
    getter,
    fused,
    functions,
    { ...creator, body: allocate(0) },
    children,
  );
  if (!sites || (source.fresh === undefined && !sites.layouts.some((keys) => keys.length >= MIN_KNOWN_FIELDS)))
    return old;
  specializeConstructors(mod, d, getter, types, functions, sites, cache, numbers?.boxNumber);
  // Match intrinsics against the table including newly appended constructor helpers.
  const module = { ...mod, types, functions, globals };
  for (const i of sites.readers) {
    const fn = functions[i]!;
    const sig = table[fn.typeIdx]?.definition;
    if (sig?.kind === "func")
      functions[i] = groupRecordReads(fn, sig.params.length, module, d, fused, sites.layouts, children, numbers);
  }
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
    compactFields: { layout: d, absent, unique: retireBeforeFlags ? unique : undefined },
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
        prediction,
      );
      return specializeSingleRecordWrites(appended, d, source.set, prediction.initialPosition, children);
    },
    specializeReads: (complete, publish) =>
      specializeSingleRecordReads(complete, d, fused, prediction, children, (target, position) => {
        slotReaders.set(target, position);
        publish?.(target);
      }),
    inlineSites: (complete) =>
      inlineCompactRecordSites(
        complete,
        d,
        { get: getter, normalize: access.normalize, fused },
        slotReaders,
        sites.factory,
        allocate,
        children,
      ),
  };
}
