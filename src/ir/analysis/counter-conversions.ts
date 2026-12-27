// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9659) What a loop makes integers of that is computed from its counters, and which of that ranges save. */
import { directUses, type IrInstr, type IrInstrUnary, type IrValueId } from "../core/nodes.js";
import { int32Range, safeRange } from "./integer-range.js";
import type { IntegerRanges } from "./value-ranges.js";

/** A Number that an instruction makes an integer of, and what a range has to be that saves this. */
export interface Conversion {
  readonly value: IrValueId;
  readonly fits: typeof int32Range;
}

const INTEGER_OF_NUMBER: ReadonlySet<string> = new Set(["i32.trunc_sat_f64_s", "i64.trunc_f64_s"]);

const isUnary = (instr: IrInstr): instr is IrInstrUnary => instr.kind === "unary";

/**
 * What `instrs` make integers of that is computed from `counters`: an index, or the operands of an operator on 32 bits.
 * An index past int32 is computed as an i64 (`wide-values.ts`), which is as fast. One that is converted back is compared
 * with the Number it was made of, as for an array of unknown kind: only an int32 passes that test unseen.
 */
export function conversionsFrom(counters: Iterable<number>, instrs: readonly IrInstr[]): readonly Conversion[] {
  const counted = computedFrom(counters, instrs);
  const unary = instrs.filter(isUnary);
  const convertedBack = new Set(unary.flatMap(({ op, rand }) => (op === "f64.convert_i32_s" ? [rand] : [])));
  const operands = instrs.flatMap((instr) =>
    instr.kind === "binary" && instr.op.startsWith("js.") ? [instr.lhs, instr.rhs] : [],
  );
  return [
    ...operands.map((value) => ({ value, fits: safeRange })),
    ...unary
      .filter(({ op }) => INTEGER_OF_NUMBER.has(op))
      .map(({ rand, result }) => ({ value: rand, fits: convertedBack.has(result!) ? int32Range : safeRange })),
  ].filter(({ value }) => counted.has(value));
}

/** How many of `conversions` start from an integer. None does as long as one of `counters` is a Number. */
export function savedConversions(
  conversions: readonly Conversion[],
  counters: Iterable<IrValueId>,
  ranges: IntegerRanges,
): number {
  if (![...counters].every((counter) => int32Range(ranges.rangeOf(counter)))) return 0;
  return conversions.filter(({ value, fits }) => fits(ranges.rangeOf(value))).length;
}

/** The values of `instrs` that arithmetic makes of what `slots` hold, also by way of other slots. */
function computedFrom(slots: Iterable<number>, instrs: readonly IrInstr[]): ReadonlySet<IrValueId> {
  const values = new Set<IrValueId>();
  const holders = new Set(slots);
  for (let size = -1; size !== values.size + holders.size; ) {
    size = values.size + holders.size;
    for (const instr of instrs) {
      if (instr.kind === "slot.write") {
        if (values.has(instr.value)) holders.add(instr.slotIndex);
      } else if (
        (instr.kind === "slot.read" && holders.has(instr.slotIndex)) ||
        ((instr.kind === "unary" || instr.kind === "binary") && directUses(instr).some((use) => values.has(use)))
      )
        values.add(instr.result!);
    }
  }
  return values;
}
