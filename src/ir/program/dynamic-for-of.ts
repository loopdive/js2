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
 * (Array.from, a TypedArray constructor), and (#8097) {@link forEachIterated} one that iterates (the Map and Set
 * constructors, the Promise combinators), each over a default iterator's indices or a program iterator's protocol
 * (`dynamic-iterator-protocol.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { GENERATOR_PROTOTYPE_ID, REALM_BRAND, TYPED_ARRAY_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import { indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { arrayLength } from "./dynamic-typed-array-methods.js";
import { branded } from "./dynamic-builtin-methods.js";
import { slotLoop, successor } from "./dynamic-index-loop.js";
import {
  closingDefaultIterator,
  forEachIteratorValue,
  iteratorFromMethod,
  selfIterator,
  type RecordRead,
  type ValueStep,
} from "./dynamic-iterator-protocol.js";
import { keyPathReaches, unmodelledKeyPath, wellKnownSymbolGet } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { article, holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import type { Arm } from "./dynamic-value-chains.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";

type Call = Extract<IrInstr, { kind: "call" }>;

const ARRAY_PROTOTYPE = "%Array.prototype%";

/** `IR_DYN_FOR_OF_ARRAY(value)`: `value` where its iterator is the realm array's default one. */
export const dynamicForOfArray = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  defaultIteratedArray(b, instr, instr.args[0]!, instr.result!);

/**
 * GetIterator (§7.4.4) of `value` at `instr`, for `what`, into `result` by `iterated` ({@link iteratorMethodOf}):
 * `undefined`, `null` and an object without `@@iterator` are its TypeError; a primitive's iteration (a String's code
 * points) is the run-time abort.
 */
export function getIterator(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  what: string,
  iterated: Iterated,
  result: IrValueId,
): IrInstr[] {
  const notIterable: Arm = (r) => typeErrorAnswer(b, instr, "object is not iterable", r);
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "undefined" || kind === "null") return typeErrorAnswer(b, instr, `${kind} is not iterable`, r);
    if (!isOrdinaryObject(kind) && kind !== "function") return b.abort(instr, `${what} over ${article(kind)}`, r);
    return iteratorMethodOf(b, instr, value, kind, what, iterated, notIterable)(r);
  };
  return b.kindChain(instr, value, result, arm, b.kinds.kindsOf(value), CARRIER);
}

/**
 * GetIterator's precondition (the module doc) of `value` at `instr`: `value` itself into `result`, where its iterator
 * is the default array iterator. Any other iterator is the run-time abort: the front end's step reads indices.
 */
export function defaultIteratedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const abort: Arm = (r) => b.abort(instr, "for-of over a value whose iterator the realm does not run", r);
  const iterated = (_: ValueLoop, family: IteratedFamily): Arm =>
    family === "array" ? (r) => [carried(value, r)] : abort;
  return getIterator(b, instr, value, "for-of", iterated, result);
}

/**
 * (#8097) `step` of each value `iterable` yields (GetIterator, then IteratorStepValue until done), for `what`: a
 * default iterator's walk over indices or a program iterator's protocol, whose `step` closes it where it throws.
 * The kind chain joins its arms at a value: the loop answers `undefined`, which no caller reads.
 */
export function forEachIterated(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  iterable: IrValueId,
  what: string,
  step: ValueStep,
): IrInstr[] {
  const iterated =
    (values: ValueLoop): Arm =>
    (r) => [...values(step), b.intrinsic(instr, "js.value.undefined", [], r)];
  return getIterator(b, instr, iterable, what, iterated, b.fresh());
}

/** `IR_DYN_LENGTH_OF_ARRAY_LIKE(array)`: the Number LengthOfArrayLike of an array the precondition passed. */
export function dynamicLengthOfArrayLike(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  return lengthOfArrayLike(b, instr, instr.args[0]!, instr.result!).instrs;
}

/** The length an array iterator's `next` reads of what it iterates on each step (§23.1.5.2.1), into the Number `result`. */
type IteratedLength = (object: IrValueId, result: IrValueId) => IrInstr[];

/** The default iterators, whose `next` walks the indices of what they iterate. */
export type IndexedFamily = "array" | "typedArray";

/** The length `family`'s iterator reads: an Array's LengthOfArrayLike, a TypedArray's own length. */
export const iteratedLength =
  (b: ObjectStaticBuilders, instr: IrInstr, family: IndexedFamily): IteratedLength =>
  (object, result) =>
    family === "array" ? lengthOfArrayLike(b, instr, object, result).instrs : [arrayLength(object, result)];

/** Get(`object`, ToString(`index`)) into `value`: the value a default iterator yields at the Number `index`. */
export function elementAt(b: ObjectStaticBuilders, object: IrValueId, index: IrValueId, value: IrValueId): IrInstr[] {
  const key = b.fresh();
  return [...indexKey(b, index, key), realmCall("js.object.get", [object, key, object], value)];
}

/** The loop that runs `step` on each value an iteration yields. */
export type ValueLoop = (step: ValueStep) => IrInstr[];

/**
 * The iterator GetIterator found: an Array's or a TypedArray's default one, whose `next` walks the indices, or
 * (#8097) a program's iterator, run by the protocol (`dynamic-iterator-protocol.ts`).
 */
export type IteratedFamily = IndexedFamily | "iterator";

/**
 * What GetIterator found, for its consumer: the loop over the values and the iterator's family, and (#8109) for a
 * program's iterator the reads of its record, which a front-end loop keeps across its steps.
 */
export type Iterated = (values: ValueLoop, family: IteratedFamily, record?: () => RecordRead) => Arm;

/**
 * The values of `object` as its default array iterator yields them: on each step LengthOfArrayLike (`length`), then
 * Get of the index while it is below; the index lives in the slot `${what} index`. What `step` throws closes the
 * iterator (`closingDefaultIterator`).
 */
const indexedValues =
  (b: ObjectStaticBuilders, instr: IrInstr, what: string, object: IrValueId, family: IndexedFamily): ValueLoop =>
  (step) => {
    const zero = b.fresh();
    const below = (index: IrValueId, inside: IrValueId): IrInstr[] => {
      const end = b.fresh();
      return [
        ...iteratedLength(b, instr, family)(object, end),
        { kind: "binary", op: "f64.lt", lhs: index, rhs: end, result: inside, resultType: BOOLEAN },
      ];
    };
    return [
      numberConst(0, zero),
      ...slotLoop(b, b.slot(`${what} index`, { kind: "f64" }), zero, below, (index, next) => {
        const value = b.fresh();
        return [
          ...elementAt(b, object, index, value),
          ...closingDefaultIterator(b, instr, what, step(value, index)),
          ...successor(b, index, next),
        ];
      }),
    ];
  };

/**
 * (#8083) GetMethod(`object`, @@iterator) (§7.3.10) for a built-in that iterates an object with an iterator and reads
 * any other as an array-like (Array.from), as far as the realm answers it. The realm omits the default iterators
 * (`unheldSymbolKeyOwners`), so a walk that reaches %Array.prototype% first, or a TypedArray's that reaches
 * %TypedArray.prototype%, finds theirs. (#8097) A generator object's walk that reaches %GeneratorPrototype% finds
 * %IteratorPrototype%'s, which answers the object itself (§27.1.2.1); %GeneratorPrototype% is identity-only, so that
 * test precedes the identity-only one. Otherwise a method that is `undefined` or `null` is `arrayLike`, and any other
 * is called (GetIteratorFromMethod). `iterated` is told the loop over the values and the family of the iterator. Any
 * other walk through an identity-only object is the run-time abort for `what`; it is ruled out before the array test,
 * whose walk would answer it too (`keyPathReaches`), and the method's Get repeats neither (`wellKnownSymbolGet`'s
 * `settled`); a TypedArray's walk meets only its prototype before %TypedArray.prototype%. `kind` is the object's: a
 * function carries no realm brand (`js.object.has-brand` reads an ordinary object's flags), so it is neither a
 * TypedArray nor a generator object.
 */
export function iteratorMethodOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  kind: CarrierKind,
  what: string,
  iterated: Iterated,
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
  const byProtocol =
    (read: () => RecordRead): Arm =>
    (r) =>
      iterated(
        (step) => {
          const { instrs, record } = read();
          return [...instrs, ...forEachIteratorValue(b, instr, what, record, step)];
        },
        "iterator",
        read,
      )(r);
  const method: Arm = (r) => {
    const [value, absent] = [b.fresh(), b.fresh()];
    const called = byProtocol(() => iteratorFromMethod(b, instr, what, object, value));
    return [
      ...wellKnownSymbolGet(b.memberAccess, instr, object, "iterator", key, settled, value),
      ...b.anyKind(instr, ["undefined", "null"], value, absent),
      b.branch(absent, arrayLike, called, r, CARRIER),
    ];
  };
  const array: Arm = settled.length
    ? reaching(ARRAY_PROTOTYPE, iterated(indexedValues(b, instr, what, object, "array"), "array"), method)
    : method;
  const modelled: Arm = (r) => {
    const path = unmodelledKeyPath(b, instr, object, key, false);
    const unknown: Arm = (s) => b.abort(instr, `${what}: an object whose @@iterator the realm does not know`, s);
    return [...path.instrs, b.branch(path.unmodelled, unknown, array, r, CARRIER)];
  };
  const ownBrand = (family: "generator" | "typedArray", id: string, then: Arm, otherwise: Arm): Arm =>
    holdsFamily(b.program, family) && kind !== "function"
      ? branded(b, object, REALM_BRAND[family], reaching(id, then, otherwise), otherwise)
      : otherwise;
  const generator = ownBrand(
    "generator",
    GENERATOR_PROTOTYPE_ID,
    byProtocol(() => selfIterator(b, object)),
    modelled,
  );
  const typedArray = ownBrand(
    "typedArray",
    TYPED_ARRAY_PROTOTYPE_ID,
    iterated(indexedValues(b, instr, what, object, "typedArray"), "typedArray"),
    generator,
  );
  return (r) => [...wellKnownSymbol(b, "iterator", key), ...typedArray(r)];
}
