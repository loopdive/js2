// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The values of branches that later passes take apart, as they can for a single use only (#9139). `a && b` becomes a
 * jump for each operand (`branch-on-operands.ts`). A comparison with an element of a typed array, which is NaN where
 * the index is outside, moves into the arms, where the element stays an integer (`fold-into-arms.ts`).
 */
import { usesOf, type FunctionUses } from "../analysis/function-uses.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { isComparison } from "../core/node-questions.js";
import type { IrFunction, IrInstrIf } from "../core/nodes.js";
import { irTypeIsBoolean } from "../core/types.js";
import { isNaNConstant } from "../analysis/operator-results.js";

export function branchesTakenApart(fn: IrFunction): (branch: IrInstrIf) => boolean {
  let defs: IrDefinitions | undefined;
  let uses: FunctionUses | undefined;
  const mayBeMissing = ({ thenValue, elseValue }: IrInstrIf): boolean =>
    [thenValue, elseValue].some((value) => {
      const def = (defs ??= definitionsOf(fn)).get(value);
      return def?.kind === "const" && isNaNConstant(def.value);
    });
  const isOnlyCompared = ({ result }: IrInstrIf): boolean =>
    (uses ??= usesOf(fn)).users.get(result!)?.every(isComparison) ?? false;
  return (branch) => irTypeIsBoolean(branch.resultType!) || (mayBeMissing(branch) && isOnlyCompared(branch));
}
