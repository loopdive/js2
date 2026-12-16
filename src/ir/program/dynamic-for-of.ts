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
 *
 * (#8083) {@link iteratorMethodOf} is the same question for a built-in that reads an object without an iterator as an
 * array-like (Array.from, a TypedArray constructor).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND, TYPED_ARRAY_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import { lengthOfArrayLike } from "./dynamic-array-like.js";
import { arrayLength } from "./dynamic-typed-array-methods.js";
import { branded } from "./dynamic-builtin-methods.js";
import { keyPathReaches, unmodelledKeyPath, wellKnownSymbolGet } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import type { Arm } from "./dynamic-value-chains.js";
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

/** `IR_DYN_LENGTH_OF_ARRAY_LIKE(array)`: the Number LengthOfArrayLike of an array the precondition passed. */
export function dynamicLengthOfArrayLike(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  return lengthOfArrayLike(b, instr, instr.args[0]!, instr.result!).instrs;
}

/** The length an array iterator's `next` reads of what it iterates on each step (§23.1.5.2.1), into the Number `result`. */
export type IteratedLength = (object: IrValueId, result: IrValueId) => IrInstr[];

/**
 * (#8083) GetMethod(`object`, @@iterator) (§7.3.10) for a built-in that iterates an object with an iterator and reads
 * any other as an array-like (Array.from), as far as the realm answers it. The realm omits the default iterators
 * (`unheldSymbolKeyOwners`), so a walk that reaches %Array.prototype% first, or a TypedArray's that reaches
 * %TypedArray.prototype%, finds theirs: `iterated` by the length its `next` reads. Otherwise a method that is
 * `undefined` or `null` is `arrayLike`. Any other method (a program's, a default the realm omits) and a walk through an
 * identity-only object are the run-time abort for `what`. The identity-only walk is ruled out before the array test,
 * whose walk would answer it too (`keyPathReaches`); a TypedArray's walk meets only its prototype before
 * %TypedArray.prototype%. `kind` is the object's: a function carries no realm brand (`js.object.has-brand` reads an
 * ordinary object's flags), so it is never a TypedArray.
 */
export function iteratorMethodOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  kind: CarrierKind,
  what: string,
  iterated: (length: IteratedLength) => Arm,
  arrayLike: Arm,
): Arm {
  const key = b.fresh();
  const reaching =
    (id: string, then: Arm, otherwise: Arm): Arm =>
    (r) => {
      const walk = keyPathReaches(b, object, id, key);
      return [...walk.instrs, b.branch(walk.precedes, then, otherwise, r, CARRIER)];
    };
  const method: Arm = (r) => {
    const [value, absent] = [b.fresh(), b.fresh()];
    const iterable: Arm = (s) => b.abort(instr, `${what}: an iterable object the realm does not iterate`, s);
    return [
      ...wellKnownSymbolGet(b.memberAccess, instr, object, "iterator", key, value),
      ...b.anyKind(instr, ["undefined", "null"], value, absent),
      b.branch(absent, arrayLike, iterable, r, CARRIER),
    ];
  };
  const array: Arm = holdsFamily(b.program, "array")
    ? reaching(
        "%Array.prototype%",
        iterated((o, r) => lengthOfArrayLike(b, instr, o, r).instrs),
        method,
      )
    : method;
  const modelled: Arm = (r) => {
    const path = unmodelledKeyPath(b, instr, object, key, false);
    const unknown: Arm = (s) => b.abort(instr, `${what}: an object whose @@iterator the realm does not know`, s);
    return [...path.instrs, b.branch(path.unmodelled, unknown, array, r, CARRIER)];
  };
  const typedArray: Arm =
    holdsFamily(b.program, "typedArray") && kind !== "function"
      ? branded(
          b,
          object,
          REALM_BRAND.typedArray,
          reaching(
            TYPED_ARRAY_PROTOTYPE_ID,
            iterated((o, r) => [arrayLength(o, r)]),
            modelled,
          ),
          modelled,
        )
      : modelled;
  return (r) => [...wellKnownSymbol(b, "iterator", key), ...typedArray(r)];
}
