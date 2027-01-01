// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) The forms of the proven arrays (`proven-arrays.ts`), and which of them can stand for several arrays at once.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import type { NumberBufferElement } from "../../core/number-buffers.js";
import { isOnlyInt32 } from "./numbers.js";
import type { AbstractObject } from "./objects.js";

/**
 * `number`: the elements are numbers, and undefined. `int32`: (#9480) in a fixed array they are nothing else. (#10720) In a
 * growing one most of them are, by the operations that give them, and the others have a place of their own. (#10837)
 * `instance`: they are structs of sealed constructors, and undefined. `instance-or-null`: and null.
 */
export type ElementKind = "int32" | "number" | "instance" | "instance-or-null" | "value";

export const holdsInstances = (elements: ArrayKind["elements"]): boolean =>
  elements === "instance" || elements === "instance-or-null";

/**
 * (#9480) `fixed`: a literal without holes makes the array, and nothing changes it after that. (#9664) `dense`: the
 * console prints it, which tells undefined from a hole, and undefined is stored in it.
 */
export type ListKind =
  | { readonly form: "fixed" | "growing"; readonly elements: ElementKind }
  | { readonly form: "dense"; readonly elements: Exclude<ElementKind, "int32"> };

/**
 * (#10028) `typed`: a typed array, whose length never changes. (#10800) `mixed`: one place holds typed arrays of several
 * element types. All of them keep their numbers as a `Float64Array` does, and say what they are.
 */
export type ArrayKind = ListKind | { readonly form: "typed"; readonly elements: NumberBufferElement | "mixed" };

export const isSameArrayKind = (one: ArrayKind, other: ArrayKind): boolean =>
  one.elements === other.elements && one.form === other.form;

export const isNew = (at: ts.Node | string): at is ts.NewExpression =>
  typeof at !== "string" && api.isNewExpression(at);

/** A literal that shows how many elements it has. */
export const isPlainLiteral = (at: ts.Node | string): at is ts.ArrayLiteralExpression =>
  typeof at !== "string" && api.isArrayLiteralExpression(at) && !at.elements.some(api.isSpreadElement);

/** Whether a literal with a hole, as `[1, , 3]`, makes the array. */
export const hasOmission = ({ origin: { at } }: AbstractObject): boolean =>
  typeof at !== "string" && api.isArrayLiteralExpression(at) && at.elements.some(api.isOmittedExpression);

/** Whether every element of the literal's array is there, and an int32. */
export const isPacked = (array: AbstractObject): boolean => !hasOmission(array) && isOnlyInt32(array.indexed());

/**
 * (#9664) Whether the code that makes the array tells its elements from holes: no copy does, which takes both for one of
 * them, nor does `Array.from`.
 */
export const hasStart = ({ origin: { at } }: AbstractObject): boolean => isPlainLiteral(at) || isNew(at);

/** Whether undefined that is stored in the array would be printed as a hole. */
function mixesHoles(array: AbstractObject): boolean {
  const { types, open } = array.storedElements();
  return open !== undefined || types.has("undefined");
}

/** Such an array can be a whole file, which would take eight times its memory. */
const isBytes = (name: string): boolean => name === "Int8Array" || name === "Uint8Array";

/**
 * What can stand for all the `arrays`, of which some are still `undecided`. One of them that is `printed` can make it
 * `dense`, and then none may start with holes.
 */
export function kindOfAll(
  arrays: readonly AbstractObject[],
  kinds: ReadonlyMap<AbstractObject, ArrayKind>,
  undecided: ReadonlySet<AbstractObject>,
  printed: ReadonlySet<AbstractObject>,
): ArrayKind | undefined {
  const forms = new Set(arrays.map((array) => kinds.get(array)!.form));
  if (forms.has("typed"))
    return forms.size === 1 && !arrays.some(({ name }) => isBytes(name))
      ? { elements: "mixed", form: "typed" }
      : undefined;
  const isFixed = !forms.has("growing") && !forms.has("dense");
  const isDense = forms.has("dense") || (!isFixed && arrays.some((array) => printed.has(array) && mixesHoles(array)));
  if (isDense && arrays.some((array) => !hasStart(array) || hasOmission(array))) return undefined;
  const form = isFixed ? "fixed" : isDense ? "dense" : "growing";
  const decided = arrays.filter((array) => !undecided.has(array));
  const held = new Set(decided.map((array) => kinds.get(array)!.elements));
  if (held.size === 0) return { elements: "value", form };
  const widest = (["value", "instance-or-null", "instance"] as const).find((elements) => held.has(elements));
  if (widest) return held.has("int32") || held.has("number") ? undefined : { elements: widest, form };
  return held.has("int32") && held.size === 1 && form !== "dense"
    ? { elements: "int32", form }
    : { elements: "number", form };
}
