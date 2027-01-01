// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  localGet as get,
  localSet as set,
  localTee as tee,
  localSlotTable,
  i32Const as n,
  ifEmpty,
  miss,
  eqz,
  nullableRef,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { maskOwnDataEntryFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { buildObjectHintedIndex, buildExactObjectKeyMatch } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { rewriteChildren, walkChildren, walkInstructionMultiplicity } from "../../../wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT, SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import { callersOf } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { extendOwnDataRow } from "../startup/own-data-rows.js";
import { boundRead } from "./receiver-written-values.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { readCompactPredicate, type CompactFields } from "./compact-record-access.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const ret: NeutralInstr = { op: "return" };
type FieldTest = NonNullable<NativeReceiverSlots["fieldTest"]>;

export function checkedMap(
  { object, state }: NativeReceiverSlots,
  value: number,
  map: number,
  ordinaryOnly = false,
  realmChecked = false,
  decline: NeutralInstr = miss,
  missingMap: NeutralInstr[] = [decline],
): NeutralInstr[] {
  const flagMask: NeutralInstr[] = ordinaryOnly ? [] : [n(BUILTIN_IDENTITY_ONLY_FLAG), { op: "i32.and" }];
  return [
    get(value),
    { op: "object.is", type: object },
    eqz,
    decline,
    ...(realmChecked
      ? []
      : ([
          { op: "global.get", index: state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          decline,
        ] satisfies NeutralInstr[])),
    get(value),
    { op: "object.as", type: object },
    recordGet(object, OBJECT_FIELD.flags),
    ...flagMask,
    decline,
    // A lazy record has no ordinary map until materialization.
    get(value),
    { op: "object.as", type: object },
    recordGet(object, OBJECT_FIELD.props),
    tee(map),
    { op: "object.is_null" },
    ...missingMap,
  ];
}

/** Leave on an empty bucket, otherwise report whether this is a collision.
 * The proof must cover this index on this map. A matching cell still needs the caller's descriptor checks. */
export function propertyCollision(
  { propMap, propEntry }: NativeReceiverSlots,
  at: { map: number; cell: number },
  key: number,
  decline: NeutralInstr,
  index: NeutralInstr[],
  proof: { maskedIndex: true } | { inBounds: true },
): NeutralInstr[] {
  return [
    get(at.map),
    ...index,
    { op: "sequence.get", type: propMap, ...proof },
    tee(at.cell),
    { op: "object.is_null" },
    decline,
    ...buildExactObjectKeyMatch(propEntry, at.cell, key),
    eqz,
  ];
}

/** Leave unless the slot contains this exact key. */
export function hintedPropertyCell(
  slots: NativeReceiverSlots,
  at: { map: number; cell: number },
  key: number,
  decline: NeutralInstr = miss,
): NeutralInstr[] {
  const index = buildObjectHintedIndex(slots.hashedString, key, [
    get(at.map),
    { op: "sequence.length" },
    n(1),
    { op: "i32.sub" },
  ]);
  return [...propertyCollision(slots, at, key, decline, index, { maskedIndex: true }), decline];
}

export function liveField(
  s: NativeReceiverSlots,
  at: { map: number; cell: number },
  key: number,
  decline: NeutralInstr = miss,
): NeutralInstr[] {
  const { propEntry } = s;
  return [
    ...hintedPropertyCell(s, at, key, decline),
    ...maskOwnDataEntryFlags(propEntry, at.cell),
    decline,
    get(at.cell),
    recordGet(propEntry, PROP_ENTRY_FIELD.value),
  ];
}

/** Emit inside an empty block. Only null and boxed false fall through.
 * The caller verified each literal key. No JS can run between the probes,
 * so the map stays live even as the scratch value is reused for each field. */
export function emitFalseFieldTests(
  slots: NativeReceiverSlots,
  test: FieldTest,
  at: { value: number; map: number; cell: number; key: number },
  keys: readonly number[],
  source?: { distinctFrom: number } | { guard: NeutralInstr[]; read: (key: number) => NeutralInstr[] },
): NeutralInstr[] {
  const checkedOrdinary = source && "distinctFrom" in source ? source : undefined;
  const nested = source && "guard" in source ? source : undefined;
  const out = nested?.guard ?? checkedMap(slots, at.value, at.map, !!checkedOrdinary, !!checkedOrdinary);
  if (checkedOrdinary)
    out.push(
      get(at.value),
      { op: "object.as", type: slots.object },
      get(checkedOrdinary.distinctFrom),
      { op: "object.same" },
      miss,
    );
  const nestedMiss: NeutralInstr = { op: "br_if", depth: 1 };
  const boxedFalse: NeutralInstr[] =
    test.falseGlobal === undefined
      ? [
          get(at.value),
          { op: "object.is", type: test.boolean },
          eqz,
          nestedMiss,
          get(at.value),
          { op: "object.as", type: test.boolean },
          recordGet(test.boolean, 0),
        ]
      : [
          get(at.value),
          { op: "object.is", type: COMPARABLE_OBJECT },
          eqz,
          nestedMiss,
          get(at.value),
          { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
          { op: "global.get", index: test.falseGlobal },
          { op: "object.same" },
          eqz,
        ];
  for (const index of keys) {
    if (nested) out.push(...nested.read(index));
    else
      out.push(
        { op: "global.get", index },
        { op: "object.as", type: slots.hashedString },
        set(at.key),
        ...liveField(slots, at, at.key),
      );
    out.push(tee(at.value), { op: "object.is_null" }, eqz, ifEmpty([...boxedFalse, nestedMiss]));
  }
  return out;
}

function immutableUndefined(mod: PhysicalModuleStorage<NeutralInstr>, slots: NativeReceiverSlots) {
  const index = slots.records?.undefinedGlobal;
  const undef = index === undefined ? undefined : mod.globals[index];
  return undef?.mutable === false && undef.init.at(-1)?.op === "record.new" ? index : undefined;
}

function fieldTruth(
  test: FieldTest,
  value: number,
  undefinedGlobal: number | undefined,
  done: (depth: number) => NeutralInstr,
): NeutralInstr[] {
  // Only the realm's immutable singleton is known false by identity. A
  // foreign anyref need not be comparable, so guard the cast before object.same.
  const undefinedHit: NeutralInstr[] =
    undefinedGlobal === undefined
      ? []
      : [
          get(value),
          { op: "object.is", type: COMPARABLE_OBJECT },
          ifEmpty([
            get(value),
            { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
            { op: "global.get", index: undefinedGlobal },
            { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
            { op: "object.same" },
            ifEmpty([n(0), done(2)]),
          ]),
        ];
  return [
    tee(value),
    { op: "object.is", type: test.boolean },
    ifEmpty([get(value), { op: "object.as", type: test.boolean }, recordGet(test.boolean, 0), done(1)]),
    get(value),
    { op: "object.is_null" },
    ifEmpty([n(0), done(1)]),
    ...undefinedHit,
    get(value),
    { op: "call", funcIdx: test.truth },
    done(0),
  ];
}

/** Only exact live own data can bypass the original Get. No observable code runs
 * before a miss. A hit returns the live value or its current truth value. */
function reader(
  s: NativeReceiverSlots,
  test: FieldTest | undefined,
  fused: number,
  typeIdx: number,
  compact: CompactFields | undefined,
  undefinedGlobal: number | undefined,
): WasmFunction<NeutralInstr> {
  const { propMap, propEntry } = s;
  const { at, locals } = localSlotTable(3, {
    map: { name: "map", type: nullableRef(propMap) },
    cell: { name: "cell", type: nullableRef(propEntry) },
  });
  const value = 3 + locals.length;
  if (test) locals.push({ name: "value", type: anyref });
  let read: NeutralInstr[] = [...checkedMap(s, 0, at.map), ...liveField(s, at, 1)];
  if (test && compact) {
    const d = compact.layout;
    const owner = 3 + locals.length;
    const length = owner + 1,
      keyHash = owner + 2;
    locals.push(
      { name: "record", type: nullableRef(d.record) },
      { name: "length", type: i32 },
      { name: "keyHash", type: i32 },
    );
    const slow: NeutralInstr = { op: "br_if", depth: 1 };
    const compactSlow: NeutralInstr = { op: "br_if", depth: 2 };
    const missingMap = ifEmpty([
      // The preceding prefix already checked the ordinary base and realm.
      get(0),
      { op: "object.is", type: d.record },
      eqz,
      compactSlow,
      get(0),
      { op: "object.as", type: d.record },
      tee(owner),
      recordGet(s.object, OBJECT_FIELD.flags),
      compactSlow,
      get(1),
      { op: "object.is_null" },
      compactSlow,
      ...readCompactPredicate(compact, owner, 1, length, keyHash, 2),
      n(0),
      ret,
    ]);
    read = [
      {
        op: "block",
        blockType: { kind: "val", type: anyref },
        body: [...checkedMap(s, 0, at.map, false, false, slow, [missingMap]), ...liveField(s, at, 1, slow)],
      },
    ];
  }
  const convert: NeutralInstr[] = test ? [{ op: "call", funcIdx: test.truth }] : [];
  const convertHit: NeutralInstr[] = test ? fieldTruth(test, value, undefinedGlobal, () => ret) : [ret];
  return {
    name: test ? "__test_literal_field" : "__read_literal_field",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [...read, ...convertHit],
      },
      get(0),
      get(1),
      get(2),
      { op: "call", funcIdx: fused },
      ...convert,
    ],
  };
}

/** Preserve every store and later use of the original JS value. The consumer
 * selects a smaller reader but does not establish a type for the payload. */
function savedConsumer(
  ops: NeutralInstr[],
  i: number,
  valueTest: (op: NeutralInstr | undefined) => boolean,
  undefinedTest: (op: NeutralInstr | undefined) => boolean,
): boolean {
  const save = ops[i];
  const set = save?.op === "local.tee" ? i + 1 : i;
  const store = ops[set],
    read = ops[set + 1],
    use = ops[set + 2];
  if (
    store?.op !== "local.set" ||
    read?.op !== "local.get" ||
    (read.index !== store.index && !(save?.op === "local.tee" && read.index === save.index))
  )
    return false;
  if (valueTest(use)) return true;
  const alias = ops[set + 4];
  return (
    use?.op === "local.tee" &&
    undefinedTest(ops[set + 3]) &&
    alias?.op === "local.get" &&
    alias.index === use.index &&
    ops[set + 5]?.op === "object.is_null" &&
    ops[set + 6]?.op === "i32.or"
  );
}

// The immediately preceding set dominates its get on every iteration.
function repeatedReads(body: NeutralInstr[]) {
  const seen = new Set<number>();
  const repeated = new Set<number>();
  walkInstructionMultiplicity([body], (op) => {
    if (op.op !== "local.get") return;
    if (seen.has(op.index)) repeated.add(op.index);
    seen.add(op.index);
  });
  return repeated;
}

export function fuseFieldTests<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  test: FieldTest,
  fused: number,
  children: (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr,
  compact: CompactFields | undefined,
  publish?: (target: number, truth: boolean) => void,
): M {
  const extra: WasmFunction<NeutralInstr>[] = [];
  const signatures: FuncTypeDef[] = [];
  let sig: number | undefined, predicate: number | undefined, value: number | undefined;
  const undefinedGlobal = immutableUndefined(mod, slots);
  const add = (convert: boolean) => {
    sig ??= indexPhysicalTypes(mod.types).entries.length;
    const target = mod.functions.length + extra.length;
    extra.push(reader(slots, convert ? test : undefined, fused, sig + signatures.length, compact, undefinedGlobal));
    signatures.push({
      kind: "func",
      params: [anyref, nullableRef(slots.hashedString), i32],
      results: [convert ? i32 : anyref],
    });
    publish?.(target, convert);
    return target;
  };
  const match = directCallMatcher(mod);
  const truth = (op: NeutralInstr | undefined) => match(op, test.truth);
  const undefinedTest = (op: NeutralInstr | undefined) =>
    test.undefinedTest !== undefined && match(op, test.undefinedTest);
  const valueTest = (op: NeutralInstr | undefined) =>
    truth(op) ||
    undefinedTest(op) ||
    op?.op === "object.is_null" ||
    (op?.op === "object.is" && op.type === SMALL_INTEGER) ||
    (test.isNumber !== undefined && match(op, test.isNumber));
  const readsFields = callersOf(mod, [fused]);
  const functions = mod.functions.map((fn) => {
    if (!readsFields(fn.body)) return fn;
    let changed = false;
    let repeated: Set<number> | undefined;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const cached = memo.get(ops);
      if (cached) return cached;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        if (
          op.op === "global.get" &&
          ops[i + 1]?.op === "i32.const" &&
          match(ops[i + 2], fused) &&
          literalPropertyKey(mod.globals[op.index], slots.hashedString)
        ) {
          const store = ops[i + 3],
            read = ops[i + 4];
          const throughLocal =
            store?.op === "local.set" &&
            read?.op === "local.get" &&
            read.index === store.index &&
            truth(ops[i + 5]) &&
            !(repeated ??= repeatedReads(fn.body)).has(store.index);
          const consume = throughLocal || truth(store);
          if (
            (consume || valueTest(ops[i + 3]) || savedConsumer(ops, i + 3, valueTest, undefinedTest)) &&
            (!consume || !compact?.unique || compact.unique.has(op.index)) &&
            !forcesMiss()
          ) {
            const target = consume ? (predicate ??= add(true)) : (value ??= add(false));
            out.push(op, { op: "object.as", type: slots.hashedString }, ops[i + 1]!, { op: "call", funcIdx: target });
            i += throughLocal ? 5 : consume ? 3 : 2;
            changed = true;
            continue;
          }
        }
        out.push(children(op, rewrite));
      }
      return out;
    };
    const body = rewrite(fn.body);
    return changed ? { ...fn, body } : fn;
  });
  if (!extra.length) return mod;
  functions.push(...extra);
  return { ...mod, functions, types: [...mod.types, ...signatures] };
}

// A forwarded value replaces the rooted read only on its proven hit edge.
// This matcher chooses the root for budgeting. The whole value expression
// still executes as emitted, including the original read on a miss.
function rootedFieldRead(
  ops: NeutralInstr[],
  end: number,
  slots: NativeReceiverSlots,
  binder: (op: NeutralInstr | undefined) => boolean,
) {
  const read = end >= 7 ? boundRead(ops, end - 7, slots, binder) : undefined;
  if (read) return read;
  if (end < 3) return;
  const [value, nil, checked] = ops.slice(end - 3, end);
  if (
    value?.op !== "local.get" ||
    nil?.op !== "object.is_null" ||
    checked?.op !== "if" ||
    checked.blockType.kind !== "val" ||
    checked.blockType.type.kind !== "anyref" ||
    checked.else?.length !== 2
  )
    return;
  const fallback = boundRead(checked.then, 0, slots, binder);
  const [hit, save] = checked.else;
  if (
    fallback?.end === checked.then.length &&
    hit?.op === "local.get" &&
    hit.index === value.index &&
    save?.op === "local.tee" &&
    save.index === fallback.cached
  )
    return fallback;
}

// Bound receivers already supply the evaluated base. Inline only the second
// (unbound) access under a recurring root, after nested-slot selection. No
// assumptions about the nested object's identity survive a call or a write.
export function inlineBoundFieldTests<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  binder: number,
  predicate: number | undefined,
  reader?: number,
): M {
  const test = slots.fieldTest;
  if (!test || predicate === undefined) return mod;
  const match = directCallMatcher(mod);
  const testsFields = callersOf(mod, [predicate, reader]);
  const values = new Map<number, Set<number>>();
  const roots = new Map<number, Set<number>>();
  const candidates = new Map<number, Map<NeutralInstr[], Map<number, number>>>();
  for (const [id, fn] of mod.functions.entries()) {
    if (!testsFields(fn.body)) continue;
    const pending = [fn.body],
      seen = new Set<NeutralInstr[]>();
    while (pending.length) {
      const ops = pending.pop()!;
      if (seen.has(ops)) continue;
      seen.add(ops);
      for (const [i, op] of ops.entries()) {
        walkChildren(op, (children) => pending.push(children));
        const value = reader !== undefined && match(op, reader);
        if ((!value && !match(op, predicate)) || i < 8) continue;
        const read = rootedFieldRead(ops, i - 5, slots, (op) => match(op, binder));
        const [save, base, key, cast, site] = ops.slice(i - 5, i);
        if (
          !read ||
          save?.op !== "local.set" ||
          base?.op !== "local.get" ||
          base.index !== save.index ||
          key?.op !== "global.get" ||
          !literalPropertyKey(mod.globals[key.index], slots.hashedString) ||
          cast?.op !== "object.as" ||
          cast.nullable ||
          cast.type !== slots.hashedString ||
          site?.op !== "i32.const"
        )
          continue;
        const index = value ? values : roots;
        let keys = index.get(read.key);
        if (!keys) index.set(read.key, (keys = new Set()));
        keys.add(key.index);
        let sites = candidates.get(id);
        if (!sites) candidates.set(id, (sites = new Map()));
        let positions = sites.get(ops);
        if (!positions) sites.set(ops, (positions = new Map()));
        positions.set(i, read.key);
      }
    }
  }
  const root = [...roots].filter(([, keys]) => keys.size >= 3).sort((a, b) => b[1].size - a[1].size)[0]?.[0];
  if (root === undefined) return mod;
  const types = indexPhysicalTypes(mod.types).entries,
    functions = [...mod.functions];
  const undef = immutableUndefined(mod, slots);
  // One scratch set per caller and a bounded number of expanded sites.
  let budget = 12;
  const extra = [...roots.get(root)!, ...(values.get(root) ?? [])].slice(0, budget);
  const row = extendOwnDataRow(mod, slots.object, slots.propEntry, extra);
  for (const [id, sites] of candidates) {
    if (!budget) break;
    const fn = mod.functions[id]!,
      sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") continue;
    const { at, locals } = localSlotTable(sig.params.length + fn.locals.length, {
      map: { name: "testMap", type: nullableRef(slots.propMap) },
      cell: { name: "testEntry", type: nullableRef(slots.propEntry) },
      key: { name: "testKey", type: nullableRef(slots.hashedString) },
      value: { name: "testValue", type: anyref },
    });
    const before = budget;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      const cached = memo.get(ops);
      if (cached) return cached;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      const positions = sites.get(ops);
      for (const [i, op] of ops.entries()) {
        if (!budget || positions?.get(i) !== root || forcesMiss()) {
          out.push(rewriteChildren(op, rewrite));
          continue;
        }
        const base = ops[i - 4]!;
        if (base.op !== "local.get") throw new Error("Missing bound field base");
        const leaf = ops[i - 3]!;
        if (leaf.op !== "global.get") throw new Error("Missing bound field key");
        const field = row?.columns.get(leaf.index);
        const truth = match(op, predicate!);
        if (!truth && field === undefined) {
          out.push(op);
          continue;
        }
        budget--;
        const original = out.splice(-4);
        const read: NeutralInstr[] =
          row && field !== undefined
            ? [
                get(base.index),
                { op: "object.is", type: row.type },
                eqz,
                miss,
                { op: "global.get", index: slots.state },
                n(BUILTIN_REALM_INITIALIZED),
                { op: "i32.ne" },
                miss,
                get(base.index),
                { op: "object.as", type: row.type },
                recordGet(slots.object, OBJECT_FIELD.flags),
                miss,
                get(base.index),
                { op: "object.as", type: row.type },
                recordGet(row.type, field),
                tee(at.cell),
                { op: "object.is_null" },
                miss,
                ...maskOwnDataEntryFlags(slots.propEntry, at.cell),
                miss,
                get(at.cell),
                recordGet(slots.propEntry, PROP_ENTRY_FIELD.value),
              ]
            : [
                ...checkedMap(slots, base.index, at.map),
                original[1]!,
                original[2]!,
                set(at.key),
                ...liveField(slots, at, at.key),
              ];
        // Keep the rooted Get outside this block. Only the original leaf
        // reader may execute JS on miss. A collision, accessor, tombstone or
        // lazy compact record all fall back with the original diagnostic.
        out.push({
          op: "block",
          blockType: { kind: "val", type: truth ? i32 : anyref },
          body: [
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                ...read,
                ...(truth
                  ? fieldTruth(test!, at.value, undef, (depth) => ({ op: "br", depth: depth + 1 }))
                  : [{ op: "br", depth: 1 } as const]),
              ],
            },
            ...original,
            op,
          ],
        });
      }
      return out;
    }
    const body = rewrite(fn.body);
    if (before !== budget) functions[id] = { ...fn, body, locals: [...fn.locals, ...locals] };
  }
  return { ...(row?.module ?? mod), functions };
}
