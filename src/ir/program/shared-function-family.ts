// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a program's shared functions (`src/ir/objects/shared-functions.ts`) are described and called with. */
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import type { IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";

/** A shared function: its parameters, and the types of those that are not dynamic, and its result unless dynamic. */
export interface SharedFunction {
  readonly name: string;
  readonly parameters: readonly string[];
  readonly parameterTypes?: ReadonlyMap<string, IrType>;
  readonly result?: IrType;
  /** (#8781) The parameter whose built-in's realm the function runs in (`IrFunction.realmOfParameter`). */
  readonly realmOfParameter?: number;
  /** (#10001) `IrFunction.isForRareCase`. */
  readonly isForRareCase?: true;
}

/** The call at the site `instr` of the shared function of the helper `symbol` on `args`, into `result`. */
export function sharedCall(
  instr: Pick<IrInstr, "site">,
  symbol: string,
  args: readonly IrValueId[],
  result: IrValueId,
  resultType: IrType,
): IrInstrCall {
  const site = instr.site === undefined ? {} : { site: instr.site };
  return { kind: "call", target: irRuntimeFuncRef(symbol), args, result, resultType, ...site };
}

/** A family of shared functions, one per member. */
export interface SharedFunctionFamily<M extends string> {
  readonly members: readonly M[];
  /** The helper symbol a site calls a member's function by. */
  readonly helperOf: (member: M) => string;
  /** The functions, by helper symbol. */
  readonly functions: readonly (readonly [string, SharedFunction])[];
}

/** The family `name` whose members take `parameters`; `resultOf` a member is its result, dynamic if left out. */
export function sharedFunctionFamily<M extends string>(
  name: string,
  parameters: Readonly<Record<M, readonly string[]>>,
  resultOf?: (member: M) => IrType,
): SharedFunctionFamily<M> {
  const members = Object.keys(parameters) as M[];
  const helperOf = (member: M) => `__ir_${name}_${member}`;
  const functionOf = (member: M): SharedFunction => ({
    name: `__${name}_${member}`,
    parameters: parameters[member],
    ...(resultOf && { result: resultOf(member) }),
  });
  return { members, helperOf, functions: members.map((member) => [helperOf(member), functionOf(member)]) };
}
