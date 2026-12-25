// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `-x`, `Math.abs`, `Math.min` and `Math.max` of integers become a difference and a choice (#9320). The passes behind
 * this one compute those as i32 or i64, and have no such form of the f64 operators.
 */
import { usesOf } from "../analysis/function-uses.js";
import { int32Range } from "../analysis/integer-range.js";
import type { IntegerRanges } from "../analysis/value-ranges.js";
import { WordOperations } from "../analysis/word-operations.js";
import type { IrBinop, IrFunction, IrInstr, IrValueId } from "../core/nodes.js";
import { irVal } from "../core/types.js";
import { FreshValues, rewriteBlocks, type Computation } from "./rewriting.js";

const F64 = irVal({ kind: "f64" });
const BOOLEAN = irVal({ kind: "i32", boolean: true });

/** The comparison that holds where the first operand is the answer. */
const CHOICES: ReadonlyMap<string, IrBinop> = new Map([
  ["math.min", "f64.lt"],
  ["math.max", "f64.gt"],
]);

export function mathOfIntegers(fn: IrFunction, ranges: IntegerRanges): IrFunction {
  if (fn.asyncPlan) return fn;
  const fresh = new FreshValues(fn.valueCount);
  const { users } = usesOf(fn);
  const operations = new WordOperations(ranges);
  const isInt32 = (value: IrValueId): boolean => int32Range(ranges.rangeOf(value)) !== undefined;

  const integerFormOf = (instr: IrInstr, out: IrInstr[]): Computation | undefined => {
    const emit = (computation: Computation, type = F64): IrValueId => fresh.answer(computation, type, instr, out);
    const zero = (): IrValueId => emit({ kind: "const", value: { kind: "f64", value: 0 } });
    const choice = (op: IrBinop, lhs: IrValueId, rhs: IrValueId, whenFalse: IrValueId): Computation => {
      const condition = emit({ kind: "binary", op, lhs, rhs }, BOOLEAN);
      return { kind: "select", condition, whenTrue: lhs, whenFalse };
    };
    if (instr.kind === "unary") {
      const { op, rand } = instr;
      // An answer that has a range is an integer, or a zero whose sign nobody asks for.
      if (op === "f64.neg" && ranges.rangeOf(instr.result!))
        return { kind: "binary", op: "f64.sub", lhs: zero(), rhs: rand };
      // `abs(x) > 0` is one test of the word.
      if (op !== "f64.abs" || !isInt32(rand) || users.get(instr.result!)?.every(operations.isTruthTest))
        return undefined;
      const none = zero();
      return choice("f64.gt", rand, none, emit({ kind: "binary", op: "f64.sub", lhs: none, rhs: rand }));
    }
    const comparison = instr.kind === "intrinsic" ? CHOICES.get(instr.id) : undefined;
    if (!comparison || instr.kind !== "intrinsic" || !instr.args.every(isInt32)) return undefined;
    const [first, second] = instr.args as [IrValueId, IrValueId];
    return choice(comparison, first, second, second);
  };

  const blocks = rewriteBlocks(fn, (instr, out) => {
    const { result, resultType, site } = instr;
    const form = integerFormOf(instr, out);
    out.push(form ? ({ ...form, result, resultType, site } as IrInstr) : instr);
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: fresh.count };
}
