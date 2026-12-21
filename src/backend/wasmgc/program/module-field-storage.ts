// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get, localSet as set } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { inspectReceiverSites } from "./receiver-helper-sites.js";

export interface ModuleFieldStorage {
  readonly vector: number;
  readonly length: number;
  readonly sentinel: number;
  readonly binder: number;
}

type Children = (op: Instr, visit: (ops: Instr[]) => Instr[]) => Instr;
const empty = { kind: "empty" } as const;
const global = (index: number): Instr => ({ op: "global.get", index });
const maxFields = 128;
const maxClearedFields = 384;

function bindSlot(typeIdx: number, plan: ModuleFieldStorage, index: number, entry: number): Instr[] {
  let dispatch: Instr[] = [
    get(index),
    { op: "br_table", targets: Array.from({ length: plan.length }, (_, i) => i), defaultDepth: plan.length },
  ];
  for (let fieldIdx = 0; fieldIdx < plan.length; fieldIdx++)
    dispatch = [
      { op: "block", blockType: empty, body: dispatch },
      global(plan.vector),
      get(entry),
      { op: "struct.set", typeIdx, fieldIdx },
      { op: "br", depth: plan.length - fieldIdx },
    ];
  // An out-of-range slot still traps, as array.set did.
  return [
    { op: "block", blockType: empty, body: [{ op: "block", blockType: empty, body: dispatch }, { op: "unreachable" }] },
  ];
}

type Edit = { readonly end: number; readonly body: Instr[] };

// The binder must test the same saved descriptor before its only publication.
// These intervening operations can only read its flags and branch away.
function checkedEntry(ops: Instr[], i: number, entry: number, propEntry: number): boolean {
  const [save, isNull, miss, load, flags, mask, and, reject] = ops.slice(i - 8, i);
  return (
    i >= 8 &&
    save?.op === "local.tee" &&
    save.index === entry &&
    isNull?.op === "ref.is_null" &&
    miss?.op === "br_if" &&
    load?.op === "local.get" &&
    load.index === entry &&
    flags?.op === "struct.get" &&
    flags.typeIdx === propEntry &&
    mask?.op === "i32.const" &&
    and?.op === "i32.and" &&
    reject?.op === "br_if"
  );
}

/** Finish storage only after the consumers of the original array idioms.
 * The private struct holds the exact same descriptor references. Root resets
 * mutate its fields in place and the binder still publishes before any JS call. */
export function lowerModuleFieldStorage<M extends PhysicalModuleStorage>(
  mod: M,
  plan: ModuleFieldStorage,
  propMap: number,
  propEntry: number,
  children: Children,
): M {
  const { vector, sentinel, binder, length } = plan;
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
    array?.op !== "array.new" ||
    array.typeIdx !== propMap ||
    sentinel >= vector ||
    unresolved?.mutable !== false ||
    unresolved.type.kind !== "ref" ||
    unresolved.type.typeIdx !== propEntry ||
    mod.exports.some(({ desc }) => desc.kind === "global" && desc.index === vector)
  )
    return mod;

  const uses = (op: Instr) => (op.op === "global.get" || op.op === "global.set") && op.index === vector;
  let unknown = false;
  const inspectInitializer = (body: Instr[]) =>
    walkInstructionDag(body, (op) => {
      unknown ||= uses(op);
    });
  for (const g of mod.globals) inspectInitializer(g.init);
  for (const e of mod.elements) inspectInitializer(e.offset);
  if (unknown) return mod;

  const types = indexPhysicalTypes(mod.types).entries;
  const typeIdx = types.length;
  const edits = new WeakMap<Instr[], Map<number, Edit>>();
  const affected = new Set<number>();
  let bound = false;
  let provedEntry: number | undefined;
  let cleared = 0;
  let reads = 0;
  const valid = (slot: Instr | undefined): slot is Extract<Instr, { op: "i32.const" }> =>
    slot?.op === "i32.const" && slot.value >= 0 && slot.value < length;
  for (const [index, fn] of mod.functions.entries()) {
    inspectReceiverSites(fn, (ops, i, op) => {
      if (unknown || !uses(op)) return;
      if (op.op !== "global.get") {
        unknown = true;
        return;
      }
      const [slot, entry, write, fill] = ops.slice(i + 1, i + 5);
      let edit: Edit;
      if (valid(slot) && entry?.op === "array.get" && entry.typeIdx === propMap) {
        reads++;
        edit = { end: i + 3, body: [op, { op: "struct.get", typeIdx, fieldIdx: slot.value }] };
      } else if (
        index === binder &&
        !bound &&
        slot?.op === "local.get" &&
        slot.index === 3 &&
        entry?.op === "local.get" &&
        write?.op === "array.set" &&
        write.typeIdx === propMap
      ) {
        bound = true;
        const sig = types[fn.typeIdx]?.definition;
        if (sig?.kind === "func" && checkedEntry(ops, i, entry.index, propEntry)) {
          provedEntry = sig.params.length + fn.locals.length;
          edit = {
            end: i + 4,
            body: [
              get(entry.index),
              { op: "ref.as_non_null" },
              set(provedEntry),
              ...bindSlot(typeIdx, plan, slot.index, provedEntry),
            ],
          };
        } else {
          edit = { end: i + 4, body: bindSlot(typeIdx, plan, slot.index, entry.index) };
        }
      } else if (
        valid(slot) &&
        entry?.op === "global.get" &&
        entry.index === sentinel &&
        write?.op === "i32.const" &&
        write.value > 0 &&
        slot.value + write.value <= length &&
        fill?.op === "array.fill" &&
        fill.typeIdx === propMap
      ) {
        // Count each use, even if a shared buffer contributes to several bodies.
        cleared += write.value;
        if (cleared > maxClearedFields) {
          unknown = true;
          return;
        }
        edit = {
          end: i + 5,
          body: Array.from({ length: write.value }, (_, offset): Instr[] => [
            op,
            entry,
            { op: "struct.set", typeIdx, fieldIdx: slot.value + offset },
          ]).flat(),
        };
      } else {
        unknown = true;
        return;
      }
      const row = edits.get(ops) ?? new Map<number, Edit>();
      edits.set(ops, row.set(i, edit));
      affected.add(index);
    });
    if (unknown) return mod;
  }
  if (!bound || !reads) return mod;

  const element = { kind: provedEntry === undefined ? "ref_null" : "ref", typeIdx: propEntry } as const;
  const memo = new WeakMap<Instr[], Instr[]>();
  function rewrite(ops: Instr[]): Instr[] {
    const known = memo.get(ops);
    if (known) return known;
    const out: Instr[] = [];
    memo.set(ops, out);
    const row = edits.get(ops);
    for (let i = 0; i < ops.length; i++) {
      const edit = row?.get(i);
      if (edit) {
        out.push(...edit.body);
        i = edit.end - 1;
      } else out.push(children(ops[i]!, rewrite));
    }
    return out;
  }

  return {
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
            init: [...Array.from({ length }, () => seed), { op: "struct.new", typeIdx }],
          }
        : g,
    ),
    functions: mod.functions.map((fn, i) =>
      affected.has(i)
        ? {
            ...fn,
            body: rewrite(fn.body),
            locals:
              i === binder && provedEntry !== undefined
                ? [...fn.locals, { name: "boundEntry", type: element }]
                : fn.locals,
          }
        : fn,
    ),
  };
}
