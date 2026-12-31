// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get, localSet as set, globalGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";
import { projectionRewriter } from "./closed-projection.js";
import type { ArrayReadSlots } from "../resources/native-realm-arrays.js";
import { moduleObjects } from "./module-object-fields.js";

const GLOBAL_USES = seek(["global.get", "global.set"]);
/** With projected objects also the misses of their reads and the writes that can end a projection. */
const GLOBAL_AND_OBJECT_USES = seek(["global.get", "global.set", "local.get", "record.set"]);

export interface ModuleFieldStorage {
  readonly fields: readonly { key: number; comparisons?: Map<NeutralInstr, NeutralInstr> }[];
  readonly object: number;
  readonly propMap: number;
  readonly propEntry: number;
  readonly arrays?: ArrayReadSlots;
  readonly hashedString: number;
  readonly vector: number;
  readonly length: number;
  readonly sentinel: number;
  readonly binder: number;
}

type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
const empty = { kind: "empty" } as const;
const maxFields = 128;
const maxClearedFields = 384;

type Objects = ReturnType<typeof moduleObjects>;
function bindSlot(
  typeIdx: number,
  plan: ModuleFieldStorage,
  index: number,
  entry: number,
  objects: Objects,
): NeutralInstr[] {
  let dispatch: NeutralInstr[] = [
    get(index),
    { op: "br_table", targets: Array.from({ length: plan.length }, (_, i) => i), defaultDepth: plan.length },
  ];
  for (let fieldIdx = 0; fieldIdx < plan.length; fieldIdx++)
    dispatch = [
      { op: "block", blockType: empty, body: dispatch },
      globalGet(plan.vector),
      get(entry),
      { op: "record.set", type: typeIdx, field: fieldIdx },
      ...objects.update(fieldIdx, entry),
      { op: "br", depth: plan.length - fieldIdx },
    ];
  // An out-of-range slot still traps, as sequence.set did.
  return [
    { op: "block", blockType: empty, body: [{ op: "block", blockType: empty, body: dispatch }, { op: "unreachable" }] },
  ];
}

type Edit = { slot: number } | { entry: number } | { start: number; count: number };

// The binder must test the same saved descriptor before its only publication.
// These intervening operations can only read its flags and branch away.
function checkedEntry(ops: NeutralInstr[], i: number, entry: number, propEntry: number): boolean {
  const [save, isNull, miss, load, flags, mask, and, reject] = ops.slice(i - 8, i);
  return (
    i >= 8 &&
    save?.op === "local.tee" &&
    save.index === entry &&
    isNull?.op === "object.is_null" &&
    miss?.op === "br_if" &&
    load?.op === "local.get" &&
    load.index === entry &&
    flags?.op === "record.get" &&
    flags.type === propEntry &&
    mask?.op === "i32.const" &&
    and?.op === "i32.and" &&
    reject?.op === "br_if"
  );
}

/** Finish storage only after the consumers of the original array idioms.
 * The private struct holds the exact same descriptor references. Root resets
 * mutate its fields in place and the binder still publishes before any JS call. */
