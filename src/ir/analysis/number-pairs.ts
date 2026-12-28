// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Two possible values of a number, both known before execution. */
import type { IrConst, IrValueId } from "../core/nodes.js";
import { asVal } from "../core/types.js";
import type { Definitions } from "../packed/definitions.js";
import { foldOperator } from "./operator-results.js";

type Double = Extract<IrConst, { kind: "f64" }>;
type Pair = readonly [Double, Double];

export function literalNumber(defs: Definitions, id: IrValueId): Double | undefined {
  const def = defs.get(id);
  return def?.kind === "const" && def.value.kind === "f64" ? def.value : undefined;
}

/** Keep only pairs that equality on the actual argument can distinguish, in particular never [+0, -0]. */
function distinct(a?: IrConst | null, b?: IrConst | null): Pair | undefined {
  if (a?.kind !== "f64" || b?.kind !== "f64" || a.value === b.value) return undefined;
  return Number.isNaN(a.value) || Number.isNaN(b.value) ? undefined : [a, b];
}

/** Follow a short chain of arithmetic with one varying operand down to a choice or a single-bit mask. */
export function numberPair(defs: Definitions, id: IrValueId, depth = 4): Pair | undefined {
  const def = defs.get(id);
  if (!def?.resultType || asVal(def.resultType)?.kind !== "f64") return undefined;
  if (def.kind === "if") return distinct(literalNumber(defs, def.thenValue), literalNumber(defs, def.elseValue));
  if (def.kind === "select") return distinct(literalNumber(defs, def.whenTrue), literalNumber(defs, def.whenFalse));
  if (def.kind !== "binary") return undefined;
  const left = literalNumber(defs, def.lhs);
  const fixed = left ?? literalNumber(defs, def.rhs);
  if (!fixed) return undefined;
  if (def.op === "js.bitand") {
    const mask = fixed.value | 0;
    if (mask && (mask & (mask - 1)) === 0)
      return [
        { kind: "f64", value: 0 },
        { kind: "f64", value: mask },
      ];
    return undefined;
  }
  if (!depth || (def.op !== "f64.add" && def.op !== "f64.sub" && def.op !== "f64.mul")) return undefined;
  const variable = left ? def.rhs : def.lhs;
  const pair = numberPair(defs, variable, depth - 1);
  if (!pair) return undefined;
  const apply = (value: Double) => foldOperator(def, (operand) => (operand === variable ? value : fixed));
  return distinct(apply(pair[0]), apply(pair[1]));
}
