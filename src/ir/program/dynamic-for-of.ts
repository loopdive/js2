// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7839) A for-of over a dynamic value on the Prepared path, run as %ArrayIteratorPrototype%.next runs it
 * (§23.1.5.2.1): the front end loops over the indices with an ordinary [[Get]] per step and asks the two helpers
 * expanded here.
 *
 * - {@link IR_DYN_FOR_OF_ARRAY} is GetIterator's precondition (§7.4.2). A realm array whose iterator is the default
 *   one passes through. The realm holds no default `@@iterator` (`accessIteratorKey`), so any `@@iterator` the walk
 *   from the array to %Array.prototype% finds was made by the program, and the array iterates only where the walk
 *   finds none and meets no identity-only object. `undefined` and `null` are GetMethod's TypeError. Every other value
 *   is the named run-time abort: its iteration (a String's code points, a user iterator) has no lowering yet.
 * - {@link IR_DYN_LENGTH_OF_ARRAY_LIKE} is LengthOfArrayLike (§7.3.18), which `next` reads on every step.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import { lengthOfArrayLike } from "./dynamic-array-like.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

export const IR_DYN_FOR_OF_ARRAY = "__ir_dyn_for_of_array";
export const IR_DYN_LENGTH_OF_ARRAY_LIKE = "__ir_dyn_length_of_array_like";

type Call = Extract<IrInstr, { kind: "call" }>;

/** `IR_DYN_FOR_OF_ARRAY(value)`: `value` where its iterator is the realm array's default one. */
export function dynamicForOfArray(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const value = instr.args[0]!;
  const abort = (r: IrValueId) => b.abort(instr, "for-of over a value whose iterator the realm does not run", r);
  // No identity-only object on the chain (its keys are unknown), then no `@@iterator` up to %Array.prototype%.
  const defaultIterator = (r: IrValueId): IrInstr[] => {
    const [key, absent, unmodelled, prototype, reached] = [b.fresh(), b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    const reachesPrototype = (s: IrValueId) => [
      ...b.realmIntrinsic("%Array.prototype%", prototype),
      ...b.selectorCall("js.object.key-path-unresolved", [value, prototype, key], 0, reached),
      b.branch(reached, (t) => [carried(value, t)], abort, s, CARRIER),
    ];
    return [
      realmCall("js.object.symbol-iterator", [], key),
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...b.selectorCall("js.object.key-path-unresolved", [value, absent, key], 0, unmodelled),
      b.branch(unmodelled, abort, reachesPrototype, r, CARRIER),
    ];
  };
  const array = (r: IrValueId): IrInstr[] => {
    const brand = b.fresh();
    return [
      ...b.selectorCall("js.object.has-brand", [value], REALM_BRAND.array, brand),
      b.branch(brand, defaultIterator, abort, r, CARRIER),
    ];
  };
  const holdsArrays = holdsFamily(b.program, "array");
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "undefined" || kind === "null") return typeErrorAnswer(b, instr, `${kind} is not iterable`, r);
    return holdsArrays && isOrdinaryObject(kind) ? array(r) : abort(r);
  };
  return b.kindChain(instr, value, instr.result!, arm, b.kinds.kindsOf(value), CARRIER);
}

/** `IR_DYN_LENGTH_OF_ARRAY_LIKE(array)`: the Number LengthOfArrayLike of an array the precondition passed. */
export function dynamicLengthOfArrayLike(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  return lengthOfArrayLike(b, instr, instr.args[0]!, instr.result!).instrs;
}
