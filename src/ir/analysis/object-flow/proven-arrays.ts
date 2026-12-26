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
import type { AbstractObject } from "./objects.js";

/** `number`: the elements are numbers, and undefined. */
export type ElementKind = "number" | "value";

export interface ProvenArrays {
  /** Whether the file makes such an array. */
  readonly exist: boolean;
  /** What the arrays hold, where every value besides null and undefined is such an array of one kind, and there is one. */
  kindOf(value: Known): ElementKind | undefined;
  /** What a read under some index can give. */
  elementOf(value: Known): Known;
  /** The length that each of the arrays has from the start and never falls below. */
  leastLength(value: Known): number;
  /** What the array holds that `node` makes, where it makes such an array and nothing else. */
  kindMadeAt(node: ts.Expression): ElementKind | undefined;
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
  const accepted = new Map<AbstractObject, ElementKind>();
  for (const object of flow.objects()) {
    const { at } = object.origin;
    if (!object.isIterable || object.isBuiltIn || !isMaker(at) || !isOnly(known.expression(at), object)) continue;
    madeAt.set(at, [...(madeAt.get(at) ?? []), object]);
    const kind = kindHeldBy(object);
    if (kind) accepted.set(object, kind);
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
  const kindOf = ({ types, open }: Known): ElementKind | undefined => {
    const present = [...types].filter((type) => !isNullish(type));
    const [kind, ...others] = new Set(
      present.map((type) => (typeof type === "string" ? undefined : accepted.get(type))),
    );
    return open || others.length > 0 ? undefined : kind;
  };
  // The code of one place makes one kind of array, and an access finds one kind.
  for (let before = -1; before !== accepted.size; ) {
    before = accepted.size;
    const refuseMixed = (value: Known): void => {
      if (!kindOf(value)) objectsOf(value).forEach(refuse);
    };
    for (const objects of madeAt.values()) refuseMixed({ types: new Set(objects) });
    for (const receiver of uses.receivers) refuseMixed(receiver);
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

  function kindHeldBy(array: AbstractObject): ElementKind | undefined {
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
