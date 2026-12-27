// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get, localSet as set } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { denseTail } from "../../../runtime/wasmgc/values/one-step-access-bodies.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { contains, rowsOf, seek, siteAt, type Sought } from "../../../wasm/physical/code-columns.js";
import { literalPropertyKey } from "./literal-property-key.js";
import type { nestedReceiverCandidates } from "./nested-receiver-fields.js";
import type { receiverPrologue } from "./receiver-helper-sites.js";
import { boundFieldValue, type NativeReceiverSlots, type ReceiverReadTargets } from "./receiver-layout-bodies.js";

type Sites = WeakMap<NeutralInstr[], Map<number, number>>;
export interface ReceiverReadPlan {
  prologueEnd: number;
  // A call instruction can be shared by sequences with different operands. Identify the
  // complete read by its instruction array and offset, never just by call identity.
  reads: Sites;
  tails?: Sites;
}

// Limit argument specialization to repeated roots of chains. A plain leaf can
// instead share a compact shape check or feed a typed consumer directly.
function usedAsBase(
  ops: NeutralInstr[],
  i: number,
  mod: PhysicalModuleStorage<NeutralInstr>,
  targets: ReceiverReadTargets,
): boolean {
  const save = ops[i + 1],
    next = ops[i + 2],
    call = ops[i + 5];
  return (
    save?.op === "local.set" &&
    next?.op === "local.get" &&
    next.index === save.index &&
    ops[i + 3]?.op === "global.get" &&
    ops[i + 4]?.op === "i32.const" &&
    call?.op === "call" &&
    physicalFunctionIndex(mod, call.funcIdx) === targets.fused
  );
}

/** The functions that read, and where a body calls them. */
interface ReceiverReadSearch extends ReceiverReadTargets {
  /** The calls that can become a read of the layout. */
  readonly reads: Sought;
  /** Those, and all that decides about them. */
  readonly sites: Sought;
}

export function receiverReadSearch(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  targets: ReceiverReadTargets,
): ReceiverReadSearch {
  const { get, fused } = targets;
  return {
    ...targets,
    reads: seek([], mod, { calls: [get, fused] }),
    sites: seek(["local.set", "local.tee"], mod, { calls: [get, fused, slots.arrays?.tail] }),
  };
}

export function planReceiverReads(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  targets: ReceiverReadSearch,
  prologue: ReturnType<typeof receiverPrologue>,
  fn: WasmFunction<NeutralInstr>,
  params: readonly ValType[],
  frequencies: Map<number, number>,
  nested: ReturnType<typeof nestedReceiverCandidates>,
): ReceiverReadPlan | undefined {
  const saved = prologue?.(fn);
  const receiverLocal = saved?.index;
  if (receiverLocal === undefined && !params.some((p) => p.kind === "anyref")) return;
  if (!contains(fn.body, targets.reads)) return;
  const reads: Sites = new WeakMap();
  let tails: Sites | undefined;
  const candidates: {
    ops: NeutralInstr[];
    start: number;
    base: number;
    key: number;
    tail?: boolean;
  }[] = [];
  const counts = new Map<number, Map<number, number>>();
  const assigned = new Set<number>();
  let writes = 0;
  for (const row of rowsOf(fn.body, targets.sites)) {
    const { ops, i, op } = siteAt(row);
    if (op.op === "local.set" || op.op === "local.tee") {
      if (op.index === receiverLocal) writes++;
      if (op.index < params.length) assigned.add(op.index);
    }
    if (op.op !== "call") continue;
    const target = physicalFunctionIndex(mod, op.funcIdx);
    if (target === slots.arrays?.tail) {
      // Only borrow a slot selected for ordinary reads of this exact receiver.
      const owner = ops[i - 2],
        key = ops[i - 1];
      if (
        owner?.op === "local.get" &&
        owner.index === receiverLocal &&
        key?.op === "global.get" &&
        literalPropertyKey(mod.globals[key.index], slots.hashedString)
      ) {
        candidates.push({ ops, start: i - 2, base: owner.index, key: key.index, tail: true });
      }
      continue;
    }
    const base = ops[i - 3];
    const operand = ops[i - 2];
    const third = ops[i - 1];
    if (base?.op !== "local.get") continue;
    const save = ops[i - 4];
    const literal =
      operand?.op === "global.get"
        ? operand
        : operand?.op === "local.get" && save?.op === "local.set" && save.index === operand.index
          ? ops[i - 5]
          : undefined;
    // The assignment dominates this exact key load. Keep both in the
    // original buffer so the existing slow path receives the same operand.
    if (literal?.op !== "global.get" || !literalPropertyKey(mod.globals[literal.index], slots.hashedString)) continue;
    const key = literal.index;
    if (base.index !== receiverLocal && params[base.index]?.kind !== "anyref") continue;
    // The fused call carries diagnostics. Ordinary Get carries the receiver
    // used by an accessor, which must be the same value as the lookup base.
    if (target === targets.get) {
      if (third?.op !== "local.get" || third.index !== base.index) continue;
    } else if (target !== targets.fused || third?.op !== "i32.const") continue;
    if (base.index !== receiverLocal && !usedAsBase(ops, i, mod, targets)) continue;
    candidates.push({ ops, start: i - 3, base: base.index, key });
    if (base.index !== receiverLocal) {
      let keys = counts.get(base.index);
      if (!keys) counts.set(base.index, (keys = new Map()));
      keys.set(key, (keys.get(key) ?? 0) + 1);
    }
  }
  let eligible = false;
  for (const { ops, start, base, key, tail } of candidates) {
    if (base === receiverLocal) {
      if (writes !== 1) continue;
      if (!tail) frequencies.set(key, (frequencies.get(key) ?? 0) + 1);
    } else if (assigned.has(base) || (counts.get(base)?.get(key) ?? 0) < 2) continue;
    if (forcesMiss()) continue;
    // A tail borrows an ordinary read slot without changing the layout or selecting a method on its own.
    const sites = tail ? (tails ??= new WeakMap()) : reads;
    const row = sites.get(ops) ?? new Map();
    sites.set(ops, row.set(start, key));
    if (!tail) {
      nested.count(key, ops, start);
      eligible = true;
    }
  }
  if (eligible) return { prologueEnd: saved?.end ?? 0, reads, tails };
}

/** A live, non-null data value is stable across both reads of the tail expression.
 * Nothing between the two reads can run JS. On a miss retain the original probe. */
export function boundTail(
  slots: NativeReceiverSlots,
  layout: number,
  slot: number,
  value: number,
  params: number,
  locals: LocalDef[],
  fallback: NeutralInstr[],
): NeutralInstr {
  const tail = denseTail(slots.arrays!.dense, value, params + locals.length);
  locals.push(...tail.locals);
  return {
    op: "block",
    blockType: { kind: "val", type: { kind: "anyref" } },
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [...boundFieldValue(slots, get(layout), slot), set(value), ...tail.body, { op: "br", depth: 1 }],
      },
      ...fallback,
    ],
  };
}
