// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  asValueId,
  forEachInstrDeep,
  irTypeEquals,
  type IrBlock,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrValueId,
} from "../nodes.js";
import { rawPredecessorCounts } from "../analysis/dominance.js";
import { irValueTypes } from "../analysis/value-types.js";
import { suspendsFunction } from "../core/node-questions.js";

/** A larger function is not worth a copy at its calls (`inline-small.ts`), and keeps its blocks. */
const MAX_INSTRS = 40;

/**
 * (#9114) A small function that returns in several places gets one `return`, of an `if` with a value in place of the
 * branches: `if (a) return b; return c;` becomes `return a ? b : c`. Such a function has a single block, which its
 * callers can take over.
 */
export function joinReturns(fn: IrFunction): IrFunction {
  if (fn.blocks.length === 1 || fn.resultTypes.length !== 1 || suspendsFunction(fn) || !isSmall(fn)) return fn;
  const [resultType] = fn.resultTypes;
  const types = irValueTypes(fn);
  const predecessors = rawPredecessorCounts(fn);
  const entry = fn.blocks[0]!;
  let valueCount = fn.valueCount;
  /** The instructions from the start of `block` to its return and what it returns; `undefined` for any other shape. */
  const returning = (block: IrBlock): { instrs: readonly IrInstr[]; value: IrValueId } | undefined => {
    const { terminator, instrs } = block;
    if (terminator.kind === "return") {
      const value = terminator.values[0]!;
      const type = types.get(value);
      return type && irTypeEquals(type, resultType!) ? { instrs, value } : undefined;
    }
    if (terminator.kind !== "br_if") return;
    const [then, other] = [terminator.ifTrue, terminator.ifFalse].map((branch: IrBranch) =>
      branch.args.length === 0 && branch.target !== entry.id && predecessors[branch.target] === 1
        ? returning(fn.blocks[branch.target]!)
        : undefined,
    );
    if (!then || !other) return;
    const joined: IrInstrIf = {
      kind: "if",
      cond: terminator.condition,
      then: then.instrs,
      thenValue: then.value,
      else: other.instrs,
      elseValue: other.value,
      result: asValueId(valueCount++),
      resultType: resultType!,
    };
    return { instrs: [...instrs, joined], value: joined.result! };
  };
  const whole = returning(entry);
  if (!whole) return fn;
  const terminator = { kind: "return" as const, values: [whole.value] };
  return { ...fn, blocks: [{ ...entry, instrs: whole.instrs, terminator }], valueCount };
}

function isSmall(fn: IrFunction): boolean {
  let count = 0;
  for (const { instrs } of fn.blocks) for (const instr of instrs) forEachInstrDeep(instr, () => void count++);
  return count <= MAX_INSTRS;
}
