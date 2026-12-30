// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Which arrays are only used as such: made by the code of `array-makers.ts` or by a
// method of another (`array-methods.ts`), read and written under a number, asked for or given their `length`, changed by the methods below, and
// otherwise handed from one place of the file to another. Nothing can tell such an array from its elements and its
// length. It may have holes: a read then finds undefined, because no index is found on its prototypes. (#9151) The
// elements are numbers, or any values whose types are known. (#10028) A typed array is one of these if it is only memory of
// numbers (`number-memory-uses.ts`).
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isArrayMaker } from "./array-makers.js";
import { inheritsIndexes, iteratesByIndex, copiesToArrays } from "./array-prototypes.js";
import { needsProvenCopy, withHoles } from "./array-copies.js";
import { type ArrayMethod, isCopying } from "./array-methods.js";
import { methodOf } from "./array-calls.js";
import { ArrayUses, isNumberOrHole } from "./array-uses.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, isNumber, join, type Known, objectsOf, UNDEFINED } from "./known.js";
import { isOnlyInt32 } from "./numbers.js";
import type { AbstractObject } from "./objects.js";
import type { NumberBufferElement } from "../../core/number-buffers.js";
import { NumberMemoryUses } from "./number-memory-uses.js";

/** `number`: the elements are numbers, and undefined. (#9480) `int32`: they are nothing else, in a fixed array. */
export type ElementKind = "int32" | "number" | "value";

/** (#9480) `fixed`: a literal makes the array, and nothing changes it after that. */
export type ListKind =
  | { readonly form: "fixed"; readonly elements: ElementKind }
  | { readonly form: "growing"; readonly elements: Exclude<ElementKind, "int32"> };

/** (#10028) `typed`: a typed array, whose length never changes. */
export type ArrayKind = ListKind | { readonly form: "typed"; readonly elements: NumberBufferElement };

export interface ProvenArrays {
  /** Whether the file makes such an array. */
  readonly exist: boolean;
  /** Whether any typed array remains proven after all uses agree. */
  readonly hasTypedMemory: boolean;
  /** Fixed arrays have their own carriers instead of the common struct header. */
  fixedElements(): ReadonlySet<ElementKind>;
  /** What the arrays hold, where every value besides null and undefined is such an array of one kind, and there is one. */
  kindOf(value: Known): ArrayKind | undefined;
  /** What a read under some index can give. */
  elementOf(value: Known): Known;
  /** The length that each of the arrays has from the start and never falls below. */
  leastLength(value: Known): number;
  /** What the array holds that `node` makes, where it makes such an array and nothing else. */
  kindMadeAt(node: ts.Expression): ArrayKind | undefined;
  methodAt(call: ts.CallExpression): ArrayMethod | undefined;
}

