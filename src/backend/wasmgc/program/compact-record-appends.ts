// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  globalGet,
  objectAs,
  recordGet,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { DISTINCT_RECORD_INITIALIZER, FRESH_RECORD_VALUES } from "../../../shared/contracts/ordinary-record-layout.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { rewriteChildren, walkInstructionMultiplicity, withBody } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { callersOf, rowsOf, seek, siteAt, type Sought } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { installRecordShape, publishRecordLength } from "./compact-record-access.js";
import type { ParentAbsence } from "./compact-record-parents.js";
import type { compactReadPositions } from "./compact-record-reads.js";
import { LOOKUP_ONLY_ORDINAL } from "./compact-record-shapes.js";
import { lastInline, RECORD_WIDTH, shapeKey, storeValue, type RecordLayout } from "./compact-record-storage.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { guardRecord } from "./record-table-reads.js";
import { observeLiteralWrite, receiverPrologue } from "./receiver-helper-sites.js";

const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const zero: NeutralInstr = { op: "i32.eqz" };
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const rebindMiss: NeutralInstr = { op: "br_if", depth: 1 };
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });

const initialWidth = FRESH_RECORD_VALUES[DISTINCT_RECORD_INITIALIZER].length;
const maxCachedEdges = 192;

function appendBody(
  original: number,
  signature: number,
  d: RecordLayout,
  absent: number,
  ordinal: number,
  cache: number,
  cacheType: number,
  parents: ParentAbsence | undefined,
): WasmFunction<NeutralInstr> {
  // Original (base, key, value, receiver), then (literal key, cache slot).
  const literals = 4;
  const slot = 5;
  const owner = 6;
  const parent = 7;
  const next = 8;
  const scratch = 9;
  const prepareHash: NeutralInstr[] = [
    get(literals),
    recordGet(d.hashedString, HASHED_STRING_HASH_FIELD),
    set(scratch),
  ];
  const requireAbsence: NeutralInstr[] = [get(owner), get(literals), get(scratch), call(absent), zero];
  // Positive positions require a nonempty prefix. On a structural
  // change this layout materializes the record and installs the keyless
  // left shape before any flag update. Exclude it on refill. A warm
  // edge already proves the exact nonempty prefix by parent identity.
  const protectedPrefix = ordinal > 0 && !!d.retireBeforeFlags;
  const bind = (decline: NeutralInstr): NeutralInstr[] => [
    ...(protectedPrefix ? [get(parent), globalGet(d.leftShape), { op: "object.same" } as const, decline] : []),
    get(parent),
    { op: "object.non_null" },
    get(literals),
    n(LOOKUP_ONLY_ORDINAL),
    get(scratch),
    call(d.transition),
    tee(next),
    { op: "object.is_null" },
    decline,
    get(next),
    shapeKey(d, ordinal),
    get(literals),
    { op: "object.same" },
    zero,
    decline,
  ];
  const publish: NeutralInstr[] = [globalGet(cache), get(slot), get(next), { op: "sequence.set", type: cacheType }];
  return {
    name: "__append_compact_record_" + ordinal,
    typeIdx: signature,
    exported: false,
    locals: [
      { name: "owner", type: nullableRef(d.record) },
      { name: "parent", type: nullableRef(d.shape) },
      { name: "next", type: nullableRef(d.shape) },
      { name: "hash", type: i32 },
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          ...guardRecord(d, 0, owner, !protectedPrefix),
          get(owner),
          recordGet(d.object, OBJECT_FIELD.count),
          n(ordinal),
          { op: "i32.ne" },
          miss,
          get(1),
          { op: "object.is", type: d.hashedString },
          zero,
          miss,
          get(1),
          objectAs(d.hashedString),
          get(literals),
          { op: "object.same" },
          zero,
          miss,
          ...(parents ? [] : prepareHash),
          get(owner),
          recordGet(d.record, d.offset),
          set(parent),
          globalGet(cache),
          get(slot),
          { op: "sequence.get", type: cacheType },
          tee(next),
          { op: "object.is_null" },
          {
            op: "if",
            blockType: { kind: "val", type: i32 },
            then: [n(1)],
            else: [
              get(next),
              recordGet(d.shape, 0),
              get(parent),
              { op: "object.same" },
              get(next),
              recordGet(d.shape, 1),
              get(literals),
              { op: "object.same" },
              { op: "i32.and" },
              zero,
            ],
          },
          // A parent-aware table contains only fully proven edges. Never
          // publish an own transition before checking inherited descriptors.
          ...(parents
            ? [
                ...parents.appendProven(owner),
                zero,
                { op: "i32.or" } as const,
                ifEmpty([
                  ...prepareHash,
                  ...bind(rebindMiss),
                  ...requireAbsence,
                  rebindMiss,
                  ...parents.rememberAppend(owner, publish),
                ]),
              ]
            : [ifEmpty([...bind(rebindMiss), ...publish]), ...requireAbsence, miss]),
          ...storeValue(d, owner, ordinal, 2, "append"),
          ...installRecordShape(d, owner, next),
          ...publishRecordLength(d, owner, ordinal + 1),
        ],
      },
      get(0),
      get(1),
      get(2),
      get(3),
      call(original),
    ],
  };
}

