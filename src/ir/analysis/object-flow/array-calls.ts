// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115, #9979) Which calls run a method of `array-methods.ts` with arguments that an array of `proven-arrays.ts` answers.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { type ArrayMethod, arrayMethodAt, isSearching, isVisiting, mostArguments } from "./array-methods.js";
import { areFunctions } from "./array-uses.js";
import { onlyBuiltIn } from "./only-built-in.js";
import type { KnownTypes } from "./known-types.js";
import { isNumber, isPrimitive, isText, objectsOf, type Type } from "./known.js";

type Arguments = readonly ts.Expression[];

/** The method that the call runs on its receiver, where it can be nothing but one of `array-methods.ts`. */
export function methodOf(call: ts.CallExpression, known: KnownTypes): ArrayMethod | undefined {
  const { expression: callee, arguments: args } = call;
  if (!api.isPropertyAccessExpression(callee) || api.isOptionalChain(callee) || call.questionDotToken) return undefined;
  if (args.some(api.isSpreadElement)) return undefined;
  const method = arrayMethodAt(onlyBuiltIn(known.expression(callee)));
  return method && isAnswered(method, callee.expression, args, known) ? method : undefined;
}

function isAnswered(method: ArrayMethod, array: ts.Expression, args: Arguments, known: KnownTypes): boolean {
  if (isVisiting(method)) return args.length <= mostArguments(method) && isOwnCallback(args, known);
  if (isSearching(method)) return args.length > 0 && areBounds(args.slice(1), 1, known);
  if (method === "sort")
    return args.length > 0 ? args.length === 1 && isOwnCallback(args, known) : holdsTexts(array, known);
  if (method === "reverse") return args.length === 0;
  if (method === "fill") return args.length > 0 && areBounds(args.slice(1), 2, known);
  if (method === "slice") return areBounds(args, 2, known);
  if (method === "join") return args.length <= 1 && areOnly(args, isSeparator, known) && holdsTexts(array, known);
  // An array gives its elements, and any other object might do so too (`Symbol.isConcatSpreadable`).
  if (method === "concat")
    return args.every((each) => areOnly([each], isPrimitive, known) || areOnly([each], isObject, known));
  return true;
}

/** (#9848) Whether the call hands one function of the program over, whose own uses show what it does with the array. */
function isOwnCallback([callback]: Arguments, known: KnownTypes): boolean {
  if (callback === undefined) return false;
  const value = known.expression(callback);
  return areFunctions(value) && objectsOf(value).every(({ isBuiltIn }) => !isBuiltIn);
}

/** (#9888) Whether the arguments are where a part starts and ends. */
const areBounds = (args: Arguments, most: number, known: KnownTypes): boolean =>
  args.length <= most && areOnly(args, isNumber, known);

/** Whether the elements become text without code of the program. */
const holdsTexts = (array: ts.Expression, known: KnownTypes): boolean =>
  objectsOf(known.expression(array)).every((object) => {
    const { types, open } = object.indexed();
    return !open && [...types].every((type) => isPrimitive(type) && type !== "symbol");
  });

const areOnly = (args: Arguments, isSuch: (type: Type) => boolean, known: KnownTypes): boolean =>
  args.every((argument) => {
    const { types, open } = known.expression(argument);
    return !open && [...types].every(isSuch);
  });

const isObject = (type: Type): boolean => !isPrimitive(type);
const isSeparator = (type: Type): boolean => isText(type) || type === "undefined";
