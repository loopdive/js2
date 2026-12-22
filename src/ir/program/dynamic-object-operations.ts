// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8541) [[Get]], [[HasProperty]], [[Set]] and [[Delete]] of an object that may be a proxy. An ordinary object answers
 * them by its realm body; a proxy by its trap (`dynamic-proxy.ts`), whose steps are too many to write at every site. A
 * site calls the operation's helper symbol, and the program holds one function per operation its sites call, lifted
 * like the shared conversions (`src/ir/objects/to-primitive-helpers.ts`). Where the object is known to be no proxy, as
 * everywhere in a program that holds none, the site calls the realm body itself.
 */
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { namedKey, realmCall, type NamedGet } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";

/** The operands of each operation, by name. */
const PARAMETERS = {
  get: ["object", "key", "receiver"],
  has: ["object", "key"],
  set: ["object", "key", "value", "receiver"],
  delete: ["object", "key"],
} as const;

export type ObjectOperation = keyof typeof PARAMETERS;
type ValuesOf<P extends readonly string[]> = { readonly [I in keyof P]: IrValueId };
export type ObjectOperands<O extends ObjectOperation> = ValuesOf<(typeof PARAMETERS)[O]>;

/** The type of the operation's answer: the property's value, or a Boolean. */
export const objectOperationType = (operation: ObjectOperation): IrType => (operation === "get" ? CARRIER : BOOLEAN);

/** The helper symbol of an operation's shared function. */
export const objectOperationHelper = (operation: ObjectOperation): string => `__ir_object_${operation}`;

/** The shared functions, by helper symbol. */
export const OBJECT_OPERATION_FUNCTIONS = (Object.keys(PARAMETERS) as ObjectOperation[]).map(
  (operation) =>
    [
      objectOperationHelper(operation),
      {
        name: `__object_${operation}`,
        parameters: PARAMETERS[operation],
        resultType: objectOperationType(operation),
      },
    ] as const,
);

/** `operation` of its operands (the object first) into `result`. */
export function objectOperation<O extends ObjectOperation>(
  b: Pick<ChainBuilders, "kinds">,
  operation: O,
  operands: ObjectOperands<O>,
  result: IrValueId,
): IrInstr {
  const args = operands as readonly IrValueId[];
  if (!b.kinds.kindsOf(args[0]!).includes("proxy")) return realmCall(`js.object.${operation}`, args, result);
  const target = irRuntimeFuncRef(objectOperationHelper(operation));
  return { kind: "call", target, args, result, resultType: objectOperationType(operation) };
}

/** Get(`object`, `name`) into `result`, and the key it reads: `getNamed` of an object that may be a proxy. */
export function getNamedOf(
  b: Pick<ChainBuilders, "kinds" | "fresh" | "text">,
  object: IrValueId,
  name: string,
  result: IrValueId,
): NamedGet {
  const { key, instrs } = namedKey(b, name);
  return { key, instrs, get: objectOperation(b, "get", [object, key, object], result) };
}
