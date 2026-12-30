// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A fixed number of consecutive cyclic reads is one slice of a repeated literal. */
import { IR_DYN_ADD_FN } from "../../shared/contracts/dynamic-operator-helpers.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { cyclicIndex, OFFSET_LIMIT } from "../analysis/cyclic-index.js";
import { slotSsaOf } from "../analysis/slot-ssa.js";
import { neverFails } from "../analysis/speculation.js";
import { initialLoopValue, unitStrideHead } from "../analysis/loop-slots.js";
import { isEmptyString } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrForLoop } from "../core/nodes.js";
import { readSlot, writeSlot, statementIf } from "../core/statements.js";
import { constantOperandOf, type MemberAccessBuilders } from "./dynamic-member-access.js";
import { isRuntimeCall, realmCall } from "./dynamic-realm-calls.js";
import { carried, numberConst } from "./dynamic-value-types.js";
import { atPlaceOf } from "./expansion-places.js";
import { positions } from "./string-positions.js";

// Bound both the extra literal data and the work of matching a single loop.
const MAX_UNITS = 1024;

function wordOf(fn: IrFunction, loop: IrInstrForLoop, { definitions: defs }: MemberAccessBuilders) {
  const head = unitStrideHead(loop);
  if (!head || head.count < 2 || head.count > MAX_UNITS || loop.body.length > 64) return;
  const write = loop.body.at(-1);
  if (write?.kind !== "slot.write" || write.slotIndex === head.counter) return;
  const add = defs.get(write.value);
  if (!isRuntimeCall(add, IR_DYN_ADD_FN)) return;
  const [lhs, rhs] = add.args;
  const acc = defs.get(lhs!),
    get = defs.get(rhs!);
  if (
    acc?.kind !== "slot.read" ||
    acc.slotIndex !== write.slotIndex ||
    get?.kind !== "dyn.member_get" ||
    !loop.body.includes(acc) ||
    !loop.body.includes(get) ||
    !loop.body.includes(add)
  )
    return;
  const text = constantOperandOf(defs, get.recv);
  const key = defs.get(get.key);
  if (text?.kind !== "string.const" || text.message || key?.kind !== "box") return;
  const index = defs.get(key.value);
  if (!index || !loop.body.includes(index)) return;
  // No other observable work, including on the way to either arm of the remainder.
  if (
    !loop.body.every(
      (i) =>
        i === write ||
        i === add ||
        i === get ||
        i === index ||
        i.kind === "box" ||
        i.kind === "string.const" ||
        neverFails(i, defs),
    )
  )
    return;
  const cycle = cyclicIndex(fn, loop, defs, index, head.counter);
  if (!cycle || cycle.period > text.value.length || cycle.period > MAX_UNITS) return;
  const ssa = slotSsaOf(fn);
  if (!ssa) return;
  const start = initialLoopValue(head.read, loop, ssa),
    empty = initialLoopValue(lhs!, loop, ssa);
  if (start === undefined || empty === undefined || !isEmptyString(constantOperandOf(defs, empty), defs)) return;
  const zero = defs.get(start);
  if (zero?.kind !== "const" || zero.value.kind !== "f64" || zero.value.value !== 0) return;
  return { ...head, ...cycle, slot: write.slotIndex, pattern: text.value.slice(0, cycle.period) };
}

export function indexedWord(fn: IrFunction, loop: IrInstrForLoop, b: MemberAccessBuilders, ordinary: IrInstr[]) {
  const word = wordOf(fn, loop, b);
  if (!word || forcesMiss()) return;
  const { offsets, period, count, pattern, counter, slot } = word;
  const { fresh } = b;
  const guard: IrInstr[] = [],
    fast: IrInstr[] = [];
  const g = positions(fresh, guard),
    p = positions(fresh, fast);
  const limit = g.constant(OFFSET_LIMIT);
  const checks = [];
  let sum = p.constant(word.base);
  for (const offset of offsets) {
    const value = "value" in offset ? offset.value : fresh();
    if ("slot" in offset) guard.push(readSlot(offset.slot, value));
    const part = g.integer(value);
    const ok = g.isIndex(value, part, limit);
    checks.push(ok);
    sum = p.add(sum, part);
  }
  const size = p.constant(period);
  const from = p.sub(sum, p.times(p.quotient(sum, size), size));
  const to = p.add(from, p.constant(count));
  const [source, ref, result, after] = [fresh(), fresh(), fresh(), fresh()];
  const length = period - 1 + count;
  fast.push(
    b.text(pattern.repeat(Math.ceil(length / period)).slice(0, length), source),
    carried(source, ref),
    realmCall("js.object.string-substring", [ref, from, to], result),
    writeSlot(slot, result),
    numberConst(count, after),
    writeSlot(counter, after),
  );
  const valid = checks.reduce((a, b) => g.both(a, b));
  return [...atPlaceOf(loop, [...guard, statementIf(valid, fast, ordinary)])];
}
