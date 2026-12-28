// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  recordGet,
  nullableRef,
  globalGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { canonicalTypes, subtypesOf } from "./canonical-gc-types.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { isTailCall, rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { holding, rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { descriptorStoreKeyAt, literalName } from "./literal-property-key.js";
import { objectSubclasses } from "./receiver-field-storage.js";
import { projectionRewriter } from "./closed-projection.js";
import type { NestedReceiverPlan } from "./nested-receiver-fields.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

const STORES = seek(["record.set"]);

const STORES_AND_EXITS = seek(["record.set", "return", "return_call", "return_call_indirect", "function.tail_call"]);

const writesRecords = holding("record.set");

const nil: NeutralInstr = { op: "object.is_null" };
const equal: NeutralInstr = { op: "object.same" };
const exit: NeutralInstr = { op: "br_if", depth: 0 };
const zero: NeutralInstr = { op: "i32.eqz" };
const i32 = { kind: "i32" } as const;

export interface NestedProof {
  active: number;
  predicates: Set<number>;
  // One signed i31 payload paired with the active view. Neither a profile
  // nor a live descriptor alone is a witness for the current number.
  integer?: { key: number; slot: number; word: number };
  live: Set<number>;
  // Optional leaves belong to the same receiver, but their values are not
  // preconditions of the rest of the batch. One bit per false own data leaf.
  optional?: { bits: number; indices: Map<number, number> };
  // One validated batch tied to the current nested owner and view.
  store?: { owner: number; slots: ReadonlySet<number>; includeWrite: (slot: number, consumer: number) => boolean };
  // One bit per check site, valid only for the exact active view. Multiple
  // sites reading the same slot can require different expected methods.
  methods?: { bits: number; root: number; keys: Map<number, number>; groups: number };
}

export function reserveNestedProof(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  plan: NestedReceiverPlan,
) {
  if (!plan.proof) {
    const view = receiverViewType(slots);
    plan.proof = { active: mod.globals.length, predicates: new Set(), live: new Set() };
    mod.globals.push({
      name: "checkedNestedView",
      mutable: true,
      type: nullableRef(view),
      init: [{ op: "object.null", type: view }],
    });
  }
  return plan.proof;
}

function reserveWord(mod: PhysicalModuleStorage<NeutralInstr>, name: string) {
  const index = mod.globals.length;
  mod.globals.push({ name, type: i32, mutable: true, init: [n(0)] });
  return index;
}

export function reserveNestedInteger(
  mod: PhysicalModuleStorage<NeutralInstr>,
  proof: NestedProof,
  { key, slot }: { key: number; slot: number },
) {
  proof.integer ??= { key, slot, word: reserveWord(mod, "checkedNestedInteger") };
  return proof.integer.key === key && proof.integer.slot === slot;
}

// A method group and a predicate both depend on the exact active view.
// ref.eq returns zero or one, so AND also isolates the low bit.
function checkedBit(proof: NestedProof, view: number, bits: number, bit: number): NeutralInstr[] {
  return [...proofHit(proof, view), globalGet(bits), n(bit), { op: "i32.shr_u" }, { op: "i32.and" }];
}

function setBit(bits: number, bit: number): NeutralInstr[] {
  return [globalGet(bits), n(1 << bit), { op: "i32.or" }, { op: "global.set", index: bits }];
}

function clearMask(mask?: { bits: number }): NeutralInstr[] {
  return mask ? [n(0), { op: "global.set", index: mask.bits }] : [];
}

// Resolve keys once. A slot has exactly one value to publish and invalidate.
function optionalFields(plan: NestedReceiverPlan, mask: NestedProof["optional"]) {
  const fields = new Map<number, { publish: NeutralInstr[]; clear: NeutralInstr[] }>();
  if (!mask) return fields;
  const { bits, indices } = mask;
  for (const [key, bit] of indices) {
    const slot = plan.fields.get(key);
    if (slot === undefined || fields.has(slot) || bit >= 32) return;
    fields.set(slot, {
      publish: setBit(bits, bit),
      clear: [globalGet(bits), n(~(1 << bit)), { op: "i32.and" }, { op: "global.set", index: bits }],
    });
  }
  return fields;
}

