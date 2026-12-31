// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the front end asks for the truth of a number: `abs(x) > 0`, which is false for NaN and for either zero. */
import type { IrInstr, IrInstrUnary, IrValueId } from "../core/nodes.js";
import type { DefinitionOf } from "./slot-tests.js";

const isMagnitude = (instr: IrInstr | undefined): instr is IrInstrUnary =>
  instr?.kind === "unary" && instr.op === "f64.abs";

/** `x` and the zero where `test` is `abs(x) > 0` or `0 < abs(x)`. */
export function truthTestOf(
  test: IrInstr | undefined,
  defs: DefinitionOf,
): { readonly number: IrValueId; readonly zero: IrValueId } | undefined {
  if (test?.kind !== "binary" || (test.op !== "f64.gt" && test.op !== "f64.lt")) return undefined;
  const [size, zero] = test.op === "f64.gt" ? [test.lhs, test.rhs] : [test.rhs, test.lhs];
  const magnitude = defs.get(size);
  const bound = defs.get(zero);
  // Either zero.
  const isZero = bound?.kind === "const" && bound.value.kind === "f64" && bound.value.value === 0;
  return isZero && isMagnitude(magnitude) ? { number: magnitude.rand, zero } : undefined;
}
