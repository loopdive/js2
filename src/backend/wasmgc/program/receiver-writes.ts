// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSlotTable,
  localTee as tee,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { keptList, rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { mayContain, rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes, physicalTypeDefinition } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { descriptorValueStore, literalPropertyKey } from "./literal-property-key.js";
import { literalOperands, receiverPrologue } from "./receiver-helper-sites.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";
import type { HelperLookup } from "./receiver-helper-lookup.js";

type Children = (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

// Keep the four evaluated Set arguments intact. The literal and own-only slot are
// a prediction. A cached Get can point into a prototype and is never a write proof.
function writeBody(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  lookup: HelperLookup,
  setter: number,
  typeIdx: number,
  fixed?: { readonly slot: number; readonly fallback: number; readonly key: number | undefined },
): WasmFunction<NeutralInstr> {
  const { receiver, resolved, direct } = lookup;
  const { at, locals } = localSlotTable(6, {
    owner: { name: "owner", type: nullableRef(receiver) },
    entry: { name: "entry", type: nullableRef(slots.propEntry) },
  });
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  const eqz: NeutralInstr = { op: "i32.eqz" };
  return {
    name: fixed ? "__set_layout_own_slot_" + fixed.slot : "__set_layout_own",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          // Both base and receiver came from the same local with only loads between them.
          get(0),
          { op: "object.is", type: receiver },
          eqz,
          miss,
          get(0),
          { op: "object.as", type: receiver },
          tee(at.owner),
          { op: "record.get", type: slots.object, field: OBJECT_FIELD.flags },
          miss,
          { op: "global.get", index: slots.state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(1),
          { op: "object.is", type: slots.hashedString },
          eqz,
          miss,
          get(1),
          { op: "object.as", type: slots.hashedString },
          get(4),
          { op: "object.same" },
          eqz,
          miss,
          // Inspect the own-only slot after all RHS effects. Retirement clears
          // the live vector in place; a null slot is a cached own miss.
          get(at.owner),
          { op: "record.get", type: receiver, field: resolved },
          fixed ? n(fixed.slot) : get(5),
          { op: "sequence.get", type: receiverViewType(slots) },
          tee(at.entry),
          { op: "object.is_null" },
          miss,
          get(at.entry),
          { op: "record.get", type: slots.propEntry, field: PROP_ENTRY_FIELD.flags },
          n(flags.tombstone),
          { op: "i32.and" },
          fixed
            ? miss
            : ifEmpty([
                get(at.owner),
                get(1),
                get(4),
                get(5),
                { op: "call", funcIdx: direct },
                tee(at.entry),
                { op: "object.is_null" },
                { op: "br_if", depth: 1 },
              ]),
          ...maskOwnDataEntryFlags(slots.propEntry, at.entry, true),
          n(flags.writable),
          { op: "i32.ne" },
          miss,
          // The closed GC projection already represents the RHS as anyref.
          get(at.entry),
          get(2),
          descriptorValueStore(mod, slots, fixed?.key),
          n(1),
          { op: "return" },
        ],
      },
      get(0),
      get(1),
      get(2),
      get(3),
      // A variant retries only native guards before running the shared refill
      // or original setter. No argument evaluation or JS is repeated.
      ...(fixed ? [get(4), get(5)] : []),
      { op: "call", funcIdx: fixed?.fallback ?? setter },
    ],
  };
}

export interface ReceiverOwnSetter {
  readonly target: number;
  readonly makeSlot: (slot: number) => WasmFunction<NeutralInstr>;
}

/** Reserve only already selected literal keys on a saved method receiver.
 * Re-match the complete operand sequence after compact constructor selection. */
