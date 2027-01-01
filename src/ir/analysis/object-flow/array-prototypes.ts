// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115, #9562, #9848) What a program leaves as it is of `Array` and of what arrays inherit from, for the arrays of
// `proven-arrays.ts`.
import { join, type Known, objectsOf } from "./known.js";
import { SYMBOL } from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";

/**
 * Whether the file leaves the iteration of arrays as it is, which reads one index after the other. An object that the
 * analysis does not know can be a prototype of an array or of its iterator, as that of `JSON.parse("[1]")` is.
 */
export const iteratesByIndex = (flow: ProgramFlow): boolean =>
  isPlain(flow, flow.builtIns.prototype("Array"), [SYMBOL]) &&
  isPlain(flow, flow.builtIns.prototype("%Iterator%"), ["next", "return"]);

/** Whether what the copying methods make is an array of the language: no constructor of the file takes the place of `Array`. */
export const copiesToArrays = (flow: ProgramFlow): boolean =>
  isPlain(flow, flow.builtIns.prototype("Array"), ["constructor"]) &&
  isPlain(flow, flow.builtIns.global("Array")!, [SYMBOL]);

/**
 * (#10028) Whether the file leaves alone what memory of numbers answers by its name: the `length` of such a typed array,
 * (#10800) its constructor and its iterator, and the property "undefined", which a missing key names and none has. A method
 * is asked for by itself.
 */
export const keepsTypedArrayMembers = (flow: ProgramFlow, name: string): boolean =>
  isPlain(flow, flow.builtIns.prototype(name), ["length", "constructor", SYMBOL, "undefined"]);

/** Whether the file leaves alone what stands under the `keys` in the object and in those it inherits from. */
const isPlain = (flow: ProgramFlow, object: Known, keys: readonly string[]): boolean =>
  objectsOf(join(object, flow.outside.anyObject))
    .flatMap((each) => [...each.chain()])
    .every((each) => each.names()?.every((name) => !keys.includes(name)) && !keys.some((key) => each.isRemoved(key)));

/** Whether an array can find an element that it lacks on what it inherits from. */
export const inheritsIndexes = (flow: ProgramFlow): boolean =>
  objectsOf(flow.builtIns.prototype("Array")).some((above) =>
    [...above.chain()].some((each) => {
      const { types, open } = each.indexed();
      const isKey = (name: string): boolean => String(Number(name)) === name || name === "undefined" || name === "null";
      return types.size > 0 || open !== undefined || each.isFixed("0") || !each.names()?.every((name) => !isKey(name));
    }),
  );
