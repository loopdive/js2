// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program does with a value whose type only the run knows. For an `Any` it is the code of `any-code.ts`, for an
 * object of CPython an operation of its own (`objects/dynamic.ts`).
 */
import type { PythonBody, PythonValue } from "./body.js";
import { textConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import { nameOfType } from "./type-names.js";
import { ANY_MODULE, TEXTS_MODULE } from "./library.js";
import { runObject } from "./objects/dynamic.js";
import { shortInteger } from "./objects/integer-values.js";
import type { Node } from "./syntax.js";
import { OBJECT } from "./types.js";
import { adapted, isAny } from "./unions.js";

/** Do what the function `name` of `any-code.ts` does; undefined if it returns nothing. */
export function runAny(
  body: PythonBody,
  name: string,
  args: readonly PythonValue[],
  at: Node,
): PythonValue | undefined {
  if (args.some(isObject)) return runObject(body, name, args, at);
  // One function for a value that can be None and for one that cannot. An integer in an `Any` has the bound of `int`.
  const values = args.map((arg) => (isAny(arg.type) ? adapted(body, arg, body.module.any) : shortInteger(body, arg)));
  return body.callLibrary(ANY_MODULE, name, values, at);
}

/** The same for one that returns a value. */
export const askAny = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node): PythonValue =>
  runAny(body, name, args, at)!;

export const isObject = ({ type }: PythonValue): boolean => type === OBJECT;

/** Whether only the run knows the type of one of `values`: it is an `Any` or an object of CPython. */
export const hasAny = (...values: readonly PythonValue[]): boolean =>
  values.some((value) => isObject(value) || isAny(value.type));

/** The same outside of `any-code.ts`, whose code for this operation needs what the operation is by itself. */
export const hasAnyOutside = ({ module }: PythonBody, ...values: readonly PythonValue[]): boolean =>
  module.name !== ANY_MODULE && hasAny(...values);

/** The methods that only one of the types in an `Any` has. */
const DICT_METHODS: ReadonlySet<string> = new Set([
  "get",
  "items",
  "keys",
  "popitem",
  "setdefault",
  "update",
  "values",
]);
const LIST_METHODS: ReadonlySet<string> = new Set(["append", "extend", "insert", "remove", "reverse", "sort"]);
/** The methods that texts and lists have. */
const LISTS_HAVE: ReadonlySet<string> = new Set(["count", "index"]);

/** `value` as one of the type that has the method `name`; the code raises an exception for a value of another type. */
export function withMethod(body: PythonBody, value: PythonValue, name: string, at: Node): PythonValue {
  const isOfTexts = !LISTS_HAVE.has(name) && body.module.library(TEXTS_MODULE)!.offered(name);
  const ofType = DICT_METHODS.has(name)
    ? "_dict_with"
    : LIST_METHODS.has(name)
      ? "_list_with"
      : isOfTexts
        ? "_text_with"
        : undefined;
  if (!ofType) return refuse(`'${name}' of an Any needs a question for the type in front: if isinstance(…, dict)`, at);
  return askAny(body, ofType, [value, textConstant(body, name)], at);
}
