// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { rewriteChildren, walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes, planPhysicalTypeSection } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { canonicalTypes } from "./canonical-gc-types.js";

export interface FieldOrderProfile {
  readonly schema: "wasmgc-field-order-v1";
  readonly layouts: readonly { readonly name: string; readonly weights: readonly number[] }[];
}

const layoutNames = ["$ReceiverFields", "$ModuleFieldStorage"];
const isScalar = (type: ValType) => ["i32", "i64", "f32", "f64"].includes(type.kind);

interface Permutation {
  readonly order: readonly number[];
  readonly ordinals: readonly number[];
}

function closedModule(mod: PhysicalModuleStorage<NeutralInstr>, table: ReturnType<typeof indexPhysicalTypes>): boolean {
  if (mod.imports.length || mod.canonicalRuntimeRecGroup || mod.tables.some((t) => t.elementType !== "funcref"))
    return false;
  return mod.exports.every(({ desc }) => {
    if (desc.kind === "memory") return true;
    if (desc.kind === "global") return isScalar(mod.globals[desc.index]!.type);
    if (desc.kind !== "func") return false;
    const fn = mod.functions[physicalFunctionIndex(mod, desc.index)]!;
    const def = table.entries[fn.typeIdx]?.definition;
    const signature = def?.kind === "sub" ? def.type : def;
    return signature?.kind === "func" && signature.params.every(isScalar) && signature.results.every(isScalar);
  });
}

/** Preserve identity partitions even for signatures and other types referencing the layout. */
function sameIdentities(before: readonly number[], after: readonly number[]): boolean {
  const forwards = new Map<number, number>();
  const backwards = new Map<number, number>();
  for (const [i, old] of before.entries()) {
    const next = after[i]!;
    if ((forwards.get(old) ?? next) !== next || (backwards.get(next) ?? old) !== old) return false;
    forwards.set(old, next);
    backwards.set(next, old);
  }
  return true;
}

function instructionBuffers(roots: NeutralInstr[][]): NeutralInstr[][] | undefined {
  const completed = new Set<NeutralInstr[]>();
  const active = new Set<NeutralInstr[]>();
  const ordered: NeutralInstr[][] = [];
  for (const root of roots) {
    const pending = [{ ops: root, entered: false }];
    while (pending.length) {
      const frame = pending.at(-1)!;
      const { ops } = frame;
      if (frame.entered) {
        active.delete(ops);
        completed.add(ops);
        ordered.push(ops);
        pending.pop();
      } else if (completed.has(ops)) {
        pending.pop();
      } else {
        if (active.has(ops)) return;
        active.add(ops);
        frame.entered = true;
        for (const op of ops) walkChildren(op, (child) => pending.push({ ops: child, entered: false }));
      }
    }
  }
  return ordered;
}

function seed(mod: PhysicalModuleStorage<NeutralInstr>, op: NeutralInstr): boolean {
  switch (op.op) {
    case "global.get":
      return mod.globals[op.index]?.mutable === false;
    case "object.null":
    case "value.null":
    case "function.null":
      return true;
    default:
      return false;
  }
}

function checkedUses(
  mod: PhysicalModuleStorage<NeutralInstr>,
  buffers: readonly NeutralInstr[][],
  type: number,
  width: number,
): boolean {
  for (const ops of buffers) {
    for (const [i, op] of ops.entries()) {
      if (op.op === "record.new" && op.type === type) {
        // Match each constructor occurrence. A shared instruction may have
        // different operands in another buffer.
        if (i < width) return false;
        for (let j = i - width; j < i; j++) if (!seed(mod, ops[j]!)) return false;
      } else if ((op.op === "record.get" || op.op === "record.set") && op.type === type) {
        if (!Number.isInteger(op.field) || op.field < 0 || op.field >= width) return false;
      }
    }
  }
  return true;
}

