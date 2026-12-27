// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get, localSet as set, globalGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { GlobalDef } from "../../../wasm/model/module-records.js";
import type { LoweredInstr, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { CodeEntry, Packed, PackedCode, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { listRewriter } from "../../../wasm/physical/packed-lists.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import { isPayloadStore } from "./literal-property-key.js";
import { type FieldComparison, moduleObjects } from "./module-object-fields.js";

export interface ModuleFieldStorage {
  readonly fields: readonly { key: number }[];
  readonly object: number;
  readonly propMap: number;
  readonly propEntry: number;
  readonly hashedString: number;
  readonly vector: number;
  readonly length: number;
  readonly sentinel: number;
  readonly binder: number;
}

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
function checkedEntry(code: PackedCode, start: number, row: number, entry: number, propEntry: number): boolean {
  const at = row - 8;
  return (
    at >= start &&
    code.is(at, "local.tee", entry) &&
    code.is(at + 1, "object.is_null") &&
    code.is(at + 2, "br_if") &&
    code.is(at + 3, "local.get", entry) &&
    code.is(at + 4, "record.get", propEntry) &&
    code.is(at + 5, "i32.const") &&
    code.is(at + 6, "i32.and") &&
    code.is(at + 7, "br_if")
  );
}

/** The places of the vector that a plan can put into a record: what each use of it becomes, by row. */
interface VectorEdits {
  readonly edits: ReadonlyMap<number, Edit>;
  readonly affected: ReadonlySet<number>;
  readonly comparisons: readonly FieldComparison[];
  /** The new local for the entry that the binder has tested, if it does. */
  readonly provedEntry: number | undefined;
}

/** What the code does with the vector, unless something in it is not a known read, reset or binding. */
function vectorEdits(mod: PackedStorage, plan: ModuleFieldStorage): VectorEdits | undefined {
  const { vector, sentinel, binder, length, propMap, propEntry } = plan;
  const { code } = mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const edits = new Map<number, Edit>();
  const affected = new Set<number>();
  const comparisons: FieldComparison[] = [];
  const isUse = (row: number) => code.is(row, "global.get", vector) || code.is(row, "global.set", vector);
  const uses = code.holding(isUse);
  let bound = false;
  let provedEntry: number | undefined;
  let cleared = 0;

  const editOf = (index: number, row: number, start: number, end: number): Edit | undefined => {
    if (!code.is(row, "global.get")) return;
    const isAt = (at: number, op: LoweredInstr["op"], word?: number) => row + at < end && code.is(row + at, op, word);
    const slot = isAt(1, "i32.const") ? code.word(row + 1, 0) : -1;
    const isSlot = slot >= 0 && slot < length;
    if (isSlot && isAt(2, "sequence.get", propMap)) {
      const comparison = fieldComparison(mod, plan, row, end);
      if (comparison) comparisons.push(comparison);
      return { slot };
    }
    if (
      index === binder &&
      !bound &&
      isAt(1, "local.get", 3) &&
      isAt(2, "local.get") &&
      isAt(3, "sequence.set", propMap)
    ) {
      bound = true;
      const entry = code.word(row + 2, 0);
      const fn = mod.functions[index]!;
      const signature = types[fn.typeIdx]?.definition;
      if (signature?.kind === "func" && checkedEntry(code, start, row, entry, propEntry))
        provedEntry = signature.params.length + fn.locals.length;
      return { entry };
    }
    const count = isAt(3, "i32.const") ? code.word(row + 3, 0) : 0;
    if (!isSlot || !isAt(2, "global.get", sentinel) || count <= 0 || slot + count > length) return;
    if (!isAt(4, "sequence.fill", propMap)) return;
    // Count each use, even if a shared buffer contributes to several bodies.
    cleared += count;
    return cleared > maxClearedFields ? undefined : { start: slot, count };
  };

  for (const [index, { list }] of mod.functions.entries()) {
    if (!uses(list)) continue;
    affected.add(index);
    for (const inner of code.innerFirst(list)) {
      const [start, end] = [code.start(inner), code.end(inner)];
      for (let row = start; row < end; row++) {
        if (!isUse(row)) continue;
        const edit = editOf(index, row, start, end);
        if (!edit) return;
        edits.set(row, edit);
      }
    }
  }
  const isRead = [...edits.values()].some((edit) => "slot" in edit);
  return bound && isRead ? { edits, affected, comparisons, provedEntry } : undefined;
}

/**
 * The comparison that the read in `row` feeds, as `lowerBoundFieldReads` writes it: a payload that is an object is
 * compared at once, any other comes from the local again and asks the binder where it is missing.
 */
function fieldComparison(
  mod: PackedStorage,
  { fields, object, binder }: ModuleFieldStorage,
  row: number,
  end: number,
): FieldComparison | undefined {
  const { code } = mod;
  const [payload, save, test, branch] = [row + 3, row + 4, row + 5, row + 6];
  if (branch >= end || !code.is(save, "local.tee") || !code.is(test, "object.is", object) || !code.is(branch, "if"))
    return;
  const other = code.nestedIn(branch)[1];
  const block = other === undefined || code.isEmpty(other) ? -1 : code.start(other) + 1;
  if (block < 0 || block >= code.end(other!) || !code.is(block, "block")) return;
  const read = code.nestedIn(block)[0]!;
  const fallback = code.start(read);
  if (code.end(read) - fallback !== 7) return;
  const slot = code.word(row + 1, 0);
  const isRead =
    code.is(fallback, "local.get", code.word(save, 0)) &&
    code.is(fallback + 1, "br_on_non_null") &&
    code.is(fallback + 3, "global.get", fields[slot]!.key) &&
    rowCallMatcher(mod)(fallback + 6, binder);
  return isRead ? { slot, payload, fallback } : undefined;
}

/** Finish storage only after the consumers of the original array idioms.
 * The private struct holds the exact same descriptor references. Root resets
 * mutate its fields in place and the binder still publishes before any JS call. */
export function lowerModuleFieldStorage<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  plan: ModuleFieldStorage,
): Packed<M> {
  const { vector, sentinel, binder, length, propMap, propEntry } = plan;
  if (length < 1 || length > maxFields || mod.imports.length) return mod;
  const { code } = mod;
  const globals = mod.globals as GlobalDef<NeutralInstr>[];
  const root = globals[vector];
  if (!root || root.mutable || root.type.kind !== "ref" || root.type.typeIdx !== propMap) return mod;
  const [seed, count, array] = root.init;
  const unresolved = globals[sentinel];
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
  const isUse = (op: LoweredInstr) => (op.op === "global.get" || op.op === "global.set") && op.index === vector;
  if (globals.some(({ init }) => init.some(isUse)) || mod.elements.some(({ offset }) => offset.some(isUse))) return mod;

  const found = vectorEdits(mod, plan);
  if (!found) return mod;
  const { edits, affected, comparisons, provedEntry } = found;
  const typeIdx = indexPhysicalTypes(mod.types).entries.length;
  const element = { kind: provedEntry === undefined ? "ref_null" : "ref", typeIdx: propEntry } as const;
  const result: Packed<M> = {
    ...mod,
    types: [
      ...mod.types,
      {
        kind: "struct",
        name: "$ModuleFieldStorage",
        fields: Array.from({ length }, (_, i) => ({ name: "field" + i, type: element, mutable: true })),
        superTypeIdx: -1,
        final: true,
      },
    ],
    globals: globals.map((g, i) =>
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
  const objects = moduleObjects(result, plan, typeIdx, provedEntry !== undefined, comparisons);
  /** Writes to `out` what an edit makes of the rows from `row` on, and answers the row behind them. */
  const apply = (edit: Edit, row: number, end: number, out: CodeEntry[]): number => {
    if ("slot" in edit) {
      const fast = row + 3 < end ? objects.read(edit.slot, row + 3) : undefined;
      if (fast) out.push(fast);
      else out.push(row, { op: "record.get", type: typeIdx, field: edit.slot });
      return fast ? row + 4 : row + 3;
    }
    if ("entry" in edit) {
      if (provedEntry !== undefined) out.push(get(edit.entry), { op: "object.non_null" }, set(provedEntry));
      out.push(...bindSlot(typeIdx, plan, 3, provedEntry ?? edit.entry, objects));
      return row + 4;
    }
    for (let field = edit.start; field < edit.start + edit.count; field++)
      out.push(row, globalGet(sentinel), { op: "record.set", type: typeIdx, field }, ...objects.update(field));
    return row + 5;
  };
  /** With projected objects also the misses of their reads and the writes that can end a projection. */
  const isSought = (row: number) =>
    edits.has(row) || (objects.active && (objects.misses.has(row) || isPayloadStore(code, row, propEntry)));
  const rewrite = listRewriter(code, isSought, (list, child) => {
    const end = code.end(list);
    const out: CodeEntry[] = [];
    for (let row = code.start(list); row < end; ) {
      const edit = edits.get(row);
      if (edit) {
        row = apply(edit, row, end, out);
        continue;
      }
      const miss = objects.misses.get(row);
      if (miss) out.push(...miss);
      else out.push(objects.barrier(row) ?? code.withNested(row, child));
      row++;
    }
    return out;
  });
  for (const [index, fn] of mod.functions.entries()) {
    if (!objects.active && !affected.has(index)) continue;
    const list = rewrite(fn.list);
    if (list === fn.list) continue;
    const holdsEntry = index === binder && provedEntry !== undefined;
    const locals = holdsEntry ? [...fn.locals, { name: "boundEntry", type: element }] : fn.locals;
    result.functions[index] = { ...fn, list, locals };
  }
  return result;
}
