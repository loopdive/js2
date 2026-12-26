// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9663) A process that builds a program again gets the functions of the last build back where they are equal: the same
// object, not an equal one. What is remembered by a function's object, such as its dominators or the answer of a stage,
// then holds for the new build as well, without a question of its own.

import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import type { IrFunction } from "../core/nodes.js";

/** By the place in the pipeline: the functions that the last build had there. */
const lastBuild = new Map<string, ReadonlyMap<IrFunction["unitId"], IrFunction>>();

const numbers = new Float64Array(2);
const words = new BigUint64Array(numbers.buffer);

/** For two numbers that are both NaN: the bits tell a missing value from a number. */
function sameBits(one: number, other: number): boolean {
  numbers[0] = one;
  numbers[1] = other;
  return words[0] === words[1];
}

/** Whether two values of the IR say the same. What is not plain data is equal only to itself. */
export function isSame(one: unknown, other: unknown): boolean {
  if (one === other && one !== 0) return true;
  if (typeof one === "number" && typeof other === "number") return sameBits(one, other);
  if (typeof one !== "object" || typeof other !== "object" || one === null || other === null) return false;
  if (Array.isArray(one))
    return Array.isArray(other) && one.length === other.length && one.every((each, at) => isSame(each, other[at]));
  const prototype = Object.getPrototypeOf(one);
  if ((prototype !== Object.prototype && prototype !== null) || Object.getPrototypeOf(other) !== prototype)
    return false;
  const [fields, others] = [one as Record<string, unknown>, other as Record<string, unknown>];
  const keys = Object.keys(fields);
  return (
    keys.length === Object.keys(others).length &&
    keys.every((key) => Object.hasOwn(others, key) && isSame(fields[key], others[key]))
  );
}

/** `functions`, each as the object of the last build where that one is equal. `place` names where in the pipeline. */
export function asInLastBuild(place: string, functions: readonly IrFunction[]): readonly IrFunction[] {
  const before = lastBuild.get(place);
  const kept = functions.map((fn) => {
    const last = before?.get(fn.unitId);
    return last && isSame(last, fn) ? last : fn;
  });
  lastBuild.set(place, new Map(kept.map((fn) => [fn.unitId, fn])));
  return kept;
}

/**
 * `run`, which goes by a function and some `facts` about its program and changes nothing. It runs again for a function
 * it has seen only if the facts are others than the last time.
 */
export function remembered<Facts = undefined>(
  run: (fn: IrFunction, facts: Facts) => IrFunction,
  areSame: (facts: Facts, others: Facts) => boolean = Object.is,
): (fn: IrFunction, facts: Facts) => IrFunction {
  const answers = new WeakMap<IrFunction, { readonly facts: Facts; readonly result: IrFunction }>();
  return (fn, facts) => {
    const last = answers.get(fn);
    const holds = last !== undefined && areSame(last.facts, facts);
    if (holds && !preparedValidationEnabled()) return last.result;
    const result = run(fn, facts);
    if (holds && !isSame(last.result, result)) throw new Error(`${fn.name} has another result than the last build`);
    answers.set(fn, { facts, result });
    return result;
  };
}

export function forgetLastBuild(): void {
  lastBuild.clear();
}
