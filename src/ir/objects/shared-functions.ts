// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7777, #8455) A program's shared functions: one derived function of the entry's initializer per helper symbol a
 * site calls (a conversion of `program/to-primitive-variants.ts`, a built-in of `program/dynamic-builtin-call.ts`,
 * (#8474, #8835) the `+` of `program/dynamic-addition.ts` and the `==` of `program/dynamic-comparisons.ts`), whose body
 * the dynamic-value legalization writes as the algorithm. The functions are lifted once every unit is lowered, from the
 * calls the units hold: a symbol no site calls has no function, so it asks nothing of the program (its algorithm may
 * call through the dispatcher, which a program with a closure that is not dispatchable cannot hold).
 *
 * (#8541) An object operation of `program/dynamic-object-operations.ts` is one too, and so are (#8853) a property
 * access's TypeError (`program/dynamic-property-errors.ts`) and (#8863) a member access with a computed key
 * (`program/dynamic-shared-member-access.ts`).
 */
import { liftHelperFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import type { IrFuncRef, IrFunction } from "../nodes.js";
import { sharedConstruct } from "../program/dynamic-construct.js";
import { sharedPropertyError } from "../program/dynamic-property-errors.js";
import { sharedBuiltinFunction } from "../program/dynamic-realm-calls.js";
import { retargetCalls } from "../program/retarget-calls.js";
import { sharedConversionFunction } from "../program/to-primitive-variants.js";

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
    const { symbol } = binding;
    const shared =
      sharedConversionFunction(symbol) ??
      sharedBuiltinFunction(symbol) ??
      sharedConstruct(symbol) ??
      sharedPropertyError(symbol);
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
