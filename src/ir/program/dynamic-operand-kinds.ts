// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 L0a, #8349) The kind questions a binary operator of the dynamic value asks of its two once-evaluated
 * operands, shared by the comparisons (`dynamic-comparisons.ts`) and the numeric operators
 * (`dynamic-numeric-operators.ts`): whether both or either hold a kind, and the arm that answer picks.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { I32 } from "./dynamic-value-types.js";

/** A binary operator's two once-evaluated operands, left first. */
export type Pair = readonly [IrValueId, IrValueId];
export const pair = (values: readonly IrValueId[]): Pair => [values[0]!, values[1]!];

export const BIGINT: readonly CarrierKind[] = ["bigint"];

/**
 * Whether both operands (`every`, `i32.and`) or either (`some`, `i32.or`) hold one of `of`, into a fresh `cond`, with
 * `known` where the proven kinds decide it. (The chains' `disjunction` or-s the tests it is handed; this decides from
 * the operands' kinds first.)
 */
export function operandsHold(
  { holds, fresh }: Pick<ChainBuilders, "holds" | "fresh">,
  instr: IrInstr,
  quantifier: "every" | "some",
  [left, right]: Pair,
  of: readonly CarrierKind[],
): ReturnType<ChainBuilders["holds"]> {
  const [l, r] = [holds(instr, left, of), holds(instr, right, of)];
  // One operand that does not hold decides `every` (false); one that holds decides `some` (true).
  const known =
    quantifier === "every"
      ? l.known === false || r.known === false
        ? false
        : l.known && r.known
          ? true
          : undefined
      : l.known === true || r.known === true
        ? true
        : l.known === false && r.known === false
          ? false
          : undefined;
  const cond = fresh();
  const op = quantifier === "every" ? "i32.and" : "i32.or";
  const instrs: IrInstr[] = [
    ...l.instrs,
    ...r.instrs,
    { kind: "binary", op, lhs: l.cond, rhs: r.cond, result: cond, resultType: I32 },
  ];
  return { instrs, cond, known };
}

/** `then` where the test holds, `else_` where not: one arm when the kinds decide it, a branch otherwise. */
export function choose(
  { branch }: Pick<ChainBuilders, "branch">,
  test: ReturnType<ChainBuilders["holds"]>,
  then: Arm,
  else_: Arm,
  result: IrValueId,
  resultType: IrType,
): IrInstr[] {
  return test.known === true
    ? then(result)
    : test.known === false
      ? else_(result)
      : [...test.instrs, branch(test.cond, then, else_, result, resultType)];
}
