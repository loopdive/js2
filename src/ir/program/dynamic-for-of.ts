// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7839) A for-of over a dynamic value on the Prepared path, run as %ArrayIteratorPrototype%.next runs it
 * (§23.1.5.2.1): the front end loops over the indices with an ordinary [[Get]] per step and asks the two helpers
 * expanded here.
 *
 * - `IR_DYN_FOR_OF_ARRAY` (`dynamic-for-of-helper.ts`) is GetIterator's precondition (§7.4.2). A realm array whose
 *   iterator is the default one passes through. The realm holds no default `@@iterator` (`accessIteratorKey`), so any
 *   `@@iterator` the walk from the array to %Array.prototype% finds was made by the program, and the array iterates
 *   only where the walk finds none and meets no identity-only object. `undefined` and `null` are GetMethod's
 *   TypeError. Every other value is the named run-time abort: its iteration (a String's code points, a user iterator)
 *   has no lowering yet.
 * - `IR_DYN_LENGTH_OF_ARRAY_LIKE` is LengthOfArrayLike (§7.3.18), which `next` reads on every step.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import { lengthOfArrayLike } from "./dynamic-array-like.js";
import { keyPathReaches, unmodelledKeyPath } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { indexKey } from "./dynamic-array-like.js";
import { slotLoop, successor } from "./dynamic-index-loop.js";
import { BOOLEAN, numberConst } from "./dynamic-value-types.js";
import { holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** `IR_DYN_FOR_OF_ARRAY(value)`: `value` where its iterator is the realm array's default one. */
export const dynamicForOfArray = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  defaultIteratedArray(b, instr, instr.args[0]!, instr.result!);

/** GetIterator's precondition (the module doc) of `value` at `instr`: `value` itself into `result`, where it passes. */
export function defaultIteratedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const abort = (r: IrValueId) => b.abort(instr, "for-of over a value whose iterator the realm does not run", r);
  // No identity-only object on the chain (its keys are unknown), then no `@@iterator` up to %Array.prototype%.
  const defaultIterator = (r: IrValueId): IrInstr[] => {
    const key = b.fresh();
    const unresolved = unmodelledKeyPath(b, instr, value, key, false);
    const reachesPrototype = (s: IrValueId) => {
      const walk = keyPathReaches(b, value, "%Array.prototype%", key);
      return [...walk.instrs, b.branch(walk.precedes, (t) => [carried(value, t)], abort, s, CARRIER)];
    };
    return [
      ...wellKnownSymbol(b, "iterator", key),
      ...unresolved.instrs,
      b.branch(unresolved.unmodelled, abort, reachesPrototype, r, CARRIER),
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
  return b.kindChain(instr, value, result, arm, b.kinds.kindsOf(value), CARRIER);
}

/**
 * (#8091) `step(value, index)` for each value `iterable` yields where it passes GetIterator's precondition
 * ({@link defaultIteratedArray}), as %ArrayIteratorPrototype%.next yields them: LengthOfArrayLike, then Get, on every
 * round. The loop's index lives in the slot `${name} index`.
 */
export function forEachIterated(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  iterable: IrValueId,
  name: string,
  step: (value: IrValueId, index: IrValueId) => IrInstr[],
): IrInstr[] {
  const [array, zero] = [b.fresh(), b.fresh()];
  return [
    ...defaultIteratedArray(b, instr, iterable, array),
    numberConst(0, zero),
    ...slotLoop(
      b,
      b.slot(`${name} index`, { kind: "f64" }),
      zero,
      (index, inside) => {
        const length = b.fresh();
        return [
          ...lengthOfArrayLike(b, instr, array, length).instrs,
          { kind: "binary", op: "f64.lt", lhs: index, rhs: length, result: inside, resultType: BOOLEAN },
        ];
      },
      (index, next) => {
        const [key, value] = [b.fresh(), b.fresh()];
        return [
          ...indexKey(b, index, key),
          realmCall("js.object.get", [array, key, array], value),
          ...step(value, index),
          ...successor(b, index, next),
        ];
      },
    ),
  ];
}

/** `IR_DYN_LENGTH_OF_ARRAY_LIKE(array)`: the Number LengthOfArrayLike of an array the precondition passed. */
export function dynamicLengthOfArrayLike(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  return lengthOfArrayLike(b, instr, instr.args[0]!, instr.result!).instrs;
}
