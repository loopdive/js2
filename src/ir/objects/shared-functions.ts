// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7777, #8455) A program's shared functions: one derived function of a startup initializer per helper symbol a
 * site calls (a conversion of `program/to-primitive-variants.ts`, a built-in of `program/dynamic-builtin-call.ts`,
 * (#8474, #8835, #9106) `+` of `program/dynamic-addition.ts`, `==` and `<` of `program/dynamic-comparisons.ts`), whose body
 * the dynamic-value legalization writes as the algorithm. The functions are lifted once every unit is lowered, from the
 * calls the units hold: a symbol no site calls has no function, so it asks nothing of the program (its algorithm may
 * call through the dispatcher, which a program with a closure that is not dispatchable cannot hold).
 *
 * (#8541) An object operation of `program/dynamic-object-operations.ts` is one too, and so are (#8853) a property
 * access's TypeError (`program/dynamic-property-errors.ts`), (#8863) a member access with a computed key
 * (`program/dynamic-shared-member-access.ts`), (#8979) the fill of a collection from an iterable
 * (`program/dynamic-shared-collection-fill.ts`), the coroutines of (#8415) Array.fromAsync and (#8898)
 * AsyncDisposableStack.prototype.disposeAsync, which the built-ins' algorithms call, (#9600) an access by a name
 * the program uses often (`program/dynamic-shared-named-access.ts`), and (#8781) ArraySpeciesCreate's
 * test for another realm's %Array% (`program/dynamic-array-species.ts`) and a constructor's default prototype in its
 * own realm (`program/default-prototype-family.ts`).
 */
import { IR_DYN_ARRAY_FROM_ASYNC } from "../../shared/contracts/array-from-async-helper.js";
import { IR_DYN_DISPOSE_ASYNC } from "../../shared/contracts/dynamic-disposal-helper.js";
import { liftDisposeAsync } from "../async/async-disposal.js";
import { liftArrayFromAsync } from "../async/array-from-async.js";
import { liftHelperFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import type { IrFuncRef, IrFunction } from "../nodes.js";
import { sharedDefaultPrototype } from "../program/default-prototype-family.js";
import { sharedRealmArray } from "../program/dynamic-array-species.js";
import { sharedConstruct } from "../program/dynamic-construct.js";
import { sharedPropertyError } from "../program/dynamic-property-errors.js";
import { sharedNamedAccess } from "../program/dynamic-shared-named-access.js";
import { sharedBuiltinFunction } from "../program/dynamic-realm-calls.js";
import { retargetCalls } from "../program/retarget-calls.js";
import { sharedConversionFunction } from "../program/to-primitive-variants.js";

/** The coroutines a built-in's algorithm starts, by helper symbol. */
const COROUTINES: ReadonlyMap<string, (host: LiftedFunctionHost) => IrFuncRef> = new Map([
  [IR_DYN_ARRAY_FROM_ASYNC, liftArrayFromAsync],
  [IR_DYN_DISPOSE_ASYNC, liftDisposeAsync],
]);

/** The function a helper symbol names, lifted into `host`, if it names one a program shares. */
function liftShared(host: LiftedFunctionHost, symbol: string): IrFuncRef | undefined {
  const coroutine = COROUTINES.get(symbol);
  if (coroutine) return coroutine(host);
  const shared =
    sharedConversionFunction(symbol) ??
    sharedBuiltinFunction(symbol) ??
    sharedConstruct(symbol) ??
    sharedNamedAccess(symbol) ??
    sharedRealmArray(symbol) ??
    sharedDefaultPrototype(symbol) ??
    sharedPropertyError(symbol);
  if (shared === undefined) return undefined;
  const { name, parameters, result: resultType, parameterTypes, realmOfParameter } = shared;
  return liftHelperFunction(host, name, symbol, parameters, { resultType, parameterTypes, realmOfParameter });
}

/**
 * `functions` with each call of a shared function's helper symbol retargeted to that function, followed by those
 * functions: lifted into `host` on a symbol's first call and legalized by `legalize`. A shared function's own algorithm
 * may call another, which lifts that one. `liftOther` lifts the functions made of the program's sources, not of a symbol
 * alone: (#8894) an `import()`'s.
 */
export function liftSharedFunctions(
  functions: readonly IrFunction[],
  host: LiftedFunctionHost,
  legalize: (helper: IrFunction) => IrFunction,
  liftOther: (symbol: string) => IrFuncRef | undefined = () => undefined,
): IrFunction[] {
  const helpers = new Map<string, IrFuncRef>();
  const helperOf = ({ binding }: IrFuncRef): IrFuncRef | undefined => {
    if (binding.kind !== "runtime") return undefined;
    const lifted = helpers.get(binding.symbol) ?? liftShared(host, binding.symbol) ?? liftOther(binding.symbol);
    if (lifted !== undefined) helpers.set(binding.symbol, lifted);
    return lifted;
  };
  const retargeted = functions.map((fn) => retargetCalls(fn, helperOf));
  // `host.lifted` grows while a helper's own calls are retargeted.
  for (let next = 0; next < host.lifted.length; next++)
    retargeted.push(retargetCalls(legalize(host.lifted[next]!), helperOf));
  return retargeted;
}
