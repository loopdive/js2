// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7839) A for-of over a dynamic value on the Prepared path, run as %ArrayIteratorPrototype%.next runs it
 * (§23.1.5.2.1): the front end loops over the indices with an ordinary [[Get]] per step and asks the two helpers
 * expanded here.
 *
 * - `IR_DYN_FOR_OF_ARRAY` (`dynamic-for-of-helper.ts`) is GetIterator's precondition (§7.4.2), answered by
 *   {@link iteratorMethodOf}: an object whose `@@iterator` is the default array iterator passes through, and one without
 *   `@@iterator`, `undefined` and `null` are GetIterator's TypeError. Every other value is the named run-time abort:
 *   its iteration (a String's code points, a TypedArray's, a user iterator) has no lowering yet.
 * - `IR_DYN_LENGTH_OF_ARRAY_LIKE` is LengthOfArrayLike (§7.3.18), which `next` reads on every step.
 *
 * (#8083) {@link iteratorMethodOf} also answers a built-in that reads an object without an iterator as an array-like
 * (Array.from, a TypedArray constructor).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND, TYPED_ARRAY_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import { indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { arrayLength } from "./dynamic-typed-array-methods.js";
import { branded } from "./dynamic-builtin-methods.js";
import { keyPathReaches, unmodelledKeyPath, wellKnownSymbolGet } from "./dynamic-member-access.js";
import { slotLoop, successor } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import type { Arm } from "./dynamic-value-chains.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";

type Call = Extract<IrInstr, { kind: "call" }>;

const ARRAY_PROTOTYPE = "%Array.prototype%";

/** `IR_DYN_FOR_OF_ARRAY(value)`: `value` where its iterator is the realm array's default one. */
export const dynamicForOfArray = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  defaultIteratedArray(b, instr, instr.args[0]!, instr.result!);

/**
 * GetIterator's precondition (the module doc) of `value` at `instr`: `value` itself into `result`, where its iterator
 * is the default array iterator ({@link iteratorMethodOf}). An object without `@@iterator` is GetIterator's TypeError;
 * a TypedArray's iterator reads its length without a [[Get]], which the front end's step does not, so it aborts.
 */
export function defaultIteratedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const abort = (r: IrValueId) => b.abort(instr, "for-of over a value whose iterator the realm does not run", r);
  const iterated = (_: IteratedLength, family: IteratedFamily): Arm =>
    family === "array" ? (r) => [carried(value, r)] : abort;
  const notIterable: Arm = (r) => typeErrorAnswer(b, instr, "object is not iterable", r);
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "undefined" || kind === "null") return typeErrorAnswer(b, instr, `${kind} is not iterable`, r);
    if (!isOrdinaryObject(kind) && kind !== "function") return abort(r);
    return iteratorMethodOf(b, instr, value, kind, "for-of", iterated, notIterable)(r);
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

/** The length an array iterator's `next` reads of what it iterates on each step (§23.1.5.2.1), into the Number `result`. */
export type IteratedLength = (object: IrValueId, result: IrValueId) => IrInstr[];

/** The family whose default iterator a walk found: an Array's (%Array.prototype%) or a TypedArray's. */
export type IteratedFamily = "array" | "typedArray";

/**
 * (#8083) GetMethod(`object`, @@iterator) (§7.3.10) for a built-in that iterates an object with an iterator and reads
 * any other as an array-like (Array.from), as far as the realm answers it. The realm omits the default iterators
 * (`unheldSymbolKeyOwners`), so a walk that reaches %Array.prototype% first, or a TypedArray's that reaches
 * %TypedArray.prototype%, finds theirs: `iterated` by the length its `next` reads. Otherwise a method that is
 * `undefined` or `null` is `arrayLike`. Any other method (a program's, a default the realm omits) and a walk through an
 * identity-only object are the run-time abort for `what`. The identity-only walk is ruled out before the array test,
 * whose walk would answer it too (`keyPathReaches`), and the method's Get repeats neither (`wellKnownSymbolGet`'s
 * `settled`); a TypedArray's walk meets only its prototype before %TypedArray.prototype%. `iterated` is told the
 * family whose iterator the walk found. `kind` is the object's: a function carries no realm brand (`js.object.has-brand` reads an
 * ordinary object's flags), so it is never a TypedArray.
 */
export function iteratorMethodOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  kind: CarrierKind,
  what: string,
  iterated: (length: IteratedLength, family: IteratedFamily) => Arm,
  arrayLike: Arm,
): Arm {
  const key = b.fresh();
  const settled = holdsFamily(b.program, "array") ? [ARRAY_PROTOTYPE] : [];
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
      ...wellKnownSymbolGet(b.memberAccess, instr, object, "iterator", key, settled, value),
      ...b.anyKind(instr, ["undefined", "null"], value, absent),
      b.branch(absent, arrayLike, iterable, r, CARRIER),
    ];
  };
  const array: Arm = settled.length
    ? reaching(
        ARRAY_PROTOTYPE,
        iterated((o, r) => lengthOfArrayLike(b, instr, o, r).instrs, "array"),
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
            iterated((o, r) => [arrayLength(o, r)], "typedArray"),
            modelled,
          ),
          modelled,
        )
      : modelled;
  return (r) => [...wellKnownSymbol(b, "iterator", key), ...typedArray(r)];
}
