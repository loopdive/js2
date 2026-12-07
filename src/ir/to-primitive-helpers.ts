// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7777) A program's shared OrdinaryToPrimitive: one derived function of the entry's initializer per variant a
 * conversion site calls (`program/to-primitive-variants.ts`), `(value) -> primitive`, whose body the dynamic-value
 * legalization writes as the algorithm. (#7914) The Array.prototype algorithms a rung calls are shared the same way,
 * `(this, args) -> value` (`program/dynamic-array-algorithms.ts`). The helpers are lifted once every unit is lowered,
 * from the calls the units hold: a variant no site calls has no function, so it asks nothing of the program (its
 * algorithm calls through the dispatcher, which a program with a closure that is not dispatchable cannot hold).
 */
import { liftHelperFunction, type LiftedFunctionHost } from "./lifted-helper-function.js";
import type { IrFuncRef, IrFunction } from "./nodes.js";
import { retargetCalls } from "./program/retarget-calls.js";
import { arrayAlgorithmName, arrayAlgorithmOfHelper } from "./program/dynamic-array-algorithms.js";
import { toPrimitiveName, toPrimitiveVariantOfHelper } from "./program/to-primitive-variants.js";

/**
 * The function a helper symbol names, if it is a shared one: an OrdinaryToPrimitive variant's `(value)`, or (#7914) an
 * Array.prototype algorithm's `(this, args)` (`program/dynamic-array-algorithms.ts`).
 */
function sharedHelper(symbol: string): { readonly name: string; readonly parameters: readonly string[] } | undefined {
  const variant = toPrimitiveVariantOfHelper(symbol);
  if (variant !== undefined) return { name: toPrimitiveName(variant), parameters: ["value"] };
  const algorithm = arrayAlgorithmOfHelper(symbol);
  return algorithm === undefined ? undefined : { name: arrayAlgorithmName(algorithm), parameters: ["this", "args"] };
}

/**
 * `functions` with each call of a shared helper symbol retargeted to its function, followed by those functions: lifted
 * into `host` on a helper's first call and legalized by `legalize`. A helper's own algorithm may
 * convert too, which lifts the helper it calls.
 */
export function liftSharedHelpers(
  functions: readonly IrFunction[],
  host: LiftedFunctionHost,
  legalize: (helper: IrFunction) => IrFunction,
): IrFunction[] {
  const helpers = new Map<string, IrFuncRef>();
  const helperOf = ({ binding }: IrFuncRef): IrFuncRef | undefined => {
    if (binding.kind !== "runtime") return undefined;
    const shared = sharedHelper(binding.symbol);
    if (shared === undefined) return undefined;
    let lifted = helpers.get(shared.name);
    if (lifted === undefined)
      helpers.set(shared.name, (lifted = liftHelperFunction(host, shared.name, binding.symbol, shared.parameters)));
    return lifted;
  };
  const retargeted = functions.map((fn) => retargetCalls(fn, helperOf));
  // `host.lifted` grows while a helper's own calls are retargeted.
  for (let next = 0; next < host.lifted.length; next++)
    retargeted.push(retargetCalls(legalize(host.lifted[next]!), helperOf));
  return retargeted;
}
