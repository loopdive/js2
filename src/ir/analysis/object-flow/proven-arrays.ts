// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Which arrays are only used as such: made by the code of `array-makers.ts` or by a
// method of another (`array-methods.ts`), read and written under a number, asked for or given their `length`, changed by the methods below, and
// otherwise handed from one place of the file to another. Nothing can tell such an array from its elements and its
// length. It may have holes: a read then finds undefined, because no index is found on its prototypes. (#9151) The
// elements are numbers, or any values whose types are known. (#10028) A typed array is one of these if it is only memory of
// numbers (`number-memory-uses.ts`).
import { listUnder } from "../../../shared/contracts/list-under.js";
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { hasOnlyLength, isArrayMaker } from "./array-makers.js";
import { inheritsIndexes, iteratesByIndex, copiesToArrays } from "./array-prototypes.js";
import { needsProvenCopy, withHoles } from "./array-copies.js";
import { type ArrayMethod, isCopying } from "./array-methods.js";
import { methodOf } from "./array-calls.js";
import { ArrayUses } from "./array-uses.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, isNumber, isWhole, join, type Known, objectsOf, UNDEFINED } from "./known.js";
import type { AbstractObject } from "./objects.js";
import { NumberMemoryUses } from "./number-memory-uses.js";
import {
  type ArrayKind,
  type ElementKind,
  holdsInstances,
  hasOmission,
  hasStart,
  isNew,
  isPacked,
  isPlainLiteral,
  isSameArrayKind,
  kindOfAll,
} from "./array-forms.js";

export interface ProvenArrays {
  /** Whether the file makes such an array. */
  readonly exist: boolean;
  /** Whether the vectors of some hold references to instances. */
  readonly haveReferences: boolean;
  /** Whether `value` is a proven typed array of which the program asks for nothing but its memory; undefined where none is. */
  readonly isOnlyMemory?: (value: Known) => boolean;
  /** The kinds of the arrays, as often as an array has one. */
  kinds(): Iterable<ArrayKind>;
  /** What the arrays hold, where every value besides null and undefined is such an array of one kind, and there is one. */
  kindOf(value: Known): ArrayKind | undefined;
  /** What a read under some index can give. */
  elementOf(value: Known): Known;
  /** The length that each of the arrays has from the start and never falls below. */
  leastLength(value: Known): number;
  /** What the array holds that `node` makes, where it makes such an array and nothing else. */
  kindMadeAt(node: ts.Expression): ArrayKind | undefined;
  methodAt(call: ts.CallExpression): ArrayMethod | undefined;
  /** (#10758) Whether some code can tell two arrays that `node` makes from each other, by more than what they hold. */
  isCompared(node: ts.Expression): boolean;
}

const NO_ARRAYS: ReadonlySet<AbstractObject> = new Set();

/**
 * `isVector`: (#10028) the typed array that the expression makes has a form already (`dynamic/typed-array-vectors.ts`).
 * `isStruct`: (#10837) the object is an instance of a sealed constructor, as far as that is known.
 */
