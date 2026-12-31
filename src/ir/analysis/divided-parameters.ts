// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which numbers that a function gets go into its divisions (#9639). `a % b` and `Math.floor(a / b)` are several times
 * faster between int32s, and a parameter may be any number.
 */
import { forEachInLoops } from "../core/node-questions.js";
import { directUses, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { type Definitions, definitionsIn } from "../packed/definitions.js";
import { readingOf } from "../packed/reading.js";
import { isRemainderCall, roundedQuotientOf, signedRemainderOf } from "./integer-divisions.js";

/** What computes its answer from the numbers it gets. */
const COMPUTES: ReadonlySet<IrInstr["kind"]> = new Set(["unary", "binary", "intrinsic"]);

/** The positions of the parameters that a division in a loop of `fn` is computed from. */
export function dividedParameters(fn: IrFunction): ReadonlySet<number> {
  const defs = definitionsIn(fn);
  const divided = new Set<IrValueId>();
  forEachInLoops(fn, (instr) => dividedBy(instr, defs).forEach((value) => divided.add(value)));
  return divided.size === 0 ? new Set() : sourcesOf(divided, fn, defs);
}

/** The operands of the division of integers that `instr` completes. */
function dividedBy(instr: IrInstr, defs: Definitions): readonly IrValueId[] {
  if (isRemainderCall(instr)) return instr.args;
  if (instr.kind !== "unary" && instr.kind !== "binary") return [];
  const answer = instr.result!;
  const division = roundedQuotientOf(answer, defs) ?? signedRemainderOf(answer, defs);
  return division === undefined ? [] : [defs.operandOf(division, 0), defs.operandOf(division, 1)];
}

/** The parameters that `values` are computed from, also by way of variables. */
function sourcesOf(values: Iterable<IrValueId>, fn: IrFunction, defs: Definitions): ReadonlySet<number> {
  const written = writtenValues(fn);
  const positions = new Map(fn.params.map(({ value }, position) => [value, position]));
  const found = new Set<number>();
  // The set grows while it is walked.
  const sources = new Set(values);
  for (const value of sources) {
    const position = positions.get(value);
    if (position !== undefined) found.add(position);
    const def = defs.get(value);
    if (def?.kind === "slot.read") written.get(def.slotIndex)?.forEach((each) => sources.add(each));
    else if (def?.kind === "if") sources.add(def.thenValue).add(def.elseValue);
    else if (def?.kind === "select") sources.add(def.whenTrue).add(def.whenFalse);
    else if (def && COMPUTES.has(def.kind)) for (const operand of directUses(def)) sources.add(operand);
  }
  return found;
}

/** What the function writes to each slot. */
function writtenValues(fn: IrFunction): ReadonlyMap<number, readonly IrValueId[]> {
  const written = new Map<number, IrValueId[]>();
  const packed = readingOf(fn);
  for (const instr of packed.inOrder()) {
    const source = packed.sources[instr]!;
    if (source.kind !== "slot.write") continue;
    const values = written.get(source.slotIndex);
    if (values) values.push(source.value);
    else written.set(source.slotIndex, [source.value]);
  }
  return written;
}