/** `isVector`: (#10028) the typed array that the expression makes has a form already (`dynamic/typed-array-vectors.ts`). */
export function provenArrays(known: KnownTypes, isVector: (allocation: ts.NewExpression) => boolean): ProvenArrays {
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
  /** Whether it is a literal, an `Array` or a call that makes an array that one of these can stand for. */
  const isMaker = (at: ts.Node | string): at is ts.Expression =>
    isArrayMaker(at, known, isOrdinary) ||
    (typeof at !== "string" && api.isCallExpression(at) && isCopying(methodAt(at)));
  const makerOf = ({ isIterable, isBuiltIn, isTypedArray, origin }: AbstractObject): ts.Expression | undefined => {
    const { at } = origin;
    if (!isIterable || isBuiltIn) return undefined;
    if (isTypedArray) return isNew(at) ? at : undefined;
    return isMaker(at) ? at : undefined;
  };
  const madeAt = new Map<ts.Expression, AbstractObject[]>();
  const accepted = new Map<AbstractObject, ArrayKind>();
  const typedArrays = new NumberMemoryUses(known, isVector);
  const kindAtFirst = (array: AbstractObject, at: ts.Expression): ArrayKind | undefined => {
    if (array.isHandedOut || array.enumerated) return undefined;
    if (isNew(at) && array.isTypedArray) {
      const elements = typedArrays.madeAt(at, isOrdinary);
      return elements && { elements, form: "typed" };
    }
    const elements = kindHeldBy(array);
    return elements && { elements, form: "growing" };
  };
  for (const object of flow.objects()) {
    const at = makerOf(object);
    if (!at || !isOnly(known.expression(at), object)) continue;
    madeAt.set(at, [...(madeAt.get(at) ?? []), object]);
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
  // These methods pass a hole over, and nothing tells one from undefined here.
  const mayLack = (array: AbstractObject): boolean =>
    uses.shortened.has(array) || array.indexed().types.has("undefined");
  const lacking = withHoles([...accepted.keys()].filter(mayLack), uses.copies, madeAt);
  const isLacking = (value: Known): boolean => objectsOf(value).some((array) => lacking.has(array));
  for (const on of uses.skipped) if (isLacking(on)) objectsOf(on).forEach(refuse);
  for (const [array, kind] of accepted)
    if (kind.form === "growing" && isPlainLiteral(array.origin.at) && !uses.changed.has(array))
      accepted.set(array, { elements: isPacked(array) ? "int32" : kind.elements, form: "fixed" });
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
      const kind = isOnlyArrays ? commonKind(arrays, accepted, undecided) : undefined;
      if (arrays.some((array) => !undecided.has(array))) arrays.forEach((array) => undecided.delete(array));
      for (const array of arrays) {
        if (kind) accepted.set(array, kind);
        else refuse(array);
      }
    };
    for (const objects of madeAt.values()) agree({ types: new Set(objects) });
    uses.receivers.forEach(agree);
    if (!isSettled) continue;
    const { size } = accepted;
    for (const { node, taken } of uses.copies) if (!kindOf(taken)) madeAt.get(node)?.forEach(refuse);
    // The other way round, because one refused copy refuses those before it.
    for (const { node, taken } of [...uses.copies].reverse())
      if (!kindOf(known.expression(node)) && needsProvenCopy(node, copierAt(node), isLacking(taken)))
        objectsOf(taken).forEach(refuse);
    for (const pair of typedArrays.copies)
      if (!pair.every((array) => kindOf(array)?.form === "typed")) pair.flatMap(objectsOf).forEach(refuse);
    isSettled = accepted.size === size;
  }
  const leastLengthOf = (array: AbstractObject): number => {
    const { at } = array.origin;
    return isPlainLiteral(at) && !uses.shortened.has(array) ? at.elements.length : 0;
  };
  return {
    exist: accepted.size > 0,
    fixedElements() {
      const fixed = new Set<ElementKind>();
      for (const kind of accepted.values()) if (kind.form === "fixed") fixed.add(kind.elements);
      return fixed;
    },
    hasTypedMemory: [...accepted.values()].some((kind) => kind.form === "typed"),
    kindOf,
    elementOf: (value) => join(UNDEFINED, ...objectsOf(value).map((array) => array.indexed())),
    leastLength: (value) => Math.min(...objectsOf(value).map(leastLengthOf)),
    kindMadeAt: (node) => (madeAt.has(node) ? kindOf(known.expression(node)) : undefined),
    methodAt,
  };

  function isOnly({ types, open }: Known, object: AbstractObject): boolean {
    return !open && types.has(object) && [...types].every((type) => typeof type !== "string");
  }

  function kindHeldBy(array: AbstractObject): "number" | "value" | undefined {
    const { types, open } = array.indexed();
    if (open) return undefined;
    return [...types].some(isNumber) && [...types].every(isNumberOrHole) ? "number" : "value";
  }
}

/** A literal that shows how many elements it has. */
const isNew = (at: ts.Node | string): at is ts.NewExpression => typeof at !== "string" && api.isNewExpression(at);
const isPlainLiteral = (at: ts.Node | string): at is ts.ArrayLiteralExpression =>
  typeof at !== "string" && api.isArrayLiteralExpression(at) && !at.elements.some(api.isSpreadElement);

export const isSameArrayKind = (one: ArrayKind, other: ArrayKind): boolean =>
  one.elements === other.elements && one.form === other.form;

/** What can stand for all the `arrays`, of which some are still `undecided`. */
function commonKind(
  arrays: readonly AbstractObject[],
  kinds: ReadonlyMap<AbstractObject, ArrayKind>,
  undecided: ReadonlySet<AbstractObject>,
): ArrayKind | undefined {
  const forms = new Set(arrays.map((array) => kinds.get(array)!.form));
  if (forms.has("typed")) return undefined;
  const form = forms.has("growing") ? "growing" : "fixed";
  const decided = arrays.filter((array) => !undecided.has(array));
  const held = new Set(decided.map((array) => kinds.get(array)!.elements));
  if (held.size === 0) return { elements: "value", form };
  if (held.has("value")) return held.size === 1 ? { elements: "value", form } : undefined;
  return form === "fixed" && held.size === 1 ? kinds.get(decided[0]!) : { elements: "number", form };
}

/** Whether every element of the literal's array is there, and an int32. */
const isPacked = (array: AbstractObject): boolean =>
  !(array.origin.at as ts.ArrayLiteralExpression).elements.some(api.isOmittedExpression) &&
  isOnlyInt32(array.indexed());