// Reuse only the payload checks. The receiver, parent and shadowing guards
// stay live. The active view is null until all write barriers are installed.
export function checkedMethodGroup(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  plan: NestedReceiverPlan | undefined,
  view: number,
  root: number,
  entries: { slot: number; key: number }[],
  checks: NeutralInstr[],
  restore: NeutralInstr[],
): NeutralInstr[] {
  if (!plan || slots.fieldTest?.falseGlobal === undefined) return checks;
  const proof = reserveNestedProof(mod, slots, plan);
  proof.methods ??= { bits: reserveWord(mod, "checkedMethods"), root, groups: 0, keys: new Map() };
  const methods = proof.methods;
  if (methods.root !== root || methods.groups >= 32) return checks;
  const group = methods.groups++;
  for (const { slot, key } of entries) methods.keys.set(slot, key);
  // The straight-line payload checks exit the containing block on failure.
  const validate = checks.map((op): NeutralInstr => (op.op === "br_if" ? { ...op, depth: op.depth + 1 } : op));
  return [
    ...checkedBit(proof, view, methods.bits, group),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: restore,
      else: [...validate, ...proofHit(proof, view), ifEmpty(setBit(methods.bits, group))],
    },
  ];
}

// The original view load already requires a non-null view. A null proof always misses.
// Keep the original empty block as the target of every failed check.
export function checkedNestedPredicates(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  plan: NestedReceiverPlan | undefined,
  view: number,
  keys: readonly number[],
  original: NeutralInstr[],
): NeutralInstr[] {
  if (!plan || slots.fieldTest?.falseGlobal === undefined || !keys.every((key) => plan.fields.has(key)))
    return original;
  const proof = reserveNestedProof(mod, slots, plan);
  for (const key of keys) proof.predicates.add(key);
  return [
    ...proofHit(proof, view),
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [n(1)],
      else: [{ op: "block", blockType: { kind: "empty" }, body: [...original, n(1), { op: "br", depth: 1 }] }, n(0)],
    },
    zero,
    exit,
  ];
}

export function proofHit(proof: NestedProof, view: number): NeutralInstr[] {
  return [get(view), { op: "object.non_null" }, globalGet(proof.active), equal];
}

// Only a predicate consumer may use the false bit. A value consumer must
// read the exact payload, even when it happens to be null or boxed false.
export function nestedPredicateHit(
  mod: PhysicalModuleStorage<NeutralInstr>,
  proof: NestedProof,
  view: number,
  key: number,
): NeutralInstr[] {
  if (proof.predicates.has(key)) return proofHit(proof, view);
  proof.optional ??= { bits: reserveWord(mod, "checkedNestedPredicates"), indices: new Map() };
  const { bits, indices } = proof.optional;
  // The receiver plan reserves at most twelve nested leaves.
  const bit = indices.get(key) ?? indices.size;
  indices.set(key, bit);
  return checkedBit(proof, view, bits, bit);
}

// The refill cannot enter JS. Check and publish the exact signed word
// last, just before the active view. Retiring the view retires its word.
function publishInteger(
  { slot, word }: NonNullable<NestedProof["integer"]>,
  view: number,
  entry: number,
): NeutralInstr[] {
  const load = [get(0), recordGet(view, slot), recordGet(entry, PROP_ENTRY_FIELD.value)];
  return [
    ...load,
    { op: "object.is", type: SMALL_INTEGER },
    zero,
    exit,
    ...load,
    { op: "object.as", type: SMALL_INTEGER },
    { op: "integer.unbox" },
    { op: "global.set", index: word },
  ];
}