export function provenArrays(
  known: KnownTypes,
  isVector: (allocation: ts.NewExpression) => boolean,
  isStruct: (object: AbstractObject) => boolean = () => false,
): ProvenArrays {
  const { flow } = known;
  const isOrdinary = iteratesByIndex(flow);
  const makesArrays = copiesToArrays(flow);
  const methodAt = (call: ts.CallExpression): ArrayMethod | undefined => {
    const method = methodOf(call, known);
    // `iteratesByIndex` knows that no symbol, such as `Symbol.isConcatSpreadable`, changes what `concat` takes.
    if ((isCopying(method) && !makesArrays) || (method === "concat" && !isOrdinary)) return undefined;
    return method;
  };
  const copierAt = (node: ts.Node) => (api.isCallExpression(node) ? methodAt(node) : undefined);
  /** The literal, the `Array` or the call that makes the array, where one of these can stand for it. */
  const makerOf = ({ isIterable, isBuiltIn, isTypedArray, origin: { at } }: AbstractObject) => {
    if (!isIterable || isBuiltIn || typeof at === "string") return undefined;
    const isMaker = isTypedArray ? isNew(at) : isArrayMaker(at, known, isOrdinary) || isCopying(copierAt(at));
    return isMaker ? (at as ts.Expression) : undefined;
  };
  const madeAt = new Map<ts.Expression, AbstractObject[]>();
  const accepted = new Map<AbstractObject, ArrayKind>();
  const typedArrays = new NumberMemoryUses(known, isVector, isOrdinary);
  const printed = flow.conversions.printed();
  const kindAtFirst = (array: AbstractObject, at: ts.Expression): ArrayKind | undefined => {
    if (array.isHandedOut || array.enumerated || (printed.has(array) && !hasStart(array))) return undefined;
    if (isNew(at) && array.isTypedArray) {
      const elements = typedArrays.madeAt(at);
      return elements && { elements, form: "typed" };
    }
    const elements = kindHeldBy(array);
    return elements && { elements, form: "growing" };
  };
  for (const object of flow.objects()) {
    const at = makerOf(object);
    if (!at || !isOnly(known.expression(at), object)) continue;
    listUnder(madeAt, at, object);
    const kind = kindAtFirst(object, at);
    if (kind) accepted.set(object, kind);
  }
  const uses = new ArrayUses(known, isOrdinary, methodAt, typedArrays);
  if (accepted.size > 0) {
    for (const source of known.sources) uses.visit(source);
    uses.ofObjects(accepted);
  }
  /** Something else is done with the array, and so perhaps with what it holds. */
  const refuse = (array: AbstractObject): void => {
    if (accepted.delete(array)) objectsOf(array.held()).forEach(refuse);
  };
  if (uses.areAll || inheritsIndexes(flow)) accepted.clear();
  uses.others.forEach(refuse);
  for (const [array, kind] of accepted) if (kind.form === "typed" && typedArrays.needsProperties(array)) refuse(array);
  /** Whether the array itself can get a hole. An element that is undefined is none. */
  const canHaveHoles = (array: AbstractObject): boolean =>
    uses.shortened.has(array) ||
    array.iterated.types.has("undefined") ||
    hasOmission(array) ||
    hasOnlyLength(array.origin.at, known);
  const holed = withHoles([...accepted.keys()].filter(canHaveHoles), uses.copies, madeAt);
  const isHoled = (value: Known): boolean => objectsOf(value).some((array) => holed.has(array));
  // The console shows which of the two an element is, and so does the length of an array that gets shorter in between.
  const tellsHoles = (array: AbstractObject): boolean => printed.has(array) || uses.shortened.has(array);
  const mayLack = (value: Known): boolean => objectsOf(value).some((array) => array.indexed().types.has("undefined"));
  const refuseHoled = (values: readonly Known[], tells = (_: AbstractObject): boolean => true): void => {
    for (const on of values) if (isHoled(on) && objectsOf(on).some(tells)) objectsOf(on).forEach(refuse);
  };
  // Methods that visit the elements pass a hole over, and nothing tells one from undefined here.
  refuseHoled(uses.skipped);
  refuseHoled(uses.sorted, tellsHoles);
  refuseHoled(uses.moved, (array) => printed.has(array));
  const setAll = (arrays: readonly AbstractObject[], kind: ArrayKind | undefined): void => {
    for (const array of arrays) {
      if (kind) accepted.set(array, kind);
      else refuse(array);
    }
  };
  for (const [array, { form, elements }] of accepted) {
    if (form !== "growing") continue;
    const isUnchanged = isPlainLiteral(array.origin.at) && !uses.changed.has(array);
    if (isUnchanged && !(printed.has(array) && hasOmission(array)))
      accepted.set(array, { elements: fixedElementsOf(array, elements), form: "fixed" });
    else setAll([array], kindOfAll([array], accepted, NO_ARRAYS, printed));
  }
  const kindOf = ({ types, open }: Known): ArrayKind | undefined => {
    const present = [...types].filter((type) => !isNullish(type));
    const [kind, ...others] = present.map((type) => (typeof type === "string" ? undefined : accepted.get(type)));
    return !open && others.every((other) => other && kind && isSameArrayKind(kind, other)) ? kind : undefined;
  };
  /** (#9872) Arrays that never get an element. The first others that they meet say what kind they are of. */
  const undecided = new Set([...accepted.keys()].filter((array) => array.indexed().types.size === 0));
  // The code of one place makes one kind of array, and an access finds one kind.
  for (let isSettled = false; !isSettled; ) {
    isSettled = true;
    const agree = (value: Known): void => {
      const arrays = objectsOf(value).filter((object) => accepted.has(object));
      if (arrays.length === 0 || kindOf(value)) return;
      isSettled = false;
      const isOnlyArrays =
        !value.open && [...value.types].every((type) => isNullish(type) || arrays.includes(type as AbstractObject));
      const kind = isOnlyArrays ? kindOfAll(arrays, accepted, undecided, printed) : undefined;
      if (arrays.some((array) => !undecided.has(array))) arrays.forEach((array) => undecided.delete(array));
      setAll(arrays, kind);
    };
    for (const objects of madeAt.values()) agree({ types: new Set(objects) });
    uses.receivers.forEach(agree);
    if (!isSettled) continue;
    const { size } = accepted;
    for (const { node, taken } of uses.copies) if (!kindOf(taken)) madeAt.get(node)?.forEach(refuse);
    // The other way round, because one refused copy refuses those before it.
    for (const { node, taken } of [...uses.copies].reverse())
      if (!kindOf(known.expression(node)) && needsProvenCopy(node, copierAt(node), mayLack(taken)))
        objectsOf(taken).forEach(refuse);
    for (const pair of typedArrays.copies)
      if (!pair.every((array) => kindOf(array)?.form === "typed")) pair.flatMap(objectsOf).forEach(refuse);
    for (const [made, list] of typedArrays.lists) if (!kindOf(made)) objectsOf(list).forEach(refuse);
    isSettled = accepted.size === size;
  }
  const leastLengthOf = (array: AbstractObject): number => {
    const { at } = array.origin;
    return isPlainLiteral(at) && !uses.shortened.has(array) ? at.elements.length : 0;
  };
  return {
    exist: accepted.size > 0,
    kinds: () => accepted.values(),
    haveReferences: [...accepted.values()].some((kind) => holdsInstances(kind.elements)),
    isOnlyMemory: onlyMemory(),
    kindOf,
    elementOf: (value) => join(UNDEFINED, ...objectsOf(value).map((array) => array.indexed())),
    leastLength: (value) => Math.min(...objectsOf(value).map(leastLengthOf)),
    kindMadeAt: (node) => (madeAt.has(node) ? kindOf(known.expression(node)) : undefined),
    methodAt,
    isCompared: (node) => uses.isCompared(node),
  };

  function onlyMemory(): ProvenArrays["isOnlyMemory"] {
    const asked = new Set([...typedArrays.asked, ...printed]);
    const places = [...uses.receivers, ...typedArrays.copies.map((pair) => join(...pair))].map(objectsOf);
    // An ordinary array makes ordinary ones of all that share a place with it.
    for (let size = -1; size !== asked.size; ) {
      size = asked.size;
      for (const arrays of places)
        if (arrays.some((array) => asked.has(array))) arrays.forEach((each) => asked.add(each));
    }
    const isAny = [...accepted].some(([array, { form }]) => form === "typed" && !asked.has(array));
    return isAny ? (value) => objectsOf(value).every((array) => !asked.has(array)) : undefined;
  }

  function isOnly({ types, open }: Known, object: AbstractObject): boolean {
    return !open && types.has(object) && [...types].every((type) => typeof type !== "string");
  }

  function fixedElementsOf(array: AbstractObject, elements: ElementKind): ElementKind {
    if (isPacked(array)) return "int32";
    return elements === "int32" ? "number" : elements;
  }

  function kindHeldBy(array: AbstractObject): ElementKind | undefined {
    const { types, open } = array.indexed();
    if (open) return undefined;
    const present = [...types].filter((type) => type !== "undefined");
    if (present.length === 0) return "value";
    const others = present.filter((type) => type !== "null");
    if (others.length > 0 && others.every((type) => typeof type !== "string" && isStruct(type)))
      return others.length < present.length ? "instance-or-null" : "instance";
    if (!present.every(isNumber)) return "value";
    return present.every(isWhole) ? "int32" : "number";
  }
}
