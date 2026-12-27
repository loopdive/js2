// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  recordGet,
  recordSet,
  nullableRef,
  globalGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { canonicalTypes, subtypesOf } from "./canonical-gc-types.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { GlobalDef } from "../../../wasm/model/module-records.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { type CodeEntry, type Packed, packFunction } from "../../../wasm/physical/packed-code.js";
import { listRewriter } from "../../../wasm/physical/packed-lists.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { descriptorStoreKey, literalName } from "./literal-property-key.js";
import { objectSubclasses } from "./receiver-field-storage.js";
import type { NestedReceiverPlan } from "./nested-receiver-fields.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

const EXITS: ReadonlySet<string> = new Set(["return", "return_call", "return_call_indirect", "function.tail_call"]);

const nil: NeutralInstr = { op: "object.is_null" };
const equal: NeutralInstr = { op: "object.same" };
const exit: NeutralInstr = { op: "br_if", depth: 0 };
const zero: NeutralInstr = { op: "i32.eqz" };
const i32 = { kind: "i32" } as const;

export interface NestedProof {
  active: number;
  predicates: Set<number>;
  live: Set<number>;
  // One bit per check site, valid only for the exact active view. Multiple
  // sites reading the same slot can require different expected methods.
  methods?: { bits: number; root: number; keys: Map<number, number>; groups: number };
}