export function planReceiverWrites(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  indices: ReadonlyMap<number, number>,
  reserve: (key: number, parent: boolean) => number,
) {
  const setter = slots.records?.set;
  if (setter === undefined || mod.imports.length) return;
  const sig = physicalTypeDefinition(mod.types, mod.functions[setter]!.typeIdx);
  if (
    sig?.kind !== "func" ||
    sig.params.length !== 4 ||
    sig.params.some((p) => p.kind !== "anyref") ||
    sig.results.length !== 1 ||
    sig.results[0]?.kind !== "i32"
  )
    return;
  const prologue = receiverPrologue(mod, slots);
  const sought = seek([], mod, { calls: [setter] });
  const cells = new Map<number, number>();
  const plans = new Map<number, (ops: NeutralInstr[], i: number) => number | undefined>();
  for (const [index, fn] of mod.functions.entries()) {
    const saved = prologue?.(fn)?.index;
    if (saved === undefined) continue;
    const sites = rowsOf(fn.body, sought);
    if (!sites.length) continue;
    const literalOf = literalOperands(fn);
    const predict = (ops: NeutralInstr[], i: number) => {
      const base = ops[i - 4],
        key = ops[i - 3],
        value = ops[i - 2],
        owner = ops[i - 1];
      if (
        base?.op !== "local.get" ||
        base.index !== saved ||
        owner?.op !== "local.get" ||
        owner.index !== base.index ||
        (value?.op !== "local.get" && value?.op !== "global.get" && value?.op !== "object.null")
      )
        return;
      return literalOf(key);
    };
    for (const row of sites) {
      const { ops, i, op } = siteAt(row);
      if (op.op !== "call") continue;
      const key = predict(ops, i);
      // The receiver read planner authenticated every global in indices.
      if (key === undefined || !indices.has(key)) continue;
      cells.set(key, reserve(key, false));
      plans.set(index, predict);
    }
  }
  if (!plans.size) return;
  return function apply<M extends PhysicalModuleStorage<NeutralInstr>>(
    complete: M,
    lookup: HelperLookup,
    children: Children,
    publish?: (setter: ReceiverOwnSetter) => void,
  ): M {
    if (lookup.direct < 0) return complete;
    const functions = [...complete.functions];
    const write = functions.length;
    let used = false;
    const sought = seek([], complete, { calls: [setter] });
    for (const [index, predict] of plans) {
      const fn = functions[index]!;
      const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
      const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
        if (!mayContain(ops, sought)) return ops;
        const previous = memo.get(ops);
        if (previous) return previous;
        const out: NeutralInstr[] = [];
        memo.set(ops, out);
        for (const [i, op] of ops.entries()) {
          if (op.op === "call" && physicalFunctionIndex(complete, op.funcIdx) === setter) {
            const key = predict(ops, i);
            const slot = key === undefined ? undefined : cells.get(key);
            if (
              key !== undefined &&
              slot !== undefined &&
              literalPropertyKey(complete.globals[key], slots.hashedString) &&
              !forcesMiss()
            ) {
              out.push({ op: "global.get", index: key }, { op: "object.as", type: slots.hashedString }, n(slot), {
                ...op,
                funcIdx: write,
              });
              used = true;
              continue;
            }
          }
          out.push(children(op, rewrite));
        }
        return out;
      };
      functions[index] = withBody(fn, rewrite(fn.body));
    }
    if (!used) return complete;
    const typeIdx = indexPhysicalTypes(complete.types).entries.length;
    const types = [...complete.types];
    types.push({
      kind: "func",
      params: [...sig.params, nullableRef(slots.hashedString), { kind: "i32" }],
      results: sig.results,
    });
    functions.push(writeBody(complete, slots, lookup, setter, typeIdx));
    // Only the specialized body reads a constant own slot. Never
    // attribute its key to the shared refill or general setter.
    const fixedKeys = new Map<number, number | undefined>();
    for (const [key, slot] of cells)
      fixedKeys.set(slot, fixedKeys.has(slot) || lookup.ownSlot(key) !== slot ? undefined : key);
    publish?.({
      target: write,
      makeSlot: (slot) =>
        writeBody(complete, slots, lookup, setter, typeIdx, { slot, fallback: write, key: fixedKeys.get(slot) }),
    });
    return { ...complete, types, functions };
  };
}

/** Specialize exact calls to the registered setter only after the other
 * consumers of its original ABI. The shared helper handles all cold exits
 * with the same evaluated inputs, including a tombstone that needs refill. */
export function specializeReceiverOwnWrites<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  setter: ReceiverOwnSetter,
  size: number,
): M {
  const candidate = (op: NeutralInstr, previous: NeutralInstr | undefined) => {
    if (
      op.op !== "call" ||
      previous?.op !== "i32.const" ||
      previous.value < 0 ||
      previous.value >= size ||
      physicalFunctionIndex(mod, op.funcIdx) !== setter.target
    )
      return;
    return previous.value;
  };
  const counts = new Map<number, number>();
  const writes = seek([], mod, { calls: [setter.target] });
  for (const caller of mod.functions)
    for (const row of rowsOf(caller.body, writes)) {
      const { ops, i, op } = siteAt(row);
      const field = candidate(op, ops[i - 1]);
      if (field !== undefined) counts.set(field, (counts.get(field) ?? 0) + 1);
    }
  const selected = [...counts]
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 24);
  if (!selected.length) return mod;

  const targets = new Map<number, number>();
  const extra = selected.map(([field], i) => {
    targets.set(field, mod.functions.length + i);
    return setter.makeSlot(field);
  });

  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
    if (!mayContain(ops, writes)) return ops;
    const known = memo.get(ops);
    if (known) return known;
    const rewritten = keptList(
      ops,
      ops.map((op, i): NeutralInstr => {
        const field = candidate(op, ops[i - 1]);
        const target = field === undefined ? undefined : targets.get(field);
        if (target !== undefined && op.op === "call") return { ...op, funcIdx: target };
        return rewriteChildren(op, rewrite);
      }),
    );
    memo.set(ops, rewritten);
    return rewritten;
  }

  return {
    ...mod,
    functions: [...mod.functions.map((caller) => withBody(caller, rewrite(caller.body))), ...extra],
  };
}
