// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7777, #8455, #8585) A program's shared functions: one derived function of the entry's initializer per helper symbol
 * a site calls (a conversion or an algorithm of `program/to-primitive-variants.ts`, a built-in of
 * `program/dynamic-builtin-call.ts`, a `new` of `program/dynamic-construct.ts`), whose body the dynamic-value
 * legalization writes as the algorithm. The functions are lifted once every unit is lowered, from the calls the units
 * hold: a symbol no site calls has no function, so it asks nothing of the program (its algorithm may call through the
 * dispatcher, which a program with a closure that is not dispatchable cannot hold).
 */
import { liftHelperFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import type { IrFuncRef, IrFunction } from "../nodes.js";
import { sharedConstruct } from "../program/dynamic-construct.js";
import { sharedBuiltinFunction } from "../program/dynamic-realm-calls.js";
import { retargetCalls } from "../program/retarget-calls.js";
import type { SharedFunction } from "../program/shared-function.js";
import { sharedAlgorithmFunction } from "../program/to-primitive-variants.js";

/** The families of shared functions: each names the function of a helper symbol of its own, if the symbol is one. */
const FAMILIES: readonly ((symbol: string) => SharedFunction | undefined)[] = [
  sharedAlgorithmFunction,
  sharedBuiltinFunction,
  sharedConstruct,
];

function sharedFunction(symbol: string): SharedFunction | undefined {
  for (const family of FAMILIES) {
    const shared = family(symbol);
    if (shared !== undefined) return shared;
  }
  return undefined;
}

/**
 * `functions` with each call of a shared function's helper symbol retargeted to that function, followed by those
 * functions: lifted into `host` on a symbol's first call and legalized by `legalize`. A shared function's own algorithm
 * may call another, which lifts that one.
 */
export function liftSharedFunctions(
  functions: readonly IrFunction[],
  host: LiftedFunctionHost,
  legalize: (helper: IrFunction) => IrFunction,
): IrFunction[] {
  const helpers = new Map<string, IrFuncRef>();
  const helperOf = ({ binding }: IrFuncRef): IrFuncRef | undefined => {
    if (binding.kind !== "runtime") return undefined;
    const shared = sharedFunction(binding.symbol);
    if (shared === undefined) return undefined;
    const { name, parameters, result } = shared;
    let lifted = helpers.get(name);
    if (lifted === undefined) {
      lifted = liftHelperFunction(host, name, binding.symbol, parameters, undefined, result);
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
