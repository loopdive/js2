// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { i32Const as n, ifEmpty, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { descriptorStoreKey, literalName } from "./literal-property-key.js";
import { objectSubclasses } from "./receiver-field-storage.js";
import { projectionRewriter } from "./closed-projection.js";
import type { NestedReceiverPlan } from "./nested-receiver-fields.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const nil: NeutralInstr = { op: "object.is_null" };
const equal: NeutralInstr = { op: "object.same" };
const exit: NeutralInstr = { op: "br_if", depth: 0 };
const zero: NeutralInstr = { op: "i32.eqz" };
const ref = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const i32 = { kind: "i32" } as const;
const global = (index: number): PlainInstr => ({ op: "global.get", index });

export interface NestedProof {
  active: number;
  predicates: Set<number>;
  live: Set<number>;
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
  if (!plan.proof) {
    const view = receiverViewType(slots);
    plan.proof = { active: mod.globals.length, predicates: new Set(), live: new Set() };
    mod.globals.push({
      name: "checkedNestedView",
      mutable: true,
      type: ref(view),
      init: [{ op: "object.null", type: view }],
    });
  }
  const proof = plan.proof;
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
  return [get(view), { op: "object.non_null" }, global(proof.active), equal];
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
  const { active, predicates, live } = proof;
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
  for (const key of [plan.root, ...predicates]) {
    const name = literalName(mod.globals[key], slots);
    if (name === undefined) return mod;
    names.add(name);
  }
  const watched = [plan.rootSlot, ...Array.from(predicates, (key) => plan.fields.get(key)!)];
  const cells = new Set([...watched, ...Array.from(live, (key) => plan.fields.get(key)!)]);
  const read = (index: number) => field(view, index);
  const payload = field(entry, PROP_ENTRY_FIELD.value);
  const clear: NeutralInstr[] = [
    { op: "object.null", type: view },
    { op: "global.set", index: active },
  ];
  const check: NeutralInstr[] = [];
  for (const slot of cells) {
    check.push(
      get(0),
      read(slot),
      nil,
      exit,
      get(0),
      read(slot),
      field(entry, PROP_ENTRY_FIELD.flags),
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
  for (const key of predicates) check.push(...matches(plan.fields.get(key)!, [global(boxedFalse)], true));
  check.push(get(0), { op: "global.set", index: active });

  const functions = [...mod.functions],
    definitions = [...mod.types];
  const helpers = new Map<string, NeutralInstr>();
  const write = (store: Extract<NeutralInstr, { op: "record.set" }>, value: ValType, guard: NeutralInstr[]) => {
    const key = store.type + "/" + store.field;
    const existing = helpers.get(key);
    if (existing) return existing;
    const typeIdx = types.length + definitions.length - mod.types.length;
    definitions.push({ kind: "func", params: [ref(store.type), value], results: [] });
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
  const ifActive = (body: NeutralInstr[]): NeutralInstr[] => [global(active), nil, zero, ifEmpty(body)];

  const subclasses = objectSubclasses(types, slots.object);
  subclasses.add(slots.object);
  const exposed = new Set<number>();
  for (const { desc } of mod.exports) if (desc.kind === "func") exposed.add(physicalFunctionIndex(mod, desc.index));
  const publish = new Set<NeutralInstr>();
  const refillWrites = new Set<NeutralInstr>();
  walkInstructionDag(mod.functions[refill]!.body, (op) => {
    if (op.op !== "record.set" || op.type !== view) return;
    if (op.field === plan.marker) publish.add(op);
    refillWrites.add(op);
  });
  if (publish.size !== 1) return mod;
  const rewrite = (exported: boolean) =>
    projectionRewriter((ops, child) => {
      const out: NeutralInstr[] = [];
      for (const op of ops) {
        if (op.op === "record.set") {
          const { field: f, type: t } = op;
          if (t === entry && (f === PROP_ENTRY_FIELD.flags || f === PROP_ENTRY_FIELD.value)) {
            const key = descriptorStoreKey(mod, op, slots);
            if (key === undefined || names.has(key)) {
              const group = f === PROP_ENTRY_FIELD.flags ? [...cells] : watched;
              const guards: NeutralInstr[] = group.flatMap((slot) => [
                global(active),
                read(slot),
                get(0),
                equal,
                ifEmpty([...clear, { op: "br", depth: 1 }]),
              ]);
              out.push(write(op, f === PROP_ENTRY_FIELD.flags ? i32 : { kind: "anyref" }, ifActive(guards)));
              continue;
            }
          }
          if (subclasses.has(t) && f === OBJECT_FIELD.flags) {
            out.push(write(op, i32, ifActive([global(active), read(plan.marker), get(0), equal, ifEmpty(clear)])));
            continue;
          }
          if (t === view && (cells.has(f) || f === plan.marker)) {
            if (refillWrites.has(op)) out.push(op);
            else out.push(write(op, fields[f]!.type, [get(0), global(active), equal, ifEmpty(clear)]));
            if (publish.has(op)) out.push({ op: "block", blockType: { kind: "empty" }, body: check });
            continue;
          }
        }
        if (exported && (op.op === "return" || op.op === "return_call" || op.op === "function.tail_call"))
          out.push(...clear);
        out.push(rewriteChildren(op, child));
      }
      return out;
    });
  const internal = rewrite(false),
    publicBody = rewrite(true);
  for (const [j, fn] of mod.functions.entries()) {
    const exported = !!fn.exported || exposed.has(j);
    const body = (exported ? publicBody : internal)(fn.body);
    if (j === refill) {
      // The refill is JS-free. Clear the complete group before writing any sibling.
      const first = body[0];
      if (first?.op !== "block") return mod;
      functions[j] = { ...fn, body: [{ ...first, body: [...clear, ...first.body] }, ...body.slice(1)] };
    } else functions[j] = { ...fn, body: exported ? [...clear, ...body, ...clear] : body };
  }
  return { ...mod, functions, types: definitions };
}