// Activate only once projection has proved all private owner indices.
// Until then the reserved global stays null and every original path is live.
export function installNestedProof<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  plan: NestedReceiverPlan,
): M {
  const proof = plan.proof;
  const boxedFalse = slots.fieldTest?.falseGlobal;
  if (!proof || plan.refill === undefined || !proof.predicates.size || boxedFalse === undefined) return mod;
  const { active, predicates, integer, live, methods, store, optional } = proof;
  const refill = plan.refill;
  const view = receiverViewType(slots),
    entry = slots.propEntry;
  const types = indexPhysicalTypes(mod.types).entries;
  const structure = types[view]?.definition;
  if (structure?.kind !== "struct") return mod;
  const fields = structure.fields;
  const marker = fields[plan.marker]?.type;
  if (!marker || marker.kind !== "ref_null" || marker.typeIdx !== slots.object) return mod;

  const names = new Set<string>();
  const optionalSlots = optionalFields(plan, optional);
  if (!optionalSlots) return mod;
  for (const key of [
    plan.root,
    ...predicates,
    ...(integer ? [integer.key] : []),
    ...(optional?.indices.keys() ?? []),
    ...(methods?.keys.values() ?? []),
  ]) {
    const name = literalName(mod.globals[key], slots);
    if (name === undefined) return mod;
    names.add(name);
  }
  const watched = [plan.rootSlot, ...Array.from(predicates, (key) => plan.fields.get(key)!)];
  if (integer) watched.push(integer.slot);
  const cells = new Set([...watched, ...Array.from(live, (key) => plan.fields.get(key)!)]);
  const closures = methods && subtypesOf(types, canonicalTypes(mod.types, new Map(), { id: 0 }), methods.root);
  const reset = clearMask(methods);
  const read = (index: number) => recordGet(view, index);
  const payload = recordGet(entry, PROP_ENTRY_FIELD.value);
  const retire: NeutralInstr[] = store
    ? [
        { op: "object.null", type: slots.object },
        { op: "global.set", index: store.owner },
      ]
    : [];
  const clear: NeutralInstr[] = [
    ...retire,
    ...reset,
    ...clearMask(optional),
    { op: "object.null", type: view },
    { op: "global.set", index: active },
  ];
  const data = (slot: number): NeutralInstr[] => [
    get(0),
    read(slot),
    nil,
    exit,
    get(0),
    read(slot),
    recordGet(entry, PROP_ENTRY_FIELD.flags),
    n(flags.accessor | flags.tombstone),
    { op: "i32.and" },
    exit,
  ];
  const check = Array.from(cells).flatMap(data);
  const matches = (slot: number, other: NeutralInstr[], allowNull: boolean): NeutralInstr[] => [
    get(0),
    read(slot),
    payload,
    { op: "object.is", type: COMPARABLE_OBJECT },
    zero,
    ...(allowNull ? [get(0), read(slot), payload, nil, zero, { op: "i32.and" } as NeutralInstr] : []),
    exit,
    get(0),
    read(slot),
    payload,
    { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
    ...other,
    equal,
    ...(allowNull ? [get(0), read(slot), payload, nil, { op: "i32.or" } as NeutralInstr] : []),
    zero,
    exit,
  ];
  check.push(...matches(plan.rootSlot, [get(0), read(plan.marker)], false));
  for (const key of predicates) check.push(...matches(plan.fields.get(key)!, [globalGet(boxedFalse)], true));
  // The refill cleared the mask before touching any sibling. A missing,
  // inherited, accessor or truthy leaf skips just this bit. No Get runs here.
  for (const [slot, bit] of optionalSlots)
    check.push({
      op: "block",
      blockType: { kind: "empty" },
      body: [...data(slot), ...matches(slot, [globalGet(boxedFalse)], true), ...bit.publish],
    });
  if (integer) check.push(...publishInteger(integer, view, entry));
  check.push(get(0), { op: "global.set", index: active });

  const functions = [...mod.functions],
    definitions = [...mod.types];
  const helpers = new Map<string, NeutralInstr>();
  const write = (store: Extract<NeutralInstr, { op: "record.set" }>, value: ValType, guard: NeutralInstr[]) => {
    const key = store.type + "/" + store.field;
    const existing = helpers.get(key);
    if (existing) return existing;
    const typeIdx = types.length + definitions.length - mod.types.length;
    definitions.push({ kind: "func", params: [nullableRef(store.type), value], results: [] });
    const call: NeutralInstr = { op: "call", funcIdx: functions.length };
    functions.push({
      name: "__write_nested_guard_" + store.type + "_" + store.field,
      exported: false,
      locals: [],
      typeIdx,
      body: [...guard, get(0), get(1), store],
    });
    helpers.set(key, call);
    return call;
  };
  const ifActive = (body: NeutralInstr[]): NeutralInstr[] => [globalGet(active), nil, zero, ifEmpty(body)];

  // On a cache hit the old value must still be a closure. The alias may
  // be unknown, so test the old payload before overwriting it. Changes to
  // descriptor flags always retire method proofs, even for the same value.
  const descriptorGuard = (flagsWrite: boolean) => {
    const guards: NeutralInstr[] = flagsWrite ? [...retire] : [];
    if (methods) {
      if (flagsWrite) guards.push(...reset);
      else guards.push(get(0), payload, { op: "object.is", type: methods.root }, ifEmpty(reset));
    }
    for (const slot of flagsWrite ? cells : watched)
      guards.push(globalGet(active), read(slot), get(0), equal, ifEmpty([...clear, { op: "br", depth: 1 }]));
    // A write via any alias can replace either the payload or the descriptor
    // kind. The other optional leaves and the receiver proof stay independent.
    for (const [slot, bit] of optionalSlots)
      guards.push(globalGet(active), read(slot), get(0), equal, ifEmpty(bit.clear));
    return ifActive(guards);
  };

  const subclasses = objectSubclasses(types, slots.object);
  subclasses.add(slots.object);
  const exposed = new Set<number>();
  for (const { desc } of mod.exports) if (desc.kind === "func") exposed.add(physicalFunctionIndex(mod, desc.index));
  const publish = new Set<NeutralInstr>();
  const refillWrites = new Set<NeutralInstr>();
  for (const row of rowsOf(mod.functions[refill]!.body, STORES)) {
    const { op } = siteAt(row);
    if (op.op !== "record.set" || op.type !== view) continue;
    if (op.field === plan.marker) publish.add(op);
    refillWrites.add(op);
  }
  if (publish.size !== 1) return mod;
  const rewrite = (exported: boolean) =>
    projectionRewriter(exported ? STORES_AND_EXITS : STORES, (ops, child) => {
      const out: NeutralInstr[] = [];
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        if (op.op === "record.set") {
          const { field: f, type: t } = op;
          // Rebasing a view or invalidating the batch marker makes any
          // cached identity unusable, even when the nested option is intact.
          if (t === view && store?.slots.has(f)) out.push(...retire);
          if ((f === CLOSURE_BAG_FIELD_IDX && closures?.has(t)) || (t === view && methods?.keys.has(f))) {
            out.push(op, ...reset);
            continue;
          }
          if (t === entry && (f === PROP_ENTRY_FIELD.flags || f === PROP_ENTRY_FIELD.value)) {
            const flagsWrite = f === PROP_ENTRY_FIELD.flags;
            const key = flagsWrite ? undefined : descriptorStoreKeyAt(mod, ops, i, slots);
            if (key === undefined || names.has(key)) {
              out.push(write(op, flagsWrite ? i32 : { kind: "anyref" }, descriptorGuard(flagsWrite)));
              continue;
            }
          }
          if (subclasses.has(t) && f === OBJECT_FIELD.flags) {
            out.push(
              write(
                op,
                i32,
                ifActive([...retire, globalGet(active), read(plan.marker), get(0), equal, ifEmpty(clear)]),
              ),
            );
            continue;
          }
          const clearField = t === view && (cells.has(f) || f === plan.marker ? clear : optionalSlots.get(f)?.clear);
          if (clearField) {
            if (refillWrites.has(op)) out.push(op);
            else out.push(write(op, fields[f]!.type, [get(0), globalGet(active), equal, ifEmpty(clearField)]));
            if (publish.has(op)) out.push({ op: "block", blockType: { kind: "empty" }, body: check });
            continue;
          }
        }
        if (exported && (op.op === "return" || isTailCall(op))) out.push(...clear);
        out.push(rewriteChildren(op, child));
      }
      return out;
    });
  const internal = rewrite(false),
    publicBody = rewrite(true);
  for (const [j, fn] of mod.functions.entries()) {
    const exported = !!fn.exported || exposed.has(j);
    if (!exported && !writesRecords(fn.body)) continue;
    const body = (exported ? publicBody : internal)(fn.body);
    if (j === refill) {
      // The refill is JS-free. Clear the complete group before writing any sibling.
      const first = body[0];
      if (first?.op !== "block") return mod;
      functions[j] = { ...fn, body: [{ ...first, body: [...clear, ...first.body] }, ...body.slice(1)] };
    } else functions[j] = withBody(fn, exported ? [...clear, ...body, ...clear] : body);
  }
  return { ...mod, functions, types: definitions };
}
