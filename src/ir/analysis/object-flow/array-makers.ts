// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115, #9848) The code that makes an array of `proven-arrays.ts`: a literal, `Array`, and `Array.from` with a
// length. `map` on another such array is one of its uses (`array-uses.ts`).
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { areFunctions, isNumberOrHole, onlyBuiltIn } from "./array-uses.js";
import type { KnownTypes } from "./known-types.js";
import { isNumber, type Known, type Type } from "./known.js";

/** (#9848) `Array.from({ length }, element)`. */
export interface CountedArray {
  readonly length: ts.Expression;
  readonly element: ts.Expression | undefined;
}

/** What `node` spells of such a call. Whether it calls that function, the types say. */
export function countedArray(node: ts.Node): CountedArray | undefined {
  if (!api.isCallExpression(node) || !api.isPropertyAccessExpression(node.expression)) return undefined;
  if (api.isOptionalChain(node) || node.expression.name.text !== "from") return undefined;
  const [list, element, ...others] = node.arguments;
  if (!list || others.length > 0 || node.arguments.some(api.isSpreadElement)) return undefined;
  const literal = skipOuterExpressions(list);
  if (!api.isObjectLiteralExpression(literal) || literal.properties.length !== 1) return undefined;
  const [property] = literal.properties;
  if (!api.isPropertyAssignment(property!) || !api.isIdentifier(property.name)) return undefined;
  return property.name.text === "length" ? { length: property.initializer, element } : undefined;
}

/** Whether the expression makes a new array of the language, whose elements nothing else can have changed. */
export function isArrayMaker(
  node: ts.Node | string,
  known: KnownTypes,
  iteratesByIndex: boolean,
): node is ts.Expression {
  if (typeof node === "string") return false;
  if (api.isArrayLiteralExpression(node)) return !node.elements.some(api.isSpreadElement);
  const counted = countedArray(node);
  if (counted) return iteratesByIndex && makesCounted(node as ts.CallExpression, counted, known);
  if (!api.isNewExpression(node) && !api.isCallExpression(node)) return false;
  // One argument is the length, or the element undefined; several are the elements.
  const args = node.arguments ?? [];
  const isLength = (argument: ts.Expression): boolean =>
    !api.isSpreadElement(argument) && holdsOnly(known.expression(argument), isNumberOrHole);
  return args.length <= 1 && args.every(isLength) && onlyBuiltIn(known.expression(node.expression)) === "Array";
}

function makesCounted(
  { expression }: ts.CallExpression,
  { length, element }: CountedArray,
  known: KnownTypes,
): boolean {
  const { expression: owner } = expression as ts.PropertyAccessExpression;
  return (
    onlyBuiltIn(known.expression(owner)) === "Array" &&
    onlyBuiltIn(known.expression(expression)) === "Array.from" &&
    holdsOnly(known.expression(length), isNumber) &&
    (!element || areFunctions(known.expression(element)))
  );
}

const holdsOnly = ({ types, open }: Known, isWanted: (type: Type) => boolean): boolean =>
  !open && [...types].every((type) => isWanted(type));