// Shared arrays can be encoded at many physical sites. Charge only a single
// copy of each fast path by leaving those buffers with the shared helper.
function sharedBodies(body: NeutralInstr[]) {
  const visits = walkInstructionMultiplicity([body]);
  return (ops: NeutralInstr[]) => visits.get(ops) !== 1;
}

// The private cache assigns a slot to one (ordinal, immutable literal) pair.
// Only appendBody installs an edge after checking its key and position. Its
// immutable parent identifies the exact prefix length. At positive ordinals
// it is nonempty, so it cannot match the keyless shape that materialization
// installs before publishing a property table. Prototype absence is separate.
// No effect runs between the checks and the store. A miss publishes nothing.
function inlineAppend(
  d: RecordLayout,
  parents: ParentAbsence,
  cache: number,
  cacheType: number,
  slot: number,
  ordinal: number,
  owner: number,
  base: number,
  key: NeutralInstr,
  value: number,
  fallback: NeutralInstr[],
): NeutralInstr {
  const next = owner + 1;
  const hit: NeutralInstr[] = [
    // Every assignment to this non-parameter local loads the same immutable
    // literal. A path bypassing all assignments still holds the null default.
    ...(key.op === "local.get" ? [key, { op: "object.is_null" } as const, miss] : []),
    ...guardRecord(d, base, owner, false),
    globalGet(cache),
    n(slot),
    { op: "sequence.get", type: cacheType },
    tee(next),
    { op: "object.is_null" },
    miss,
    get(next),
    recordGet(d.shape, 0),
    get(owner),
    recordGet(d.record, d.offset),
    { op: "object.same" },
    zero,
    miss,
    ...parents.appendProven(owner),
    zero,
    miss,
    ...storeValue(d, owner, ordinal, value, "append"),
    ...installRecordShape(d, owner, next),
    ...publishRecordLength(d, owner, ordinal + 1, [n(1), { op: "br", depth: 1 }]),
  ];
  return {
    op: "block",
    blockType: { kind: "val", type: i32 },
    body: [{ op: "block", blockType: empty, body: hit }, ...fallback],
  };
}

// A compact record is an ordinary carrier. Try the entire append before
// asking that broader question. Only the original cold arm moves two
// labels deeper, so admit straight-line operations there. The success
// continuation keeps exactly its old depth and the original i32 result,
// including a failed strict Set. No receiver or value is re-evaluated.
function beforeCarrierCheck(
  branch: Extract<NeutralInstr, { op: "if" }>,
  receiver: number,
  out: NeutralInstr[],
  ordinary: number,
  match: ReturnType<typeof directCallMatcher>,
): boolean {
  const base = out.at(-2),
    guard = out.at(-1),
    append = branch.then[0];
  if (
    base?.op !== "local.get" ||
    base.index !== receiver ||
    !match(guard, ordinary) ||
    append?.op !== "block" ||
    branch.blockType.kind !== "val" ||
    !branch.else?.every(
      (op) => op.op === "local.get" || op.op === "local.set" || op.op === "global.get" || op.op === "call",
    )
  )
    return false;
  const [hit, ...fallback] = append.body;
  if (hit?.op !== "block") return false;
  out.splice(-2, 2, {
    op: "block",
    blockType: branch.blockType,
    body: [
      {
        ...append,
        body: [hit, base, guard, zero, ifEmpty([...branch.else, { op: "br", depth: 2 }]), ...fallback],
      },
      ...branch.then.slice(1),
    ],
  });
  return true;
}

