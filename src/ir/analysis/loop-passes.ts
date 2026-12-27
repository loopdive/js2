// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566) What holds in a function that runs some passes of a loop. `passes/divide-loops.ts` makes it, and calls it only
 * where the passes are independent (`divisible-loop.ts`), so nothing in the function itself shows that.
 */
import type { IrFunction, IrValueId } from "../core/nodes.js";

export const LOOP_PASSES_ROLE = "loop-passes";

export interface LoopPassesFacts {
  /** Where the counter of the divided loop starts, zero or more, and its bound, at least 2^16 below 2^31. */
  readonly from: IrValueId;
  readonly to: IrValueId;
  /** No element of one of them is in another one, if the function stores into either. */
  readonly arrays: ReadonlySet<IrValueId>;
}

export function loopPassesFactsOf({ role, params }: IrFunction): LoopPassesFacts | undefined {
  if (role !== LOOP_PASSES_ROLE) return undefined;
  const arrays = params.filter(({ type }) => type.kind === "vec").map(({ value }) => value);
  return { from: params[0]!.value, to: params[1]!.value, arrays: new Set(arrays) };
}
