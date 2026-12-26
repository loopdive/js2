// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Which arrays are only used as such: made by the code of `array-makers.ts`, read and written under a number, asked
// for or given their `length`, changed by the methods below, and otherwise handed from one place of the file to another.
// Nothing can tell such an array from its elements and its length. It may have holes: a read then finds undefined,
// because no index is found on its prototypes. (#9151) The elements are numbers, or any values whose types are known.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isArrayMaker } from "./array-makers.js";
import { type ArrayMethod, ArrayUses, isNumberOrHole, methodOf } from "./array-uses.js";
import type { KnownTypes } from "./known-types.js";
import { isNullish, isNumber, join, type Known, objectsOf, UNDEFINED } from "./known.js";
import { isOnlyInt32 } from "./numbers.js";
import { type AbstractObject, SYMBOL } from "./objects.js";

/** `number`: the elements are numbers, and undefined. (#9480) `int32`: they are nothing else, in a fixed array. */
export type ElementKind = "int32" | "number" | "value";

/** (#9480) `fixed`: a literal makes the array, and nothing changes it after that. */
export type ArrayKind =
  | { readonly form: "fixed"; readonly elements: ElementKind }
  | { readonly form: "growing"; readonly elements: Exclude<ElementKind, "int32"> };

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
  const isOrdinary = iteratesByIndex();
  const methodAt = (call: ts.CallExpression): ArrayMethod | undefined => {
    const method = methodOf(call, known);
    return method === "map" && !mapsToArrays() ? undefined : method;
  };
  /** The arrays that a literal, `Array` or a call makes that an array of these can stand for. */
  const isMaker = (at: ts.Node | string): at is ts.Expression =>
    isArrayMaker(at, known, isOrdinary) ||
    (typeof at !== "string" && api.isCallExpression(at) && methodAt(at) === "map");
  const madeAt = new Map<ts.Node, AbstractObject[]>();
  const accepted = new Map<AbstractObject, ArrayKind>();
  for (const object of flow.objects()) {
    const { at } = object.origin;
    if (!object.isIterable || object.isBuiltIn || !isMaker(at) || !isOnly(known.expression(at), object)) continue;
    madeAt.set(at, [...(madeAt.get(at) ?? []), object]);
    const elements = kindHeldBy(object);
    if (elements) accepted.set(object, { elements, form: "growing" });
  }
  const uses = new ArrayUses(known, isOrdinary, methodAt);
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
  // `map` passes a hole over, and nothing tells one from undefined here.
  const mayLack = (array: AbstractObject): boolean =>
    uses.shortened.has(array) || array.indexed().types.has("undefined");
  const mapped = uses.mapped.map((call) => ({ call, on: known.expression(receiverOf(call)) }));
  for (const { on } of mapped) if (objectsOf(on).some(mayLack)) objectsOf(on).forEach(refuse);
  for (const [array, { elements }] of accepted)
    if (api.isArrayLiteralExpression(array.origin.at as ts.Node) && !uses.changed.has(array))
      accepted.set(array, { elements: isPacked(array) ? "int32" : elements, form: "fixed" });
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
      const kind = isOnlyArrays ? commonKind(arrays.map((array) => accepted.get(array)!)) : undefined;
      for (const array of arrays) {
        if (kind) accepted.set(array, kind);
        else refuse(array);
      }
    };
    // What maps another array makes another one.
    for (const { call, on } of mapped)
      for (const made of kindOf(on) ? [] : (madeAt.get(call) ?? [])) {
        isSettled &&= !accepted.has(made);
        refuse(made);
      }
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

  /**
   * Whether the file leaves the iteration of arrays as it is, which reads one index after the other. An object that the
   * analysis does not know can be a prototype of an array or of its iterator, as that of `JSON.parse("[1]")` is.
   */
  function iteratesByIndex(): boolean {
    const { builtIns } = flow;
    return (
      isPlain(builtIns.prototype("Array"), [SYMBOL]) && isPlain(builtIns.prototype("%Iterator%"), ["next", "return"])
    );
  }

  /** Whether what `map` makes is an array of the language: no constructor of the file takes the place of `Array`. */
  function mapsToArrays(): boolean {
    const { builtIns } = flow;
    return isPlain(builtIns.prototype("Array"), ["constructor"]) && isPlain(builtIns.global("Array")!, [SYMBOL]);
  }

  /** Whether the file leaves alone what stands under the `keys` in the object and in those it inherits from. */
  function isPlain(object: Known, keys: readonly string[]): boolean {
    return objectsOf(join(object, flow.outside.anyObject))
      .flatMap((each) => [...each.chain()])
      .every((each) => each.names()?.every((name) => !keys.includes(name)) && !keys.some((key) => each.isRemoved(key)));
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

const receiverOf = ({ expression }: ts.CallExpression): ts.Expression =>
  (expression as ts.PropertyAccessExpression).expression;

export const isSameArrayKind = (one: ArrayKind, other: ArrayKind): boolean =>
  one.elements === other.elements && one.form === other.form;

/** What can stand for arrays of all the kinds. */
function commonKind(kinds: readonly ArrayKind[]): ArrayKind | undefined {
  const form = kinds.some((kind) => kind.form === "growing") ? "growing" : "fixed";
  const held = new Set(kinds.map(({ elements }) => elements));
  if (held.has("value")) return held.size === 1 ? { elements: "value", form } : undefined;
  return form === "fixed" && held.size === 1 ? kinds[0] : { elements: "number", form };
}

/** Whether every element of the literal's array is there, and an int32. */
const isPacked = (array: AbstractObject): boolean =>
  !(array.origin.at as ts.ArrayLiteralExpression).elements.some(api.isOmittedExpression) &&
  isOnlyInt32(array.indexed());
