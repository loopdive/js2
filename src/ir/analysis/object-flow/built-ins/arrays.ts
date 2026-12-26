// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of arrays give, store and call.
import {
  BOOLEAN,
  isArray,
  join,
  keep,
  type Known,
  NONE,
  NUMBER,
  objectsOf,
  only,
  ownObjects,
  STRING,
  type Type,
  UNDEFINED,
} from "../known.js";
import { argument, argumentsFrom, INDEX, SYMBOL } from "../objects.js";
import { type Call, each, element, elementsOf, first, insert, itself, type Row } from "./calls.js";

/** Adds to the array, or to the object like one, and sets its length. */
function append(call: Call, added: Known): Known {
  insert(call, added);
  const others = keep(call.self, (type) => typeof type !== "string" && !type.isIterable);
  call.in.machine.store(others, "length", NUMBER);
  return NUMBER;
}

/** An element can end up under any other index; an object like an array can lose one. */
function reorder(call: Call): void {
  append(call, elementsOf(call));
  for (const object of call.in.machine.outside.changed(call.self))
    if (!object.isIterable || !call.self.types.has(object)) object.remove(INDEX);
}

const reordered = (call: Call): Known => {
  reorder(call);
  return itself(call);
};

const removed = (call: Call): Known => {
  reorder(call);
  return element(call);
};

/** A new array of what the method runs on, and of what `added` gives. */
const copied =
  (added: (call: Call) => Known = () => NONE): Row =>
  (call) =>
    call.in.array(call.at, elementsOf(call), added(call));

/** An object can inherit from an array without being one. Typed arrays, Sets and `arguments` do not even that. */
const canBeArray = (type: Type): boolean => typeof type !== "string" && type.inheritsFrom("Array.prototype");

/** The values, and instead of each array what it holds. */
const takenApart = ({ at, in: { machine } }: Call, values: Known): Known =>
  join(
    keep(values, (type) => !isArray(type)),
    machine.iterate({ types: keep(values, canBeArray).types }, at),
  );

/** With a depth, any level of the arrays in arrays can be left. */
function atAnyDepth(call: Call, values: Known): Known {
  const parts = [values];
  const seen = new Set<Type>();
  for (const part of parts) {
    const arrays = [...part.types].filter((type) => canBeArray(type) && !seen.has(type));
    for (const array of arrays) seen.add(array);
    if (arrays.length > 0) parts.push(takenApart(call, { types: new Set(arrays) }));
  }
  return join(...parts);
}

const reduce: Row = (call) => {
  const { args, at } = call;
  const { machine } = call.in;
  const total = machine.cellAt(at, "total");
  total.add(args.listed.length > 1 || args.more ? argument(args, 1) : elementsOf(call));
  const listed = [total, elementsOf(call), NUMBER, itself(call)];
  total.add(machine.call(first(call), UNDEFINED, { listed }, at));
  return total;
};

export const sort =
  (sorted: (call: Call) => Known): Row =>
  (call) => {
    const listed = [elementsOf(call), elementsOf(call)];
    call.in.machine.call(first(call), UNDEFINED, { listed }, call.at);
    return sorted(call);
  };

/** What it gives as a text, unless the object brings its own `join`. */
const joined: Row = (call) => {
  const {
    self,
    at,
    in: { machine },
  } = call;
  return join(STRING, machine.call(only(...ownObjects(machine.stored(self, "join", at))), self, { listed: [] }, at));
};

export const forEach = (result: (call: Call, given: Known) => Known): Row => each(result, () => NUMBER);

/** The elements that `from` makes its array of. */
export function taken(call: Call): Known {
  const { args, at } = call;
  const { machine } = call.in;
  // An object with a length but without elements gives undefined.
  const isLike = objectsOf(first(call)).some(({ isIterable }) => !isIterable);
  const elements = join(machine.iterate(first(call), at), machine.elements(first(call), at));
  const given = join(elements, isLike ? UNDEFINED : NONE);
  const mapper = argument(args, 1);
  const isMapped = mapper.open || objectsOf(mapper).length > 0;
  return isMapped ? machine.call(mapper, argument(args, 2), { listed: [given, NUMBER] }, at) : given;
}

export const ARRAYS: Record<string, Row> = {
  "Array.prototype.push": (call) => append(call, argumentsFrom(call.args, 0)),
  "Array.prototype.unshift": (call) => {
    reorder(call);
    return append(call, argumentsFrom(call.args, 0));
  },
  "Array.prototype.pop": removed,
  "Array.prototype.shift": removed,
  "Array.prototype.at": element,
  "Array.prototype.slice": copied(),
  "Array.prototype.toReversed": copied(),
  "Array.prototype.toSpliced": copied(({ args }) => argumentsFrom(args, 2)),
  "Array.prototype.with": copied(({ args }) => argument(args, 1)),
  "Array.prototype.concat": (call) => {
    const { at, args } = call;
    const { machine } = call.in;
    const added = join(argumentsFrom(args, 0), itself(call));
    // `Symbol.isConcatSpreadable` lets an object pass for an array.
    const others = keep(added, (type) => typeof type !== "string" && !canBeArray(type));
    const isSpread = machine.stored(others, SYMBOL, at).types.size > 0;
    return call.in.array(at, elementsOf(call), takenApart(call, added), isSpread ? machine.elements(others, at) : NONE);
  },
  "Array.prototype.flat": (call) => {
    const { listed, more } = call.args;
    return call.in.array(call.at, (listed.length > 0 || more ? atAnyDepth : takenApart)(call, elementsOf(call)));
  },
  "Array.prototype.splice": (call) => {
    reorder(call);
    append(call, argumentsFrom(call.args, 2));
    return call.in.array(call.at, elementsOf(call));
  },
  "Array.prototype.fill": (call) => {
    append(call, first(call));
    return itself(call);
  },
  "Array.prototype.reverse": reordered,
  "Array.prototype.copyWithin": reordered,
  "Array.prototype.sort": sort(reordered),
  "Array.prototype.toSorted": sort((call) => call.in.array(call.at, elementsOf(call))),
  "Array.prototype.forEach": forEach(() => UNDEFINED),
  "Array.prototype.map": forEach((call, given) => call.in.array(call.at, given)),
  "Array.prototype.flatMap": forEach((call, given) => call.in.array(call.at, takenApart(call, given))),
  "Array.prototype.filter": forEach((call) => call.in.array(call.at, elementsOf(call))),
  "Array.prototype.some": forEach(() => BOOLEAN),
  "Array.prototype.every": forEach(() => BOOLEAN),
  "Array.prototype.find": forEach(element),
  "Array.prototype.findLast": forEach(element),
  "Array.prototype.findIndex": forEach(() => NUMBER),
  "Array.prototype.findLastIndex": forEach(() => NUMBER),
  "Array.prototype.reduce": reduce,
  "Array.prototype.reduceRight": reduce,
  "Array.prototype.values": (call) => call.in.iterator(call.at, elementsOf(call)),
  "Array.prototype.keys": (call) => call.in.iterator(call.at, NUMBER),
  "Array.prototype.entries": (call) => call.in.iterator(call.at, call.in.pair(call.at, NUMBER, elementsOf(call))),
  "Array.from": (call) => call.in.array(call.at, taken(call)),
  "Array.prototype.toString": joined,
  "Array.of": (call) => call.in.array(call.at, argumentsFrom(call.args, 0)),
};
