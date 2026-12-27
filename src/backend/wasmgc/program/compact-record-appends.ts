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
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { callersOf, rowsOf, seek, siteAt, type Sought } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { installRecordShape, publishRecordLength } from "./compact-record-access.js";
import type { ParentAbsence } from "./compact-record-parents.js";
import { LOOKUP_ONLY_ORDINAL } from "./compact-record-shapes.js";
import { RECORD_WIDTH, shapeKey, storeValue, type RecordLayout } from "./compact-record-storage.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { guardLiveRecord } from "./record-table-reads.js";
import { receiverPrologue } from "./receiver-helper-sites.js";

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
  const rebind = 10;
  const prepareHash: NeutralInstr[] = [
    get(literals),
    recordGet(d.hashedString, HASHED_STRING_HASH_FIELD),
    set(scratch),
  ];
  const requireAbsence: NeutralInstr[] = [get(owner), get(literals), get(scratch), call(absent), zero];
  const bind = (decline: NeutralInstr): NeutralInstr[] => [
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
    globalGet(cache),
    get(slot),
    get(next),
    { op: "sequence.set", type: cacheType },
  ];
  return {
    name: "__append_compact_record_" + ordinal,
    typeIdx: signature,
    exported: false,
    locals: [
      { name: "owner", type: nullableRef(d.record) },
      { name: "parent", type: nullableRef(d.shape) },
      { name: "next", type: nullableRef(d.shape) },
      { name: "hashOrGeneration", type: i32 },
      ...(parents ? [{ name: "rebindShape", type: i32 }] : []),
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          ...guardLiveRecord(d, 0, owner),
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
          // A cached own edge authorizes the write only with a current
          // inherited-absence witness for its exact added key and prototype.
          ...(parents
            ? [
                tee(rebind),
                {
                  op: "if",
                  blockType: { kind: "val", type: i32 },
                  then: [n(1)],
                  else: [...parents.appendProven(owner, next, scratch), zero],
                } satisfies NeutralInstr,
                ifEmpty([
                  ...prepareHash,
                  get(rebind),
                  ifEmpty(bind({ op: "br_if", depth: 2 })),
                  ...requireAbsence,
                  rebindMiss,
                  ...parents.rememberAppend(owner, next),
                ]),
              ]
            : [ifEmpty(bind(rebindMiss)), ...requireAbsence, miss]),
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

type Site = { ops: NeutralInstr[]; at: number; key: number };
function appendSites(
  mod: PhysicalModuleStorage<NeutralInstr>,
  fn: WasmFunction<NeutralInstr>,
  d: RecordLayout,
  setter: number,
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
      const key = operand?.op === "global.get" ? operand.index : undefined;
      // Reusing the same literal in several definitions predicts the same
      // key. The emitted guard still compares the evaluated operand.
      const agrees = !literalKeys.has(op.index) || literalKeys.get(op.index) === key;
      literalKeys.set(op.index, agrees ? key : undefined);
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
  const writes = new Map<number, Site[]>();
  for (const site of possible) {
    const origin = producer(site.base);
    if (origin === undefined) continue;
    const operand = site.ops[site.at - 3]!;
    const key = operand.op === "local.get" ? literalKeys.get(operand.index) : site.key;
    if (key === undefined || !literalPropertyKey(mod.globals[key], d.hashedString)) continue;
    const members = writes.get(origin) ?? [];
    members.push({ ...site, key });
    writes.set(origin, members);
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
  onOrdinal?: (key: number, ordinal: number, grouped: boolean) => void,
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
  const cache = mod.globals.length;
  const cacheType = types.length;
  const helperType = cacheType + 1;
  const helpers = new Map<number, number>();
  const cacheSlots = new Map<string, number>();
  const functions = [...mod.functions];
  const prologue = receiverPrologue(mod, d, types);
  const appends = callersOf(mod, [setter]);
  const appendsAndLocals = seek(["local.set", "local.tee"], mod, { calls: [setter] });
  const predicted = mod.functions.map((fn, index) => {
    const sites: (Site & { ordinal: number; grouped: boolean })[] = [];
    if (!appends(fn.body)) return sites;
    const constructorLayout = constructorLayouts.get(index);
    const receiver = constructorLayout && prologue?.(fn)?.index;
    for (const [origin, members] of appendSites(mod, fn, d, setter, appendsAndLocals)) {
      // The selected constructor starts with an empty compact receiver when
      // allocation succeeds. Keep the live count and shape checks at each write.
      const own = origin === receiver ? constructorLayout : undefined;
      const keys = [...new Set(members.map(({ key }) => key))];
      const grouped = keys.length > 1;
      if (!own && !grouped && keys[0] !== undefined) onOrdinal?.(keys[0], initialWidth, false);
      for (const site of members) {
        const ordinal = own ? own.indexOf(site.key) : initialWidth + keys.indexOf(site.key);
        if (ordinal >= 0 && ordinal < RECORD_WIDTH) sites.push({ ...site, ordinal, grouped });
      }
    }
    return sites;
  });
  const edge = (ordinal: number, key: number) => ordinal + "/" + key;
  // Reserve group edges first so new single-site predictions cannot displace
  // any existing group from the bounded transition cache.
  for (const grouped of [true, false]) {
    for (const sites of predicted) {
      for (const { ordinal, key, grouped: fromGroup } of sites) {
        if (fromGroup !== grouped || cacheSlots.size === maxCachedEdges) continue;
        const id = edge(ordinal, key);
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
  for (const [index, candidates] of predicted.entries()) {
    const sites = new Map<NeutralInstr[], Map<number, { key: number; slot: number; helper: number }>>();
    for (const { ops, at, key, ordinal, grouped } of candidates) {
      const slot = cacheSlots.get(edge(ordinal, key));
      const helper = helpers.get(ordinal);
      if (slot === undefined || helper === undefined || forcesMiss()) continue;
      const positions = sites.get(ops) ?? new Map();
      positions.set(at, { key, slot, helper });
      sites.set(ops, positions);
      if (grouped) onOrdinal?.(key, ordinal, true);
    }
    if (!sites.size) continue;
    const fn = mod.functions[index]!;
    const visited = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const existing = visited.get(ops);
      if (existing) return existing;
      const out: NeutralInstr[] = [];
      visited.set(ops, out);
      const at = sites.get(ops);
      for (const [i, op] of ops.entries()) {
        const site = at?.get(i);
        if (site) out.push(globalGet(site.key), objectAs(d.hashedString), n(site.slot), call(site.helper));
        else out.push(rewriteChildren(op, rewrite));
      }
      return out;
    };
    functions[index] = withBody(fn, rewrite(fn.body));
  }
  if (!helpers.size) return mod;
  return {
    ...mod,
    functions,
    types: [
      ...mod.types,
      { kind: "array", name: "$CompactAppendEdges", element: nullableRef(d.shape), mutable: true },
      { kind: "func", params: [...signature.params, nullableRef(d.hashedString), i32], results: signature.results },
    ],
    globals: [
      ...mod.globals,
      {
        name: "compactAppendEdges",
        type: { kind: "ref", typeIdx: cacheType },
        mutable: false,
        init: [n(cacheSlots.size), { op: "sequence.new_default", type: cacheType }],
      },
    ],
  };
}
