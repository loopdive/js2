// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Calls of functions that are values, and the function literals that such a value can be. */
import { closureMethodArity } from "../core/closure-invocation-callables.js";
import { calledIntrinsic, isPlainCarrier, matchesLiftedSignature } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrCall, IrInstrClosureNew, IrValueId } from "../core/nodes.js";
import { functionContents } from "./function-contents.js";

export interface ValueCall {
  readonly callee: IrValueId;
  readonly args: readonly IrValueId[];
}

/** What `call` calls, if the function is found at run time. */
export function dispatchedCall(call: IrInstrCall): ValueCall | undefined {
  const symbol = calledIntrinsic(call);
  const [_receiver, callee, ...args] = call.args;
  const isDispatched = symbol !== undefined && closureMethodArity(symbol) === args.length;
  return isDispatched && isPlainCarrier(call.resultType) ? { callee: callee!, args } : undefined;
}

/** What `instr` calls, if that is a value. */
export function valueCall(instr: IrInstr): ValueCall | undefined {
  if (instr.kind === "closure.call") return instr;
  return instr.kind === "call" ? dispatchedCall(instr) : undefined;
}

/** Whether the function that `creation` makes takes the arguments of `call` as they are; it leaves those it has no parameter for. */
export const takesArgumentsOf = ({ args }: ValueCall, { signature }: IrInstrClosureNew): boolean =>
  args.length >= signature.params.length;

/** Every consumed argument and the answer already have the dispatcher's carrier, and there is no arity adaptation. */
export function takesGeneralValues(fn: IrFunction): boolean {
  const { signature, parameters } = fn.closureSubtype ?? {};
  return (
    parameters?.kind === "fixed" &&
    matchesLiftedSignature(fn, signature!) &&
    parameters.publicLength === (signature!.defaultParamStart ?? parameters.count) &&
    fn.params.length === parameters.count + 1 &&
    fn.params.slice(1).every((p) => isPlainCarrier(p.type)) &&
    isPlainCarrier(fn.resultTypes[0])
  );
}

/** The function of `creation`, if nothing but its calls runs it. */
export function literalOf(
  creation: IrInstrClosureNew,
  units: ReadonlyMap<IrFunction["unitId"], IrFunction>,
): IrFunction | undefined {
  const { binding } = creation.liftedFunc;
  const fn = binding.kind === "unit" ? units.get(binding.unitId) : undefined;
  if (!fn || creation.hostOneShot || creation.domCallbackAuthority) return undefined;
  return matchesLiftedSignature(fn, creation.signature) ? fn : undefined;
}

/** Gives `values` also the names that their general values have. */
export function throughCarriers<T>(fn: IrFunction, values: Map<IrValueId, T>): Map<IrValueId, T> {
  for (const copy of functionContents(fn).ofKind("coerce.to_externref")) {
    const source = values.get(copy.value);
    if (source !== undefined) values.set(copy.result!, source);
  }
  return values;
}
