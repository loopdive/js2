// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7777) A program's shared OrdinaryToPrimitive: one derived function of the entry's initializer per variant a
 * conversion site calls (`program/to-primitive-variants.ts`), `(value) -> primitive`, whose body the dynamic-value
 * legalization writes as the algorithm. The helpers are lifted once every unit is lowered, from the calls the units
 * hold: a variant no site calls has no function, so it asks nothing of the program (its algorithm calls through the
 * dispatcher, which a program with a closure that is not dispatchable cannot hold).
 * (#8415) The coroutine of Array.fromAsync is lifted the same way, from the calls the built-in's algorithm makes.
 */
import { IR_DYN_ARRAY_FROM_ASYNC } from "../../shared/contracts/array-from-async-helper.js";
import { liftArrayFromAsync } from "../async/array-from-async.js";
import { liftHelperFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import type { IrFuncRef, IrFunction } from "../nodes.js";
import { F64 } from "../program/dynamic-value-types.js";
import { retargetCalls } from "../program/retarget-calls.js";
import { sharedConversionFunction } from "../program/to-primitive-variants.js";

/** The function a helper symbol names, lifted into `host`, if it names one a program shares. */
function liftShared(host: LiftedFunctionHost, symbol: string): IrFuncRef | undefined {
  if (symbol === IR_DYN_ARRAY_FROM_ASYNC) return liftArrayFromAsync(host);
  const conversion = sharedConversionFunction(symbol);
  return (
    conversion &&
    liftHelperFunction(host, conversion.name, symbol, ["value"], undefined, conversion.number ? F64 : undefined)
  );
}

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
    const lifted = helpers.get(binding.symbol) ?? liftShared(host, binding.symbol);
    if (lifted !== undefined) helpers.set(binding.symbol, lifted);
    return lifted;
  };
  const retargeted = functions.map((fn) => retargetCalls(fn, helperOf));
  // `host.lifted` grows while a helper's own calls are retargeted.
  for (let next = 0; next < host.lifted.length; next++)
    retargeted.push(retargetCalls(legalize(host.lifted[next]!), helperOf));
  return retargeted;
}
