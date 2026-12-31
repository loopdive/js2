// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10402) In a large, call-heavy function the native code of even a small branch can be expensive
// with thousands of reference slots. Reuse local slots first. Then give rarely accessed references
// of one nullable type a private sequence per activation. Its default null is the local's own default.
import { atPosition, type LocalDef, type ValType } from "../model/instructions.js";
import type { ArrayTypeDef } from "../model/module-records.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import {
  type CodeEntry,
  type PackedCode,
  type PackedFunction,
  type PackedStorage,
  withChangedLists,
} from "./packed-code.js";
import { accessedLocal } from "./packed-lists.js";
import { shareFunctionLocals, slotKind } from "./shared-locals.js";
import { indexPhysicalTypes, physicalFunctionSignatures } from "./type-layout.js";

// The startup replay in #10402 measured the trade-off between extra accesses and a smaller frame.
// Keep the common case free of heap traffic, including small functions with many unused slots.
const LARGE_FRAME = 4096;
const LARGE_BODY = 65_536;
const MIN_GROUP = 256;
const KEEP_AFTER = 32;
// Leave space for the additional instructions. These are counts of emitted operations, not DAG rows.
const BODY_BUDGET = 1 << 20;

/** A shared list occurs once for every path to it. An inner list follows all its parents in this order. */
function accesses(code: PackedCode, fn: PackedFunction, parameters: number) {
  const count = new Uint32Array(parameters + fn.locals.length);
  const occurrences = new Map([[fn.list, 1]]);
  let size = 0;
  for (const list of [...code.innerFirst(fn.list)].reverse()) {
    const copies = occurrences.get(list)!;
    size += copies * (code.end(list) - code.start(list));
    if (size > BODY_BUDGET) return;
    for (let row = code.start(list); row < code.end(list); row++) {
      const local = accessedLocal(code, row);
      if (local !== undefined) count[local]! += copies;
      else for (const child of code.nestedIn(row)) occurrences.set(child, (occurrences.get(child) ?? 0) + copies);
    }
  }
  return { count, size };
}

function groupsOf(code: PackedCode, fn: PackedFunction, parameters: number): number[][] {
  const usage = accesses(code, fn, parameters);
  if (!usage || usage.size < LARGE_BODY) return [];
  const groups = new Map<string, number[]>();
  fn.locals.forEach(({ type }, at) => {
    if (type.kind !== "ref_null" && type.kind !== "anyref" && type.kind !== "eqref") return;
    const local = parameters + at;
    if (usage.count[local]! > KEEP_AFTER) return;
    const key = slotKind(type);
    const group = groups.get(key);
    if (group) group.push(local);
    else groups.set(key, [local]);
  });
  const moved = [...groups.values()].filter((group) => group.length >= MIN_GROUP);
  // Each array needs three operations and each access adds at most five (local.tee).
  let cost = usage.size + 3 * moved.length;
  for (const group of moved) for (const local of group) cost += 5 * usage.count[local]!;
  return cost <= BODY_BUDGET ? moved : [];
}

interface Slot {
  type: number;
  storage: number;
  scratch: number;
  index: number;
}

/** Nothing calls out or branches between saving the operand and storing it, so each type needs one scratch. */
function access(code: PackedCode, row: number, { type, storage, scratch, index }: Slot): NeutralInstr[] {
  const read = code.is(row, "local.get");
  const position = code.position(row);
  const ops: NeutralInstr[] = [];
  if (!read) ops.push({ op: "local.set", index: scratch });
  ops.push({ op: "local.get", index: storage }, { op: "i32.const", value: index });
  if (!read) ops.push({ op: "local.get", index: scratch });
  ops.push({ op: read ? "sequence.get" : "sequence.set", type, inBounds: true });
  if (code.is(row, "local.tee")) ops.push({ op: "local.get", index: scratch });
  return position ? ops.map((op) => atPosition(op, position)) : ops;
}

function reducedFrame(
  code: PackedCode,
  fn: PackedFunction,
  parameters: number,
  arrayOf: (element: ValType) => number,
): PackedFunction {
  const groups = groupsOf(code, fn, parameters);
  if (!groups.length) return fn;
  const slots = new Map<number, Slot>();
  const locals: LocalDef[] = [];
  const start: NeutralInstr[] = [];
  for (const group of groups) {
    const element = fn.locals[group[0]! - parameters]!.type;
    const type = arrayOf(element);
    const scratch = parameters + locals.length;
    const storage = scratch + 1;
    locals.push(
      { name: "saved_" + scratch, type: element },
      { name: "frame_" + storage, type: { kind: "ref_null", typeIdx: type } },
    );
    start.push(
      { op: "i32.const", value: group.length },
      { op: "sequence.new_default", type },
      { op: "local.set", index: storage },
    );
    group.forEach((local, index) => slots.set(local, { type, storage, scratch, index }));
  }
  const kept = new Map<number, number>();
  fn.locals.forEach((local, at) => {
    if (slots.has(parameters + at)) return;
    kept.set(parameters + at, parameters + locals.length);
    locals.push(local);
  });
  // Preserve local-free early returns, including the readiness test recognized by withoutFinishedSetups.
  const usesStorage = code.holding((row) => code.isLocalAccess(row) && slots.has(code.word(row, 0)));
  const list = withChangedLists(
    code,
    fn.list,
    () => true,
    (part, keep) => {
      const out: CodeEntry[] = [];
      let pending = part === fn.list;
      for (let row = code.start(part); row < code.end(part); row++) {
        const local = accessedLocal(code, row);
        if (pending && (local !== undefined ? slots.has(local) : code.nestedIn(row).some(usesStorage))) {
          out.push(...start);
          pending = false;
        }
        if (local === undefined || local < parameters) out.push(keep(row));
        else {
          const slot = slots.get(local);
          if (slot) out.push(...access(code, row, slot));
          else out.push({ of: row, first: kept.get(local)! });
        }
      }
      return out;
    },
  );
  return { ...fn, list, locals };
}

/** For the closed WasmGC program, before counting stack depth and trying its start. */
export function compactReferenceFrames<M extends PackedStorage>(module: M, reuseLargeSlots = false): M {
  const large = (fn: PackedFunction) => fn.locals.length >= LARGE_FRAME;
  if (!module.functions.some(large)) return module;
  const { entries } = indexPhysicalTypes(module.types);
  const signature = physicalFunctionSignatures(entries, "expected a function signature");
  const arrays: ArrayTypeDef[] = [];
  const byElement = new Map<string, number>();
  const arrayOf = (element: ValType): number => {
    const key = slotKind(element);
    const found = byElement.get(key);
    if (found !== undefined) return found;
    const index = entries.length + arrays.length;
    byElement.set(key, index);
    arrays.push({ kind: "array", name: "frame_" + index, element, mutable: true });
    return index;
  };
  let changed = false;
  const functions = module.functions.map((fn) => {
    if (!large(fn)) return fn;
    const parameters = signature(fn.typeIdx).params.length;
    // Quick builds skip the module-wide slot pass. Sharing just this frame can already make it small enough.
    const shared = reuseLargeSlots ? shareFunctionLocals(module.code, fn, parameters) : fn;
    const result = large(shared) ? reducedFrame(module.code, shared, parameters, arrayOf) : shared;
    changed ||= result !== fn;
    return result;
  });
  if (!changed) return module;
  return { ...module, types: arrays.length ? [...module.types, ...arrays] : module.types, functions };
}
