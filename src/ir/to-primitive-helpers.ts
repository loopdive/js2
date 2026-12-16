// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7777) A program's shared OrdinaryToPrimitive: one derived function of the entry's initializer per variant a
 * conversion site calls (`program/to-primitive-variants.ts`), `(value) -> primitive`, whose body the dynamic-value
 * legalization writes as the algorithm. The helpers are lifted once every unit is lowered, from the calls the units
 * hold: a variant no site calls has no function, so it asks nothing of the program (its algorithm calls through the
 * dispatcher, which a program with a closure that is not dispatchable cannot hold).
 */
import { liftHelperFunction, type LiftedFunctionHost } from "./lifted-helper-function.js";
import type { IrFuncRef, IrFunction } from "./nodes.js";
import { F64 } from "./program/dynamic-value-types.js";
import { retargetCalls } from "./program/retarget-calls.js";
import {
  NUMBER_FALLBACK_HELPER,
  toPrimitiveName,
  toPrimitiveVariantOfHelper,
} from "./program/to-primitive-variants.js";

/**
 * `functions` with each call of a variant's helper symbol retargeted to that variant's function, followed by those
 * functions: lifted into `host` on a variant's first call and legalized by `legalize`. A helper's own algorithm may
 * convert too, which lifts the helper it calls.
 */
export function liftToPrimitiveHelpers(
  functions: readonly IrFunction[],
  host: LiftedFunctionHost,
  legalize: (helper: IrFunction) => IrFunction,
): IrFunction[] {
  const helpers = new Map<string, IrFuncRef>();
  const helperOf = ({ binding }: IrFuncRef): IrFuncRef | undefined => {
    if (binding.kind !== "runtime") return undefined;
    const numeric = binding.symbol === NUMBER_FALLBACK_HELPER;
    const variant = toPrimitiveVariantOfHelper(binding.symbol);
    const name = numeric ? "__to_number_slow" : variant && toPrimitiveName(variant);
    if (name === undefined) return undefined;
    let lifted = helpers.get(name);
    if (lifted === undefined) {
      lifted = liftHelperFunction(host, name, binding.symbol, ["value"], undefined, numeric ? F64 : undefined);
      helpers.set(name, lifted);
    }
    return lifted;
  };
  const retargeted = functions.map((fn) => retargetCalls(fn, helperOf));
  // `host.lifted` grows while a helper's own calls are retargeted.
  for (let next = 0; next < host.lifted.length; next++)
    retargeted.push(retargetCalls(legalize(host.lifted[next]!), helperOf));
  return retargeted;
}
