// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Which arrays are only used as such: made by a literal or by `Array`, read and written under a number, asked
// for or given their `length`, changed by the methods below, and otherwise handed from one place of the file to another.
// Nothing can tell such an array from its elements and its length. It may have holes: a read then finds undefined,
// because no index is found on its prototypes. (#9151) The elements are numbers, or any values whose types are known.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { type ArrayMethod, ArrayUses, isNumberOrHole, methodOf, onlyBuiltIn } from "./array-uses.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, isNumber, join, type Known, objectsOf, UNDEFINED } from "./known.js";
import { isOnlyInt32 } from "./numbers.js";
import type { AbstractObject } from "./objects.js";
import { keepsHolesApart } from "./printing.js";

/** `number`: the elements are numbers, and undefined. (#9480) `int32`: they are nothing else, in a fixed array. */
export type ElementKind = "int32" | "number" | "value";

/**
 * (#9480) `fixed`: a literal without holes makes the array, and nothing changes it after that. (#9664) `dense`: the
 * console prints it, which tells undefined from a hole, and undefined is stored in it.
 */
export type ArrayKind =
  | { readonly form: "fixed"; readonly elements: ElementKind }
  | { readonly form: "growing" | "dense"; readonly elements: Exclude<ElementKind, "int32"> };

