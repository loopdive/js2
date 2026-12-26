// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which numbers that a function gets go into its divisions (#9639). `a % b` and `Math.floor(a / b)` are several times
 * faster between int32s, and a parameter may be any number.
 */
import { definitionsOf } from "./value-ranges.js";
import { roundedQuotientOf, signedRemainderOf } from "./integer-divisions.js";
import { usesOf } from "./function-uses.js";
import { forEachInLoops } from "../core/node-questions.js";
import { directUses, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";

/** What computes its answer from the numbers it gets. */
const COMPUTES: ReadonlySet<IrInstr["kind"]> = new Set(["unary", "binary", "intrinsic"]);

/** The positions of the parameters that a division in a loop of `fn` is computed from. */
export function dividedParameters(fn: IrFunction): ReadonlySet<number> {
  const defs = definitionsOf(fn);
  const divided = new Set<IrValueId>();
  forEachInLoops(fn, (instr) => divisionOf(instr, defs)?.forEach((value) => divided.add(value)));
  return divided.size === 0 ? new Set() : sourcesOf(divided, fn, defs);
}

/** The operands of the division of integers that `instr` completes. */
function divisionOf(instr: IrInstr, defs: ReadonlyMap<IrValueId, IrInstr>): readonly IrValueId[] | undefined {
  if (instr.kind === "unary") {
    const quotient = roundedQuotientOf(instr, defs);
    return quotient && [quotient.lhs, quotient.rhs];
  }
  const remainder = instr.kind === "binary" ? signedRemainderOf(instr, defs) : undefined;
  return remainder && [remainder.lhs, remainder.rhs];
}

/** The parameters that `values` are computed from, also by way of variables. */
function sourcesOf(
  values: Iterable<IrValueId>,
  fn: IrFunction,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): ReadonlySet<number> {
  const { slots } = usesOf(fn);
  const positions = new Map(fn.params.map(({ value }, position) => [value, position]));
  const found = new Set<number>();
  // The set grows while it is walked.
  const sources = new Set(values);
  for (const value of sources) {
    const position = positions.get(value);
    if (position !== undefined) found.add(position);
    const def = defs.get(value);
    if (def?.kind === "slot.read") slots.get(def.slotIndex)?.writes?.forEach((each) => sources.add(each));
    else if (def?.kind === "if") sources.add(def.thenValue).add(def.elseValue);
    else if (def?.kind === "select") sources.add(def.whenTrue).add(def.whenFalse);
    else if (def && COMPUTES.has(def.kind)) for (const operand of directUses(def)) sources.add(operand);
  }
  return found;
}
