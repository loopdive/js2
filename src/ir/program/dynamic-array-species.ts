// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * IsArray and ArraySpeciesCreate(O, 0) for the Array.prototype algorithms that build a new array (concat, filter), in
 * the symbol-free Prepared realm.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";

/** IsArray(`value`) into the Boolean `answer`. */
export const isArrayValue = (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, answer: IrValueId) =>
  b.kindChain(instr, value, answer, (kind, r) => arrayBrandOfKind(b, value, kind)(r), b.kinds.kindsOf(value), BOOLEAN);

/**
 * ArraySpeciesCreate(`receiver`, 0) into `result`, where `isArray` is IsArray(`receiver`): an array receiver's
 * `constructor` is read before any element is copied.
 */
export function arraySpeciesCreate(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  isArray: IrValueId,
  zero: IrValueId,
  result: IrValueId,
): IrInstr {
  const ordinary = (r: IrValueId) => [realmCall("js.object.create-array", [zero], r)];
  const fromConstructor = (r: IrValueId): IrInstr[] => {
    const [ctor, valid] = [b.fresh(), b.fresh()];
    const read = getNamed(b, receiver, "constructor", ctor);
    // In the symbol-free Prepared realm only %Array% has an intrinsic @@species, returning itself.
    // Other functions have fixed intrinsic prototype chains, and ordinary object creation cannot link a function
    // as [[Prototype]] (dynamic-object-statics.ts and dynamic-function-operations.ts). Their species is undefined.
    return [
      ...read.instrs,
      read.get,
      ...b.anyKind(instr, ["undefined", "object", "function"], ctor, valid),
      b.branch(
        valid,
        ordinary,
        (s) => typeErrorAnswer(b, instr, "object.constructor[Symbol.species] is not a constructor", s),
        r,
        CARRIER,
      ),
    ];
  };
  return b.branch(isArray, fromConstructor, ordinary, result, CARRIER);
}