/** Apply an ordering to closed, final private layout types after logical slot dispatch is lowered. */
export function orderProfiledFields<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  profile: FieldOrderProfile,
): M {
  if (profile?.schema !== "wasmgc-field-order-v1" || !Array.isArray(profile.layouts)) return mod;
  const table = indexPhysicalTypes(mod.types);
  if (!closedModule(mod, table)) return mod;
  const groups = planPhysicalTypeSection(table).groups;
  const buffers = instructionBuffers([
    ...mod.functions.map((f) => f.body),
    ...mod.globals.map((g) => g.init),
    ...mod.elements.map((e) => e.offset),
  ]);
  if (!buffers) return mod;
  const interner = new Map<string, number[]>();
  const next = { id: 0 };
  const ids = canonicalTypes(mod.types, interner, next);
  let types = mod.types;
  const plans = new Map<number, Permutation>();
  for (const name of layoutNames) {
    const rows = profile.layouts.filter((row) => row?.name === name);
    const matches = table.entries.filter(({ definition }) => "name" in definition && definition.name === name);
    if (rows.length !== 1 || matches.length !== 1) continue;
    const { typeIndex, recordIndex, definition } = matches[0]!;
    if (
      definition.kind !== "struct" ||
      !(definition.superTypeIdx === undefined || (definition.superTypeIdx === -1 && definition.final)) ||
      !groups.some((g) => g.start === typeIndex && g.end === typeIndex && !g.recursive) ||
      // A singleton that references itself can have a non-recursive section entry.
      definition.fields.some(
        ({ type }) => (type.kind === "ref" || type.kind === "ref_null") && type.typeIdx === typeIndex,
      ) ||
      table.entries.some(({ definition: d }) =>
        d.kind === "sub" ? d.superType === typeIndex : d.kind === "struct" && d.superTypeIdx === typeIndex,
      ) ||
      ids.indexOf(ids[typeIndex]!) !== ids.lastIndexOf(ids[typeIndex]!)
    )
      continue;
    const weights = rows[0]!.weights;
    const width = definition.fields.length;
    if (!Array.isArray(weights) || weights.length !== width) continue;
    const order = Array.from({ length: width }, (_, index) => index);
    if (order.some((i) => !Number.isSafeInteger(weights[i]) || weights[i]! < 0)) continue;
    order.sort((a, b) => weights[b]! - weights[a]! || a - b);
    if (order.every((index, i) => index === i) || !checkedUses(mod, buffers, typeIndex, width)) continue;

    const reordered = types.slice();
    reordered[recordIndex] = { ...definition, fields: order.map((index) => definition.fields[index]!) };
    if (!sameIdentities(ids, canonicalTypes(reordered, interner, next))) continue;
    types = reordered;
    const ordinals = new Array<number>(width);
    order.forEach((previous, current) => (ordinals[previous] = current));
    plans.set(typeIndex, { order, ordinals });
  }
  if (!plans.size) return mod;

  const bodies = new Map<NeutralInstr[], NeutralInstr[]>();
  const body = (ops: NeutralInstr[]) => bodies.get(ops) ?? ops;
  for (const ops of buffers) {
    let changed = false;
    const out: NeutralInstr[] = [];
    for (const op of ops) {
      if (op.op === "record.new") {
        const plan = plans.get(op.type);
        if (plan) {
          const operands = out.splice(out.length - plan.order.length);
          for (const index of plan.order) out.push(operands[index]!);
          changed = true;
        }
      } else if (op.op === "record.get" || op.op === "record.set") {
        const field = plans.get(op.type)?.ordinals[op.field];
        if (field !== undefined && field !== op.field) {
          out.push({ ...op, field });
          changed = true;
          continue;
        }
      }
      let childChanged = false;
      walkChildren(op, (child) => {
        childChanged ||= body(child) !== child;
      });
      out.push(childChanged ? rewriteChildren(op, body) : op);
      changed ||= childChanged;
    }
    if (changed) bodies.set(ops, out);
  }

  return {
    ...mod,
    types,
    functions: mod.functions.map((f) => (body(f.body) === f.body ? f : { ...f, body: body(f.body) })),
    globals: mod.globals.map((g) => (body(g.init) === g.init ? g : { ...g, init: body(g.init) })),
    elements: mod.elements.map((e) => (body(e.offset) === e.offset ? e : { ...e, offset: body(e.offset) })),
  };
}