export interface ProvenArrays {
  /** Whether the file makes such an array. */
  readonly exist: boolean;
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

export function provenArrays(known: KnownTypes): ProvenArrays {
  const { flow } = known;
  /** The arrays that a literal or `Array` makes. The other methods of the language make arrays at a call too. */
  const isMaker = (node: ts.Node | string): node is ts.Expression => {
    if (typeof node === "string") return false;
    if (api.isArrayLiteralExpression(node)) return !node.elements.some(api.isSpreadElement);
    if (!api.isNewExpression(node) && !api.isCallExpression(node)) return false;
    // One argument is the length, or the element undefined; several are the elements.
    const args = node.arguments ?? [];
    return args.length <= 1 && args.every(isLength) && onlyBuiltIn(known.expression(node.expression)) === "Array";
  };
  function isLength(argument: ts.Expression): boolean {
    const { types, open } = known.expression(argument);
    return !open && !api.isSpreadElement(argument) && [...types].every(isNumberOrHole);
  }
  const madeAt = new Map<ts.Node, AbstractObject[]>();
  const accepted = new Map<AbstractObject, ArrayKind>();
  const printed = flow.conversions.printed();
  const showsUndefined = (array: AbstractObject): boolean => printed.has(array) && !keepsHolesApart(array);
  for (const object of flow.objects()) {
    const { at } = object.origin;
    if (!object.isIterable || object.isBuiltIn || !isMaker(at) || !isOnly(known.expression(at), object)) continue;
    madeAt.set(at, [...(madeAt.get(at) ?? []), object]);
    const elements = kindHeldBy(object);
    if (elements) accepted.set(object, { elements, form: "growing" });
  }
  const uses = new ArrayUses(known);
  const methodAt = (call: ts.CallExpression): ArrayMethod | undefined => methodOf(call, known);
  if (accepted.size > 0) {
    for (const source of known.sources) uses.visit(source);
    uses.ofObjects(accepted);
  }
  /** Something else is done with the array, and so perhaps with what it holds. */
  const refuse = (array: AbstractObject): void => {
    if (accepted.delete(array)) objectsOf(array.held()).forEach(refuse);
  };
  if (uses.areAll || inheritsIndexes()) accepted.clear();
  uses.others.forEach(refuse);
  /** What can stand for all of the `arrays`. */
  const commonKind = (arrays: readonly AbstractObject[]): ArrayKind | undefined => {
    const kinds = arrays.map((array) => accepted.get(array)!);
    const elements = commonElements(kinds);
    if (!elements) return undefined;
    if (kinds.every(({ form }) => form === "fixed")) return { elements, form: "fixed" };
    const isDense = kinds.some(({ form }) => form === "dense") || arrays.some(showsUndefined);
    if (isDense && arrays.some(hasOmission)) return undefined;
    return { elements: elements === "int32" ? "number" : elements, form: isDense ? "dense" : "growing" };
  };
  const unite = (arrays: readonly AbstractObject[], canUnite = true): void => {
    const kind = canUnite ? commonKind(arrays) : undefined;
    for (const array of arrays) {
      if (kind) accepted.set(array, kind);
      else refuse(array);
    }
  };
  for (const [array, { elements }] of accepted) {
    const isUnchanged = api.isArrayLiteralExpression(array.origin.at as ts.Node) && !uses.changed.has(array);
    if (isUnchanged && !(printed.has(array) && hasOmission(array)))
      accepted.set(array, { elements: isPacked(array) ? "int32" : elements, form: "fixed" });
    else unite([array]);
  }
  const kindOf = ({ types, open }: Known): ArrayKind | undefined => {
    const present = [...types].filter((type) => !isNullish(type));
    const [kind, ...others] = present.map((type) => (typeof type === "string" ? undefined : accepted.get(type)));
    return !open && others.every((other) => other && kind && isSameArrayKind(kind, other)) ? kind : undefined;
  };
  // The code of one place makes one kind of array, and an access finds one kind.
  for (let isSettled = false; !isSettled; ) {
    isSettled = true;
    const agree = (value: Known): void => {
      const arrays = objectsOf(value).filter((object) => accepted.has(object));
      if (arrays.length === 0 || kindOf(value)) return;
      isSettled = false;
      const isOnlyArrays =
        !value.open && [...value.types].every((type) => isNullish(type) || arrays.includes(type as AbstractObject));
      unite(arrays, isOnlyArrays);
    };
    for (const objects of madeAt.values()) agree({ types: new Set(objects) });
    uses.receivers.forEach(agree);
  }
  const leastLengthOf = (array: AbstractObject): number => {
    const { at } = array.origin;
    const isLiteral = typeof at !== "string" && api.isArrayLiteralExpression(at);
    return isLiteral && !uses.shortened.has(array) ? at.elements.length : 0;
  };
  return {
    exist: accepted.size > 0,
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
    if (array.isHandedOut || array.enumerated) return undefined;
    const { types, open } = array.indexed();
    if (open) return undefined;
    return [...types].some(isNumber) && [...types].every(isNumberOrHole) ? "number" : "value";
  }

  function inheritsIndexes(): boolean {
    return objectsOf(flow.builtIns.prototype("Array")).some((above) =>
      [...above.chain()].some((each) => {
        const { types, open } = each.indexed();
        const isKey = (name: string): boolean =>
          String(Number(name)) === name || name === "undefined" || name === "null";
        return (
          types.size > 0 || open !== undefined || each.isFixed("0") || !each.names()?.every((name) => !isKey(name))
        );
      }),
    );
  }
}

export const isSameArrayKind = (one: ArrayKind, other: ArrayKind): boolean =>
  one.elements === other.elements && one.form === other.form;

/** What the elements of all the kinds have in common. */
function commonElements(kinds: readonly ArrayKind[]): ElementKind | undefined {
  const [first, ...others] = new Set(kinds.map(({ elements }) => elements));
  if (others.length === 0) return first;
  return first === "value" || others.includes("value") ? undefined : "number";
}

/** Whether a literal with a hole, as `[1, , 3]`, makes the array. */
const hasOmission = ({ origin: { at } }: AbstractObject): boolean =>
  typeof at !== "string" && api.isArrayLiteralExpression(at) && at.elements.some(api.isOmittedExpression);

/** Whether every element of the literal's array is there, and an int32. */
const isPacked = (array: AbstractObject): boolean => !hasOmission(array) && isOnlyInt32(array.indexed());