export function lowerModuleFieldStorage<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  plan: ModuleFieldStorage,
  children: Children,
): M {
  const { vector, sentinel, binder, length, propMap, propEntry } = plan;
  if (length < 1 || length > maxFields || mod.imports.length) return mod;
  const root = mod.globals[vector];
  if (!root || root.mutable || root.type.kind !== "ref" || root.type.typeIdx !== propMap) return mod;
  const [seed, count, array] = root.init;
  const unresolved = mod.globals[sentinel];
  if (
    root.init.length !== 3 ||
    seed?.op !== "global.get" ||
    seed.index !== sentinel ||
    count?.op !== "i32.const" ||
    count.value !== length ||
    array?.op !== "sequence.new" ||
    array.type !== propMap ||
    sentinel >= vector ||
    unresolved?.mutable !== false ||
    unresolved.type.kind !== "ref" ||
    unresolved.type.typeIdx !== propEntry ||
    mod.exports.some(({ desc }) => desc.kind === "global" && desc.index === vector)
  )
    return mod;

  const uses = (op: NeutralInstr) => (op.op === "global.get" || op.op === "global.set") && op.index === vector;
  let unknown = false;
  for (const g of mod.globals) unknown ||= g.init.some(uses);
  for (const e of mod.elements) unknown ||= e.offset.some(uses);
  if (unknown) return mod;

  const types = indexPhysicalTypes(mod.types).entries;
  const typeIdx = types.length;
  const edits = new WeakMap<NeutralInstr[], Map<number, Edit>>();
  const affected = new Set<number>();
  let bound = false;
  let provedEntry: number | undefined;
  let cleared = 0;
  let reads = 0;
  const valid = (slot: NeutralInstr | undefined): slot is Extract<NeutralInstr, { op: "i32.const" }> =>
    slot?.op === "i32.const" && slot.value >= 0 && slot.value < length;
  for (const [index, fn] of mod.functions.entries()) {
    for (const row of rowsOf(fn.body, GLOBAL_USES)) {
      const { ops, i, op } = siteAt(row);
      if (unknown || !uses(op)) continue;
      if (op.op !== "global.get") {
        unknown = true;
        continue;
      }
      const [slot, entry, write, fill] = ops.slice(i + 1, i + 5);
      let edit: Edit;
      if (valid(slot) && entry?.op === "sequence.get" && entry.type === propMap) {
        reads++;
        edit = { slot: slot.value };
      } else if (
        index === binder &&
        !bound &&
        slot?.op === "local.get" &&
        slot.index === 3 &&
        entry?.op === "local.get" &&
        write?.op === "sequence.set" &&
        write.type === propMap
      ) {
        bound = true;
        const sig = types[fn.typeIdx]?.definition;
        if (sig?.kind === "func" && checkedEntry(ops, i, entry.index, propEntry)) {
          provedEntry = sig.params.length + fn.locals.length;
        }
        edit = { entry: entry.index };
      } else if (
        valid(slot) &&
        entry?.op === "global.get" &&
        entry.index === sentinel &&
        write?.op === "i32.const" &&
        write.value > 0 &&
        slot.value + write.value <= length &&
        fill?.op === "sequence.fill" &&
        fill.type === propMap
      ) {
        // Count each use, even if a shared buffer contributes to several bodies.
        cleared += write.value;
        if (cleared > maxClearedFields) {
          unknown = true;
          continue;
        }
        edit = { start: slot.value, count: write.value };
      } else {
        unknown = true;
        continue;
      }
      const inList = edits.get(ops) ?? new Map<number, Edit>();
      edits.set(ops, inList.set(i, edit));
      affected.add(index);
    }
    if (unknown) return mod;
  }
  if (!bound || !reads) return mod;

  const element = { kind: provedEntry === undefined ? "ref_null" : "ref", typeIdx: propEntry } as const;
  const result: M = {
    ...mod,
    types: [
      ...mod.types,
      {
        kind: "struct",
        name: "$ModuleFieldStorage",
        fields: Array.from({ length }, (_, i) => ({
          name: "field" + i,
          type: element,
          mutable: true,
        })),
        superTypeIdx: -1,
        final: true,
      },
    ],
    globals: mod.globals.map((g, i) =>
      i === vector
        ? {
            ...root,
            type: { kind: "ref", typeIdx },
            init: [...Array.from({ length }, () => seed), { op: "record.new", type: typeIdx }],
          }
        : g,
    ),
    functions: [...mod.functions],
  };
  const objects = moduleObjects(result, plan, typeIdx, provedEntry !== undefined);
  const rewrite = projectionRewriter(objects.active ? GLOBAL_AND_OBJECT_USES : GLOBAL_USES, (ops, child) => {
    const row = edits.get(ops);
    const out: NeutralInstr[] = [];
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      const edit = row?.get(i);
      if (!edit) {
        const miss = op.op === "local.get" ? objects.misses.get(op) : undefined;
        if (miss) out.push(...miss);
        else out.push(objects.barrier(ops, i) ?? children(op, child));
      } else if ("slot" in edit) {
        const fast = objects.read(edit.slot, ops[i + 3]);
        if (fast) {
          out.push(fast);
          i += 3;
        } else {
          out.push(op, { op: "record.get", type: typeIdx, field: edit.slot });
          i += 2;
        }
      } else if ("entry" in edit) {
        if (provedEntry !== undefined) out.push(get(edit.entry), { op: "object.non_null" }, set(provedEntry));
        out.push(...bindSlot(typeIdx, plan, 3, provedEntry ?? edit.entry, objects));
        i += 3;
      } else {
        for (let field = edit.start; field < edit.start + edit.count; field++)
          out.push(op, globalGet(sentinel), { op: "record.set", type: typeIdx, field }, ...objects.update(field));
        i += 4;
      }
    }
    return out;
  });
  for (const [index, fn] of mod.functions.entries()) {
    if (!objects.active && !affected.has(index)) continue;
    const body = rewrite(fn.body);
    if (body !== fn.body)
      result.functions[index] = {
        ...fn,
        body,
        locals:
          index === binder && provedEntry !== undefined
            ? [...fn.locals, { name: "boundEntry", type: element }]
            : fn.locals,
      };
  }
  return result;
}