type Site = { ops: NeutralInstr[]; at: number; key: number };
function appendSites(
  mod: PhysicalModuleStorage<NeutralInstr>,
  fn: WasmFunction<NeutralInstr>,
  d: RecordLayout,
  setter: number,
  arity: number,
  sought: Sought,
) {
  const match = directCallMatcher(mod);
  const defs = new Map<number, NeutralInstr | undefined>();
  const literalKeys = new Map<number, number | undefined>();
  const possible: (Site & { base: number })[] = [];
  for (const row of rowsOf(fn.body, sought)) {
    const { ops, i, op } = siteAt(row);
    if (op.op === "local.set" || op.op === "local.tee") {
      const operand = ops[i - 1];
      defs.set(op.index, defs.has(op.index) ? undefined : operand);
      observeLiteralWrite(literalKeys, op.index, operand);
    }
    if (!match(op, setter) || i < 4) continue;
    const [base, key, value, receiver] = ops.slice(i - 4, i);
    if (
      base?.op !== "local.get" ||
      receiver?.op !== "local.get" ||
      base.index !== receiver.index ||
      (value?.op !== "local.get" && value?.op !== "global.get" && value?.op !== "object.null") ||
      (key?.op !== "global.get" && key?.op !== "local.get")
    )
      continue;
    possible.push({ ops, at: i, key: key.op === "global.get" ? key.index : -1, base: base.index });
  }

  // One syntactic assignment is a selection hint, never a proof that a
  // particular runtime object or key reaches a write.
  const producer = (id: number, seen = new Set<number>()): number | undefined => {
    if (seen.has(id)) return;
    seen.add(id);
    const op = defs.get(id);
    if (op?.op === "local.get") return producer(op.index, seen);
    return isCallResult(op, seen) ? id : undefined;
  };
  // Inlining turns a call that chooses between factories into an `if` with a call in each arm.
  const isCallResult = (op: NeutralInstr | undefined, seen: Set<number>): boolean =>
    op?.op === "call" ||
    (op?.op === "local.get" && producer(op.index, seen) !== undefined) ||
    (op?.op === "if" && isCallResult(op.then.at(-1), seen) && isCallResult(op.else?.at(-1), seen));
  const writes = new Map<number, { parameter: boolean; members: Site[] }>();
  for (const site of possible) {
    // A caller can allocate a record and pass it to a separate initializer.
    // An unassigned parameter is only a prediction source. Append still
    // verifies the concrete receiver, key, shape, prototype and ordinal.
    const parameter = site.base < arity && !defs.has(site.base);
    const origin = parameter ? site.base : producer(site.base);
    if (origin === undefined) continue;
    const operand = site.ops[site.at - 3]!;
    const key = operand.op === "local.get" ? literalKeys.get(operand.index) : site.key;
    if (key === undefined || !literalPropertyKey(mod.globals[key], d.hashedString)) continue;
    const group = writes.get(origin) ?? { parameter, members: [] };
    group.members.push({ ...site, key });
    writes.set(origin, group);
  }
  return writes;
}

/** Use the constructor group's width and the order of its distinct writes as
 * cost predictions. The live count and exact existing edge prove the append. */
