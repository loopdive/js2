// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115, #9944) The methods that the arrays of `proven-arrays.ts` answer.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { argumentsUsePlan } from "../ast-scope.js";
import { type Known, objectsOf } from "./known.js";

/** Those that call a function for the elements, and the most arguments that they get. */
const VISITING = {
  every: 1,
  filter: 1,
  find: 1,
  findIndex: 1,
  forEach: 1,
  map: 1,
  reduce: 2,
  some: 1,
} as const;
export type VisitingMethod = keyof typeof VISITING;

/** Those that make another array of the elements, and change nothing themselves. */
const COPYING: ReadonlySet<string> = new Set(["concat", "filter", "map", "slice"] satisfies ArrayMethod[]);

/** (#9979) Those that look for a value. */
const SEARCHING: ReadonlySet<string> = new Set(["includes", "indexOf"] satisfies ArrayMethod[]);
export type SearchingMethod = "includes" | "indexOf";

/** Those that change the array. */
const CHANGING: ReadonlySet<string> = new Set(["fill", "pop", "push", "reverse", "sort"] satisfies ArrayMethod[]);

export type ArrayMethod =
  | VisitingMethod
  | SearchingMethod
  | "concat"
  | "fill"
  | "join"
  | "pop"
  | "push"
  | "reverse"
  | "slice"
  | "sort";

export const isVisiting = (method: string | undefined): method is VisitingMethod =>
  method !== undefined && Object.hasOwn(VISITING, method);
export const isCopying = (method: string | undefined): boolean => method !== undefined && COPYING.has(method);
export const isSearching = (method: string | undefined): method is SearchingMethod =>
  method !== undefined && SEARCHING.has(method);
export const isChanging = (method: string | undefined): boolean => method !== undefined && CHANGING.has(method);

/** Whether a call with so many arguments hands a function over that gets elements. */
export const takesFunction = (method: ArrayMethod | undefined, { length }: ts.CallExpression["arguments"]): boolean =>
  isVisiting(method) || (method === "sort" && length > 0);

/** The most arguments that the method can get here. No `this` for the function is among them. */
export const mostArguments = (method: VisitingMethod): number => VISITING[method];

/** How many of the arguments that they get the functions can read at most. */
export const mostRead = (functions: Known): number =>
  Math.max(
    ...objectsOf(functions).map(({ origin: { at } }) => {
      if (typeof at === "string" || !api.isFunctionLike(at)) return Infinity;
      const { use, inArrow } = argumentsUsePlan(at);
      if (use !== "none" || inArrow) return Infinity;
      return at.parameters.some(({ dotDotDotToken }) => dotDotDotToken) ? Infinity : at.parameters.length;
    }),
  );

const PATH = /^Array\.prototype\.(\w+)$/;

/** The one of these methods that the built-in function at `path` is. */
export function arrayMethodAt(path: string | undefined): ArrayMethod | undefined {
  const name = path && PATH.exec(path)?.[1];
  const isKnown = [isVisiting, isCopying, isSearching, isChanging].some((has) => has(name)) || name === "join";
  return isKnown ? (name as ArrayMethod) : undefined;
}
