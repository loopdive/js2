// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8541) [[Get]], [[HasProperty]], [[Set]] and [[Delete]], and (#9082) the internal methods that read an object without
 * its values, of an object that may be a proxy. An ordinary object answers them by its realm body; a proxy by its trap
 * (`proxy-operations.ts`), whose steps are too many to write at every site. A site calls the operation's helper symbol,
 * and the program holds one function per operation its sites call, lifted like the shared conversions
 * (`src/ir/objects/shared-functions.ts`). Where the object is known to be no proxy, as everywhere in a program that
 * holds none, the site calls the realm body itself.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import { namedKey, realmCall, type NamedGet } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst } from "./dynamic-value-types.js";
import { sharedCall, sharedFunctionFamily } from "./shared-function-family.js";

/** The operands of each operation, by name; the operation is named like its realm body. */
const PARAMETERS = {
  get: ["object", "key", "receiver"],
  has: ["object", "key"],
  set: ["object", "key", "value", "receiver"],
  delete: ["object", "key"],
  "get-prototype-of": ["object"],
  "is-extensible": ["object"],
  "own-descriptor": ["object", "key"],
  "own-keys": ["object"],
  inherits: ["object", "prototype"],
  "for-in-keys": ["object"],
  "for-in-visits": ["object", "key"],
  "get-stored": ["object", "key", "receiver"],
  "set-stored": ["object", "key", "value", "receiver"],
} as const;

export type ObjectOperation = keyof typeof PARAMETERS;
/** (#9190) [[Get]] and [[Set]] by a guarded key (`dynamic-guarded-keys.ts`), which no realm body answers. */
export type GuardedOperation = "get-stored" | "set-stored";
export type RealmOperation = Exclude<ObjectOperation, GuardedOperation>;
type ValuesOf<P extends readonly string[]> = { readonly [I in keyof P]: IrValueId };
export type ObjectOperands<O extends ObjectOperation> = ValuesOf<(typeof PARAMETERS)[O]>;

/** The operations that answer a value; the others answer a Boolean. */
const ANSWERS_VALUE: readonly ObjectOperation[] = [
  "get",
  "get-prototype-of",
  "own-descriptor",
  "own-keys",
  "for-in-keys",
  "get-stored",
];

export const objectOperationType = (operation: ObjectOperation): IrType =>
  ANSWERS_VALUE.includes(operation) ? CARRIER : BOOLEAN;

/** The operations' shared functions. */
export const SHARED_OBJECT_OPERATION = sharedFunctionFamily("object", PARAMETERS, objectOperationType);

/** The call of the shared function of `operation` over its operands (the object first), into `result`. */
export const sharedObjectOperation = <O extends ObjectOperation>(
  operation: O,
  operands: ObjectOperands<O>,
  result: IrValueId,
): IrInstr =>
  sharedCall({}, SHARED_OBJECT_OPERATION.helperOf(operation), operands, result, objectOperationType(operation));

/** The realm's body of `operation`, which is named like it; a for-in's visit asks whether the key is still there. */
export const realmBodyOf = (operation: RealmOperation) =>
  operation === "for-in-visits" ? "js.object.has" : (`js.object.${operation}` as const);

/** `operation` of its operands (the object first) into `result`. */
export const objectOperation = <O extends RealmOperation>(
  b: Pick<ChainBuilders, "kinds">,
  operation: O,
  operands: ObjectOperands<O>,
  result: IrValueId,
): IrInstr =>
  b.kinds.kindsOf(operands[0]!).includes("proxy")
    ? sharedObjectOperation(operation, operands, result)
    : realmCall(realmBodyOf(operation), operands, result);

/** Test an own property without walking the prototype chain. An arm reads its value on a hit,
 * while a presence or enumerability query answers true. Only a miss needs `otherwise`. */
export const ownOr =
  (b: ChainBuilders, own: IrValueId, key: IrValueId, held: Arm | "present" | "enumerable", otherwise: Arm): Arm =>
  (r) => {
    const has = b.fresh();
    const read = typeof held === "function";
    return [
      ...b.selectorCall("js.object.has-own", [own, key], Number(held === "enumerable"), has),
      b.branch(has, read ? held : (s) => [booleanConst(true, s)], otherwise, r, read ? CARRIER : BOOLEAN),
    ];
  };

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
