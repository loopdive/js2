// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A counted loop whose only observable change besides its counter is a fixed number of UTF-16 appends. */
import {
  calledIntrinsic,
  immutableConcat,
  intrinsicInput,
  isEmptyString,
  suspendsFunction,
} from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrForLoop, IrValueId } from "../core/nodes.js";
import { useCountsOf } from "./function-uses.js";
import { indexStepOf } from "./index-variables.js";
import { literalNumber } from "./number-pairs.js";
import { unguarded, type IrLoop, type SlotSsa } from "./slot-ssa.js";
import { neverFails } from "./speculation.js";
import type { IntegerRanges } from "./value-ranges.js";

type Unit = number | { readonly text: IrValueId; readonly at: IrValueId };

export interface StringFill {
  readonly slot: number;
  readonly counter: IrValueId;
  readonly units: ReadonlyMap<IrInstr, Unit>;
}

/** The first input of a loop header is the definition before the first turn. */
function initial(read: IrValueId, loop: IrLoop, ssa: SlotSsa) {
  const reaching = ssa.reaching.get(read);
  const header = reaching && unguarded(reaching);
  if (header?.kind !== "merge" || header.loop !== loop) return;
  const first = unguarded(header.inputs[0]!);
  if (first.kind === "write") return first.write.value;
}

/** The two instructions of i < bound and the single i++ on the back edge. */
function countFromZero(loop: IrInstrForLoop, bound: IrValueId, ranges: IntegerRanges, ssa: SlotSsa) {
  const { defs } = ranges;
  const [read, test] = loop.cond;
  if (
    loop.cond.length !== 2 ||
    read?.kind !== "slot.read" ||
    test?.kind !== "binary" ||
    test.op !== "f64.lt" ||
    test.lhs !== read.result ||
    test.rhs !== bound ||
    loop.condValue !== test.result
  )
    return;
  const start = initial(test.lhs, loop, ssa);
  if (start === undefined || literalNumber(defs, start)?.value !== 0) return;
  const write = loop.update.at(-1);
  if (write?.kind !== "slot.write" || write.slotIndex !== read.slotIndex) return;
  for (const i of loop.update.slice(0, -1)) {
    if (i.kind === "slot.read" ? i.slotIndex !== read.slotIndex : !neverFails(i, defs)) return;
  }
  const step = indexStepOf(write.value, defs);
  if (step?.by !== 1 || defs.slotOf(step.from) !== read.slotIndex || !loop.update.includes(defs.get(step.from)!))
    return;
  return test.lhs;
}

/** Match unitEnd(at, length). A charAt past the end would produce zero units. */
function lengthForUnit(at: IrValueId, end: IrValueId, defs: IntegerRanges["defs"]) {
  const limit = defs.get(end);
  if (limit?.kind !== "select" || limit.whenFalse !== at) return;
  const check = defs.get(limit.condition);
  if (check?.kind !== "binary" || check.op !== "i32.lt_s" || check.lhs !== at) return;
  const size = defs.get(check.rhs);
  if (size?.kind !== "unary" || size.op !== "i32.trunc_sat_f64_s") return;
  const length = defs.get(size.rand);
  if (length?.kind !== "string.len") return;
  const next = defs.get(limit.whenTrue);
  if (next?.kind === "binary" && next.op === "i32.add" && next.lhs === at && defs.constantOf(next.rhs) === 1)
    return length;
}

/** A literal unit, or a one-unit substring of a literal. Mark only operations proven safe to skip. */
function unitOf(value: IrValueId, ranges: IntegerRanges, safe: Set<IrInstr>): Unit | undefined {
  const { defs } = ranges;
  const rhs = defs.get(value);
  if (rhs?.kind === "string.const" && !rhs.message && rhs.value.length === 1) return rhs.value.charCodeAt(0);
  const carrier = intrinsicInput(rhs, "js.value.as_string");
  if (carrier === undefined) return;
  const part = defs.get(carrier);
  if (part?.kind !== "call" || calledIntrinsic(part) !== "js.object.string-substring") return;
  const [input, at, end] = part.args;
  if (input === undefined || at === undefined || end === undefined) return;
  const source = defs.get(input);
  if (source?.kind !== "coerce.to_externref") return;
  const text = defs.get(source.value);
  const index = ranges.rangeOf(at);
  if (text?.kind !== "string.const" || text.message || !index || index.min < 0 || index.max >= text.value.length)
    return;
  const length = lengthForUnit(at, end, defs);
  if (length?.value !== source.value) return;
  safe.add(length).add(part).add(rhs!);
  return { text: source.value, at };
}

/** Every read of the accumulator has one use, as the left operand of its own next append. */
export function stringFillOf(
  fn: IrFunction,
  loop: IrLoop,
  bound: IrValueId,
  ranges: IntegerRanges,
  ssa: SlotSsa,
): StringFill | undefined {
  if (loop.kind !== "for.loop" || loop.params?.length || suspendsFunction(fn) || !loop.body.some(immutableConcat))
    return;
  const counter = countFromZero(loop, bound, ranges, ssa);
  if (counter === undefined) return;
  const { defs } = ranges;
  const counts = useCountsOf(fn);
  const units = new Map<IrInstr, Unit>();
  const slot = loop.body.find((i) => i.kind === "slot.write")?.slotIndex;
  if (slot === undefined || slot === defs.slotOf(counter)) return;
  const local = fn.slots?.find((s) => s.index === slot);
  if (local?.type.kind !== "externref" || local.typeRef || local.stringBuilder) return;
  const safe = new Set<IrInstr>();
  let read: IrValueId | undefined;
  for (const i of loop.body) {
    if (i.kind === "slot.read" && i.slotIndex === slot) {
      if (read !== undefined || i.result === null || counts[i.result] !== 1) return;
      read = i.result;
      if (!units.size) {
        const start = initial(read, loop, ssa);
        if (start === undefined || !isEmptyString(defs.get(start), defs)) return;
      }
    } else if (i.kind === "slot.write") {
      if (i.slotIndex !== slot || read === undefined) return;
      const box = defs.get(i.value);
      if (box?.kind !== "coerce.to_externref" || counts[i.value] !== 1) return;
      const concat = defs.get(box.value);
      if (!immutableConcat(concat) || counts[box.value] !== 1) return;
      const lhs = defs.get(concat.lhs);
      if (intrinsicInput(lhs, "js.value.as_string") !== read || counts[concat.lhs] !== 1) return;
      const unit = unitOf(concat.rhs, ranges, safe);
      if (unit === undefined) return;
      safe.add(i).add(concat).add(lhs!);
      units.set(i, unit);
      read = undefined;
    }
  }
  // An exit or an exception could expose a partially built string before the final write.
  const allowed = (i: IrInstr) =>
    safe.has(i) || i.kind === "string.const" || i.kind === "coerce.to_externref" || neverFails(i, defs);
  if (read === undefined && units.size && loop.body.every(allowed)) return { slot, counter, units };
}
