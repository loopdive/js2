// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10795) The functions whose function object never runs, because every call of them is a direct one
 * (`sealed-invocations.ts`). The entry of such an object needs no code, and so hands no unknown value to the body: a
 * number that every call gives as an integer can then go there as one.
 */
import type { ts } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isInside } from "../analysis/loop-shape.js";
import { functionAround } from "./general-uses.js";
import type { CodeFacts } from "./sealed-callables.js";
import type { SealedFacts, SealedView } from "./sealed-facts.js";

/** What runs code of the program directly. */
type Running = Pick<SealedView, "calls" | "constructions">;

/**
 * Tells whether nothing runs the function object of a function; `all` is what holds over all runs of the code. (#9504) The
 * calls in a body that `replacesBody` stand for others, which another source language has in its place and no analysis sees.
 */
export function idleObjects(
  { flow }: KnownTypes,
  all: Running,
  bodies: SealedFacts["bodies"],
  replacesBody: CodeFacts["replacesBody"],
): SealedFacts["hasIdleObject"] {
  const ofContexts = [...bodies].filter(([{ context }]) => context !== undefined);
  const viewsOf = (at: ts.Node): Running[] => [
    all,
    ...ofContexts.flatMap(([{ fn }, view]) => (isInside(at, fn) ? [view] : [])),
  ];
  const isSeen = (at: ts.Node): boolean => {
    const around = functionAround(at);
    return !around || !replacesBody(around);
  };
  return (fn) => {
    const isKept = (): boolean => {
      const object = flow.madeAt(fn, "function");
      return object !== undefined && !flow.outside.has(object);
    };
    /** Only a body has its own `this` and arguments at hand to hand on; in the function object the call is no direct one. */
    const isDirect = (at: ts.Node, { calls, constructions }: Running): boolean => {
      const constructor = constructions.get(at)?.callable;
      if (constructor !== "none" && constructor?.fn === fn) return true;
      const { targets, args, self } = calls.get(at as ts.CallExpression) ?? {};
      return args !== "own" && self !== "own" && targets?.some(({ callable }) => callable.fn === fn) === true;
    };
    const callers = [...flow.functions.callersOf(fn)];
    return (
      callers.length > 0 &&
      flow.contexts.each(fn, isKept).every(Boolean) &&
      callers.every((at) => isSeen(at) && viewsOf(at).every((view) => isDirect(at, view)))
    );
  };
}
