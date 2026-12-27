// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Keeps a number that was known to be one as a number (#9569). Where both arms of an `if` hand on numbers in general
 * values, or every write to a local variable does, the `if` and the variable get the numbers themselves:
 *
 *     c ? box(a) : box(b)   →   box(c ? a : b)
 *
 * `split-numbers.ts` does the same for a value that may be a number, and has to keep both forms.
 */
import { leastFixpoint } from "../analysis/least-fixpoint.js";
import { isNumberBox, slotAccesses } from "../analysis/number-homes.js";
import { endsInLabeledExit, forEachBodyInstruction, isPlainCarrier, suspendsFunction } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrIf, IrValueId } from "../nodes.js";
import type { PreparedValues } from "../program/prepared-value-flow.js";
import { F64, intrinsicOf, NewValues } from "./new-values.js";
import { rewriteBlocks, withArmValues } from "./rewriting.js";

/** Folding tests changes only predicates. Select numeric joins and slots on the original
 * carriers and allocate new values after any temporaries introduced by folding. */
export function unwrapNumbers(values: PreparedValues, fn: IrFunction): IrFunction {
  if (suspendsFunction(fn)) return fn;
  const { joins, slots } = knownNumbers(values);
  if (joins.size === 0 && slots.size === 0) return fn;
  const fresh = new NewValues(fn.valueCount);
  const unbox = (value: IrValueId, place: IrInstr, out: IrInstr[]) =>
    fresh.intrinsic("js.number.unbox", value, place, out);
  /** Emits `instr`, whose answer is a number now, and what it answered before. */
  const boxed = (instr: IrInstr, out: IrInstr[]) => {
    const number = fresh.next();
    out.push({ ...instr, result: number, resultType: F64 }, intrinsicOf("js.number.box", number, instr.result!, instr));
  };
  const blocks = rewriteBlocks(fn, (instr, out) => {
    if (instr.kind === "if" && joins.has(instr.result!))
      boxed(
        withArmValues(instr, (value, arm) => unbox(value, instr, arm)),
        out,
      );
    else if (instr.kind === "slot.read" && slots.has(instr.slotIndex)) boxed(instr, out);
    else if (instr.kind === "slot.write" && slots.has(instr.slotIndex))
      out.push({ ...instr, value: unbox(instr.value, instr, out) });
    else out.push(instr);
  });
  const types = fn.slots?.map((slot) => (slots.has(slot.index) ? { ...slot, type: { kind: "f64" } as const } : slot));
  return { ...fn, blocks, valueCount: fresh.valueCount, ...(types && { slots: types }) };
}

/** The `if`s, by their values, and the slots that hold nothing but numbers, of which at least one was in a box. */
function knownNumbers({ fn, types, kindsOf, definitions }: PreparedValues) {
  const isNumber = (value: IrValueId) => {
    const kinds = isPlainCarrier(types.get(value)) ? kindsOf(value) : [];
    return kinds.length === 1 && kinds[0] === "number";
  };
  const joins = new Map<IrValueId, IrInstrIf>();
  forEachBodyInstruction(fn, (instr) => {
    if (instr.kind !== "if" || endsInLabeledExit(instr) || instr.alloc !== undefined) return;
    if ([instr.result!, instr.thenValue, instr.elseValue].every(isNumber)) joins.set(instr.result!, instr);
  });
  const { slots, reads, writes } = slotAccesses(fn);
  for (const { slotIndex, value } of writes) if (!isNumber(value)) slots.delete(slotIndex);
  for (const [value, slot] of reads) if (!isNumber(value)) slots.delete(slot);
  const takesBox = leastFixpoint((home: IrInstrIf | number): boolean => {
    const values =
      typeof home === "number"
        ? writes.filter(({ slotIndex }) => slotIndex === home).map(({ value }) => value)
        : [home.thenValue, home.elseValue];
    return values.some((value) => {
      const from = definitions.get(value);
      if (from === undefined) return false;
      const next = from.kind === "slot.read" ? from.slotIndex : joins.get(value);
      return isNumberBox(from) || (next !== undefined && takesBox(next));
    });
  });
  for (const [value, join] of joins) if (!takesBox(join)) joins.delete(value);
  for (const slot of slots) if (!takesBox(slot)) slots.delete(slot);
  return { joins, slots };
}