export function specializeCompactRecordAppends<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: RecordLayout,
  setter: number,
  absent: number,
  constructorLayouts: ReadonlyMap<number, readonly number[]>,
  parents: ParentAbsence | undefined,
  prediction?: Pick<ReturnType<typeof compactReadPositions>, "initialPosition" | "observeAppend" | "incoming">,
): M {
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = types[mod.functions[setter]!.typeIdx]?.definition;
  if (
    signature?.kind !== "func" ||
    signature.params.length !== 4 ||
    signature.params.some((p) => p.kind !== "anyref") ||
    signature.results.length !== 1 ||
    signature.results[0]?.kind !== "i32"
  )
    return mod;
  const reserved = parents?.append;
  if (parents && !reserved) return mod;
  const cache = reserved?.cache ?? mod.globals.length;
  const cacheType = reserved?.type ?? types.length;
  const helperType = types.length + (reserved ? 0 : 1);
  const helpers = new Map<number, number>();
  const cacheSlots = new Map<string, number>();
  const functions = [...mod.functions];
  const prologue = receiverPrologue(mod, d, types);
  const appends = callersOf(mod, [setter]);
  const appendsAndLocals = seek(["local.set", "local.tee"], mod, { calls: [setter] });
  const predicted = mod.functions.map((fn, index) => {
    const sites: (Site & { ordinal: number; grouped: boolean; inline: boolean; parameter: boolean; edge: string })[] =
      [];
    if (!appends(fn.body)) return sites;
    const constructorLayout = constructorLayouts.get(index);
    const receiver = constructorLayout && prologue?.(fn)?.index;
    const sig = types[fn.typeIdx]?.definition;
    const arity = parents && sig?.kind === "func" ? sig.params.length : 0;
    for (const [origin, { parameter, members }] of appendSites(mod, fn, d, setter, arity, appendsAndLocals)) {
      // The selected constructor starts with an empty compact receiver when
      // allocation succeeds. Empty prefixes still require the full helper.
      const own = origin === receiver ? constructorLayout : undefined;
      // Preserve the replacement pass's claim on keys with an existing
      // inline slot. Replacements do not extend the predicted prefix.
      const writes = parameter
        ? members.filter(({ key }) => (prediction?.initialPosition(key) ?? lastInline) >= lastInline)
        : members;
      const keys = [...new Set(writes.map(({ key }) => key))];
      const grouped = keys.length > 1;
      if (!parameter && !own && !grouped && keys[0] !== undefined)
        prediction?.observeAppend(keys[0], initialWidth, false);
      for (const site of writes) {
        const position = keys.indexOf(site.key);
        const ordinal = own ? own.indexOf(site.key) : initialWidth + position;
        if (ordinal >= 0 && ordinal < RECORD_WIDTH)
          sites.push({
            ...site,
            ordinal,
            grouped,
            parameter,
            // Equal final names can follow different prefixes. Avoid
            // evicting each other's edges where the preceding key differs.
            edge: [parameter ? "argument" : "local", ordinal, site.key, keys[position - 1]].join("/"),
            inline: !parameter && !own && keys.length >= 3 && ordinal > 0 && ordinal <= lastInline,
          });
      }
    }
    return sites;
  });
  // Keep the bounded cache available first to grouped local writes,
  // then to single writes. Incoming records consume only spare capacity.
  for (const kind of ["group", "single", "parameter"]) {
    for (const sites of predicted) {
      for (const { ordinal, edge: id, grouped, parameter } of sites) {
        if ((parameter ? "parameter" : grouped ? "group" : "single") !== kind || cacheSlots.size === maxCachedEdges)
          continue;
        if (cacheSlots.has(id)) continue;
        cacheSlots.set(id, cacheSlots.size);
        if (!helpers.has(ordinal))
          helpers.set(
            ordinal,
            functions.push(appendBody(setter, helperType, d, absent, ordinal, cache, cacheType, parents)) - 1,
          );
      }
    }
  }
  const match = directCallMatcher(mod);
  const candidate = d.records?.construction?.isOrdinary;
  const body = candidate === undefined ? undefined : mod.functions[candidate]?.body;
  const ordinary =
    body?.length === 2 &&
    body[0]?.op === "local.get" &&
    body[0].index === 0 &&
    body[1]?.op === "object.is" &&
    body[1].type === d.object
      ? candidate
      : undefined;
  let budget = 128;
  for (const [index, candidates] of predicted.entries()) {
    const sites = new Map<
      NeutralInstr[],
      Map<number, { key: number; slot: number; helper: number; inlineOrdinal?: number }>
    >();
    for (const { ops, at, key, ordinal, grouped, inline, parameter, edge } of candidates) {
      const slot = cacheSlots.get(edge);
      const helper = helpers.get(ordinal);
      if (slot === undefined || helper === undefined || forcesMiss()) continue;
      const positions = sites.get(ops) ?? new Map();
      positions.set(at, { key, slot, helper, inlineOrdinal: inline ? ordinal : undefined });
      sites.set(ops, positions);
      if (parameter) prediction?.incoming.set(slot, { helper, key });
      else if (grouped) prediction?.observeAppend(key, ordinal, true);
    }
    if (!sites.size) continue;
    const fn = mod.functions[index]!;
    const sig = types[fn.typeIdx]?.definition;
    const arity = sig?.kind === "func" ? sig.params.length : undefined;
    const owner = (arity ?? 0) + fn.locals.length;
    let shared: ReturnType<typeof sharedBodies> | undefined;
    let copies = 0;
    // Only the first four pure loads and Set can head a movable append.
    const fronts = new WeakMap<NeutralInstr[], number>();
    const visited = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const existing = visited.get(ops);
      if (existing) return existing;
      const out: NeutralInstr[] = [];
      visited.set(ops, out);
      const at = sites.get(ops);
      for (const [i, op] of ops.entries()) {
        const site = at?.get(i);
        if (!site) {
          const next = rewriteChildren(op, rewrite);
          if (ordinary !== undefined && op.op === "if" && next.op === "if" && out.at(-1) === ops[i - 1]) {
            const receiver = fronts.get(op.then);
            if (receiver !== undefined && beforeCarrierCheck(next, receiver, out, ordinary, match)) continue;
          }
          out.push(next);
          continue;
        }
        const slow = [globalGet(site.key), objectAs(d.hashedString), n(site.slot), call(site.helper)];
        const base = ops[i - 4],
          key = ops[i - 3],
          value = ops[i - 2];
        if (
          parents &&
          budget &&
          copies < 16 &&
          site.inlineOrdinal !== undefined &&
          arity !== undefined &&
          base?.op === "local.get" &&
          value?.op === "local.get" &&
          (key?.op === "global.get" || (key?.op === "local.get" && key.index >= arity)) &&
          !(shared ??= sharedBodies(fn.body))(ops)
        ) {
          if (i === 4) fronts.set(ops, base.index);
          const fallback = [...out.splice(-4), ...slow];
          out.push(
            inlineAppend(
              d,
              parents,
              cache,
              cacheType,
              site.slot,
              site.inlineOrdinal,
              owner,
              base.index,
              key,
              value.index,
              fallback,
            ),
          );
          budget--;
          copies++;
        } else out.push(...slow);
      }
      return out;
    };
    const updated = withBody(fn, rewrite(fn.body));
    functions[index] = copies
      ? {
          ...updated,
          locals: [
            ...fn.locals,
            { name: "appendOwner", type: nullableRef(d.record) },
            { name: "appendShape", type: nullableRef(d.shape) },
          ],
        }
      : updated;
  }
  if (!helpers.size) return mod;
  const globals = [...mod.globals];
  const declared = [...mod.types];
  if (!reserved)
    declared.push({ kind: "array", name: "$CompactAppendEdges", element: nullableRef(d.shape), mutable: true });
  globals[cache] = {
    name: "compactAppendEdges",
    type: { kind: "ref", typeIdx: cacheType },
    mutable: false,
    init: [n(cacheSlots.size), { op: "sequence.new_default", type: cacheType }],
  };
  declared.push({
    kind: "func",
    params: [...signature.params, nullableRef(d.hashedString), i32],
    results: signature.results,
  });
  return { ...mod, functions, types: declared, globals };
}