function reserveProof(mod: PhysicalModuleStorage<NeutralInstr>, slots: NativeReceiverSlots, plan: NestedReceiverPlan) {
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
  const proof = reserveProof(mod, slots, plan);
  if (!proof.methods) {
    proof.methods = { bits: mod.globals.length, root, groups: 0, keys: new Map() };
    mod.globals.push({ name: "checkedMethods", type: i32, mutable: true, init: [n(0)] });
  }
  const methods = proof.methods;
  if (methods.root !== root || methods.groups >= 32) return checks;
  const group = methods.groups++;
  for (const { slot, key } of entries) methods.keys.set(slot, key);
  const read = globalGet(methods.bits);
  // ref.eq returns zero or one, so AND with it also isolates the low bit.
  // The straight-line payload checks exit the containing block on failure.
  const validate = checks.map((op): NeutralInstr => (op.op === "br_if" ? { ...op, depth: op.depth + 1 } : op));
  const publish: NeutralInstr[] = [read, n(1 << group), { op: "i32.or" }, { op: "global.set", index: methods.bits }];
  return [
    ...proofHit(proof, view),
    read,
    n(group),
    { op: "i32.shr_u" },
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: restore,
      else: [...validate, ...proofHit(proof, view), ifEmpty(publish)],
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
  const proof = reserveProof(mod, slots, plan);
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

// Activate only once projection has proved all private owner indices.
// Until then the reserved global stays null and every original path is live.
export function installNestedProof<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  slots: NativeReceiverSlots,
  plan: NestedReceiverPlan,
): Packed<M> {
  const proof = plan.proof;
  const boxedFalse = slots.fieldTest?.falseGlobal;
  if (!proof || plan.refill === undefined || !proof.predicates.size || boxedFalse === undefined) return mod;
  const { active, predicates, live, methods } = proof;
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
  for (const key of [plan.root, ...predicates, ...(methods?.keys.values() ?? [])]) {
    const name = literalName((mod.globals as GlobalDef<NeutralInstr>[])[key], slots);
    if (name === undefined) return mod;
    names.add(name);
  }
  const watched = [plan.rootSlot, ...Array.from(predicates, (key) => plan.fields.get(key)!)];
  const cells = new Set([...watched, ...Array.from(live, (key) => plan.fields.get(key)!)]);
  const closures = methods && subtypesOf(types, canonicalTypes(mod.types, new Map(), { id: 0 }), methods.root);
  const reset: NeutralInstr[] = methods ? [n(0), { op: "global.set", index: methods.bits }] : [];
  const read = (index: number) => recordGet(view, index);
  const payload = recordGet(entry, PROP_ENTRY_FIELD.value);
  const clear: NeutralInstr[] = [...reset, { op: "object.null", type: view }, { op: "global.set", index: active }];
  const check: NeutralInstr[] = [];
  for (const slot of cells) {
    check.push(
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
    );
  }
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
  check.push(get(0), { op: "global.set", index: active });

  const { code } = mod;
  const functions = [...mod.functions],
    definitions = [...mod.types];
  const helpers = new Map<string, NeutralInstr>();
  /** The helper that runs `guard` in front of a store. */
  const write = (type: number, field: number, value: ValType, guard: NeutralInstr[]) => {
    const key = type + "/" + field;
    const existing = helpers.get(key);
    if (existing) return existing;
    const typeIdx = types.length + definitions.length - mod.types.length;
    definitions.push({ kind: "func", params: [nullableRef(type), value], results: [] });
    const call: NeutralInstr = { op: "call", funcIdx: functions.length };
    const body = [...guard, get(0), get(1), recordSet(type, field)];
    const name = `__write_nested_guard_${type}_${field}`;
    functions.push(packFunction(code, { name, exported: false, locals: [], typeIdx, body }));
    helpers.set(key, call);
    return call;
  };
  const ifActive = (body: NeutralInstr[]): NeutralInstr[] => [globalGet(active), nil, zero, ifEmpty(body)];

  // On a cache hit the old value must still be a closure. The alias may
  // be unknown, so test the old payload before overwriting it. Changes to
  // descriptor flags always retire method proofs, even for the same value.
  function descriptorGuard(flagsWrite: boolean) {
    const guards: NeutralInstr[] = [];
    if (methods) {
      if (flagsWrite) guards.push(...reset);
      else guards.push(get(0), payload, { op: "object.is", type: methods.root }, ifEmpty(reset));
    }
    for (const slot of flagsWrite ? cells : watched)
      guards.push(globalGet(active), read(slot), get(0), equal, ifEmpty([...clear, { op: "br", depth: 1 }]));
    return ifActive(guards);
  }

  const subclasses = objectSubclasses(types, slots.object);
  subclasses.add(slots.object);
  const exposed = new Set<number>();
  for (const { desc } of mod.exports) if (desc.kind === "func") exposed.add(physicalFunctionIndex(mod, desc.index));
  const { list: refillList } = mod.functions[refill]!;
  const [opening] = code.rowsOf(refillList);
  if (opening === undefined || !code.is(opening, "block")) return mod;
  /** The writes of the refill to its view, and among them the one that publishes the marker. */
  const refillWrites = new Set<number>();
  code.walk(refillList, (row) => {
    if (code.is(row, "record.set", view)) refillWrites.add(row);
  });
  const publish = [...refillWrites].filter((row) => code.word(row, 1) === plan.marker);
  if (publish.length !== 1) return mod;

  /** What becomes of the store in `row`, if it can end a proof. */
  const guardedStore = (row: number): CodeEntry[] | undefined => {
    const [t, f] = [code.word(row, 0), code.word(row, 1)];
    if ((f === CLOSURE_BAG_FIELD_IDX && closures?.has(t)) || (t === view && methods?.keys.has(f)))
      return [row, ...reset];
    if (t === entry && (f === PROP_ENTRY_FIELD.flags || f === PROP_ENTRY_FIELD.value)) {
      const key = descriptorStoreKey(mod, code.shallow(row), slots);
      if (key !== undefined && !names.has(key)) return;
      const flagsWrite = f === PROP_ENTRY_FIELD.flags;
      return [write(t, f, flagsWrite ? i32 : { kind: "anyref" }, descriptorGuard(flagsWrite))];
    }
    if (subclasses.has(t) && f === OBJECT_FIELD.flags)
      return [write(t, f, i32, ifActive([globalGet(active), read(plan.marker), get(0), equal, ifEmpty(clear)]))];
    if (t !== view || (!cells.has(f) && f !== plan.marker)) return;
    const store = refillWrites.has(row)
      ? row
      : write(t, f, fields[f]!.type, [get(0), globalGet(active), equal, ifEmpty(clear)]);
    return row === publish[0] ? [store, { op: "block", blockType: { kind: "empty" }, body: check }] : [store];
  };
  const isStore = (row: number) => code.is(row, "record.set");
  const isExit = (row: number) => EXITS.has(code.name(row));
  const rewriter = (exported: boolean) =>
    listRewriter(
      code,
      (row) => isStore(row) || (exported && isExit(row)),
      (list, child) =>
        code.rowsOf(list).flatMap((row): CodeEntry[] => {
          if (isStore(row)) return guardedStore(row) ?? [row];
          return exported && isExit(row) ? [...clear, row] : [code.withNested(row, child)];
        }),
    );
  const [internal, publicBody] = [rewriter(false), rewriter(true)];
  for (const [j, fn] of mod.functions.entries()) {
    const exported = !!fn.exported || exposed.has(j);
    const list = (exported ? publicBody : internal)(fn.list);
    if (j === refill) {
      // The refill is JS-free. Clear the complete group before writing any sibling.
      const [first, ...rest] = code.rowsOf(list);
      const inner = code.add([...clear, ...code.rowsOf(code.nestedIn(first!)[0]!)]);
      functions[j] = { ...fn, list: code.add([{ of: first!, nested: [inner] }, ...rest]) };
    } else if (exported) functions[j] = { ...fn, list: code.add([...clear, ...code.rowsOf(list), ...clear]) };
    else if (list !== fn.list) functions[j] = { ...fn, list };
  }
  return { ...mod, functions, types: definitions };
}
