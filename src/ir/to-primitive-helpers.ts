// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7777) A program's shared OrdinaryToPrimitive: one derived function of the entry's initializer per variant a
 * conversion site calls (`program/to-primitive-variants.ts`), `(value) -> primitive`, whose body the dynamic-value
 * legalization writes as the algorithm. The helpers are lifted once every unit is lowered, from the calls the units
 * hold: a variant no site calls has no function, so it asks nothing of the program (its algorithm calls through the
 * dispatcher, which a program with a closure that is not dispatchable cannot hold).
 */
import { liftHelperFunction, type LiftedHelperHost } from "./lifted-helper-function.js";
import type { IrFuncRef, IrFunction } from "./nodes.js";
import { retargetCalls } from "./program/retarget-calls.js";
import { toPrimitiveHelper, toPrimitiveName, toPrimitiveVariantOfHelper } from "./program/to-primitive-variants.js";

/**
 * Lift the helpers `functions` call into `host` and retarget each call of a variant's helper symbol to its function,
 * in place. `legalize` is the dynamic-value legalization of a lifted helper, whose own algorithm may convert too.
 */
export function liftToPrimitiveHelpers(
  functions: IrFunction[],
  host: LiftedHelperHost,
  legalize: (helper: IrFunction) => IrFunction,
): void {
  const helpers = new Map<string, IrFuncRef>();
  const helperOf = ({ binding }: IrFuncRef): IrFuncRef | undefined => {
    const variant = binding.kind === "runtime" ? toPrimitiveVariantOfHelper(binding.symbol) : undefined;
    if (variant === undefined) return undefined;
    const name = toPrimitiveName(variant);
    const lifted = helpers.get(name) ?? liftHelperFunction(host, name, toPrimitiveHelper(variant), ["value"]);
    helpers.set(name, lifted);
    return lifted;
  };
  functions.forEach((fn, index) => {
    functions[index] = retargetCalls(fn, helperOf);
  });
  // `host.lifted` grows while a helper's own calls are retargeted.
  for (let next = 0; next < host.lifted.length; next++)
    functions.push(retargetCalls(legalize(host.lifted[next]!), helperOf));
}
