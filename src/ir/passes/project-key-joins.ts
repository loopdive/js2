// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A private builder can reduce a join without creating a key list. */
import { outlives } from "../analysis/loop-slots.js";
import { slotSsaOf } from "../analysis/slot-ssa.js";
import { calledIntrinsic } from "../core/node-questions.js";
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrInstrForLoop, type IrValueId } from "../core/nodes.js";
import { statementIf, writeSlot } from "../core/statements.js";
import { realmCall } from "../program/dynamic-realm-calls.js";
import { CARRIER, booleanOf } from "../program/dynamic-value-types.js";
import { walksList } from "../program/enumerable-counts.js";
import { rewriteBlocks } from "./rewriting.js";
import { NewValues } from "./new-values.js";

/** Only the projected accumulator may be observed on exit, including a later outer iteration. */
export function privateKeyJoin(fn: IrFunction, loop: IrInstrForLoop, slot: number) {
  const ssa = slotSsaOf(fn);
  if (!ssa) return false;
  const inside = new Set<IrInstr>();
  const written = new Set<number>();
  let appends = 0;
  forEachInstrDeep(loop, (i) => {
    inside.add(i);
    if (i.kind !== "slot.write") return;
    if (i.slotIndex === slot) appends++;
    else written.add(i.slotIndex);
  });
  if (appends !== 2) return false;
  for (const local of written) if (outlives(local, loop, inside, fn, ssa)) return false;
  return true;
}

function takeJoin(counts: Uint32Array, loop: IrInstrForLoop, slot: number, out: IrInstr[]) {
  const [keys, length, start, init] = out.slice(-4);
  if (
    keys?.kind !== "call" ||
    calledIntrinsic(keys) !== "js.object.for-in-keys" ||
    length?.kind !== "call" ||
    calledIntrinsic(length) !== "js.object.key-list-length" ||
    length.args[0] !== keys.result ||
    start?.kind !== "const" ||
    start.value.kind !== "i32" ||
    start.value.value !== 0 ||
    init?.kind !== "slot.write" ||
    init.value !== start.result ||
    init.slotIndex === slot ||
    !walksList(loop, init.slotIndex, length.result!, keys.result!)
  )
    return;
  if (counts[keys.result!] !== 2 || counts[length.result!] !== 1 || counts[start.result!] !== 1) return;
  const original = out.splice(-4);
  original.push(loop);
  return { original, owner: keys.args[0]! };
}

export function projectKeyJoin(
  counts: Uint32Array,
  loop: IrInstrForLoop,
  slot: number,
  fresh: NewValues,
  out: IrInstr[],
) {
  const match = takeJoin(counts, loop, slot, out);
  if (!match) return false;
  const { original, owner } = match;
  const size = fresh.number({ kind: "slot.read", slotIndex: slot }, loop, out);
  const prefix = fresh.word({ kind: "unary", op: "i32.trunc_sat_f64_u", rand: size }, loop, out);
  const result = fresh.next(),
    hit = fresh.next();
  out.push(realmCall("js.object.try-joined-key-length", [owner, prefix], result));
  out.push(booleanOf("i32.ge_s", result, fresh.constantWord(0, loop, out), hit));
  const then: IrInstr[] = [];
  const total = fresh.number({ kind: "unary", op: "f64.convert_i32_s", rand: result }, loop, then);
  then.push(writeSlot(slot, total));
  out.push(statementIf(hit, then, original));
  return true;
}

/** Preserve the entire original list walk as the miss arm. Only an empty prefix
 * and a verified literal layout can return a prepared string. */
export function joinedKeyText(
  fn: IrFunction,
  slot: number,
  plan: { counts: Uint32Array; joins: ReadonlySet<IrValueId> },
) {
  const fresh = new NewValues(fn.valueCount);
  const blocks = rewriteBlocks(fn, (loop, out) => {
    if (loop.kind === "for.loop" && loop.joinsTruthyKeys && plan.joins.has(loop.condValue)) {
      const match = takeJoin(plan.counts, loop, slot, out);
      if (match) {
        const prefix = fresh.define({ kind: "slot.read", slotIndex: slot }, CARRIER, loop, out);
        const value = loop.joinsTruthyKeys;
        const selector = value.charCodeAt(0) | (value.length === 2 ? value.charCodeAt(1) << 16 : 0);
        const separator = fresh.constantWord(selector, loop, out);
        const result = fresh.next();
        out.push(realmCall("js.object.try-joined-keys", [match.owner, prefix, separator], result));
        const hit = fresh.intrinsic("js.value.is_string", result, loop, out);
        out.push(statementIf(hit, [writeSlot(slot, result)], match.original));
        return;
      }
    }
    out.push(loop);
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: fresh.valueCount };
}
