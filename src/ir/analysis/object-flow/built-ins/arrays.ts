// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of arrays give, store and call.
import {
  BOOLEAN,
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

/** The arrays among the values taken apart, as deep as they go. */
function flattened(call: Call, values: Known): Known {
  const { at, in: builtIns } = call;
  const isArray = (type: Type): boolean => typeof type !== "string" && type.isIterable;
  const parts = [values];
  const seen = new Set<Type>();
  for (const part of parts)
    for (const type of part.types) {
      if (seen.has(type) || !isArray(type)) continue;
      seen.add(type);
      parts.push(builtIns.machine.iterate(only(type), at));
    }
  return keep(join(...parts), (type) => !isArray(type));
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

const sort =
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

const forEach = (result: (call: Call, given: Known) => Known): Row => each(result, () => NUMBER);
/** Calls back for every index below the first length, with undefined where the function has taken the element away. */
const search = (result: (call: Call) => Known): Row => each(result, () => NUMBER, element);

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
    const added = join(argumentsFrom(call.args, 0), itself(call));
    const lists = keep(added, (type) => typeof type !== "string" && type.isIterable);
    // `Symbol.isConcatSpreadable` lets an object pass for an array.
    const others = keep(added, (type) => typeof type !== "string" && !type.isIterable);
    const isSpread = call.in.machine.stored(others, SYMBOL, call.at).types.size > 0;
    return call.in.array(
      call.at,
      elementsOf(call),
      keep(added, (type) => !lists.types.has(type)),
      isSpread ? call.in.machine.elements(others, call.at) : NONE,
      call.in.machine.iterate({ types: lists.types }, call.at),
    );
  },
  "Array.prototype.flat": (call) => call.in.array(call.at, flattened(call, elementsOf(call))),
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
  "Array.prototype.flatMap": forEach((call, given) => call.in.array(call.at, flattened(call, given))),
  "Array.prototype.filter": forEach((call) => call.in.array(call.at, elementsOf(call))),
  "Array.prototype.some": forEach(() => BOOLEAN),
  "Array.prototype.every": forEach(() => BOOLEAN),
  "Array.prototype.find": search(element),
  "Array.prototype.findLast": search(element),
  "Array.prototype.findIndex": search(() => NUMBER),
  "Array.prototype.findLastIndex": search(() => NUMBER),
  "Array.prototype.reduce": reduce,
  "Array.prototype.reduceRight": reduce,
  "Array.prototype.values": (call) => call.in.iterator(call.at, elementsOf(call)),
  "Array.prototype.keys": (call) => call.in.iterator(call.at, NUMBER),
  "Array.prototype.entries": (call) => call.in.iterator(call.at, call.in.pair(call.at, NUMBER, elementsOf(call))),
  "Array.from": (call) => {
    const { args, at } = call;
    const { machine } = call.in;
    // An object with a length but without elements gives undefined.
    const isLike = objectsOf(first(call)).some(({ isIterable }) => !isIterable);
    const elements = join(machine.iterate(first(call), at), machine.elements(first(call), at));
    const given = join(elements, isLike ? UNDEFINED : NONE);
    const mapper = argument(args, 1);
    const isMapped = mapper.open || objectsOf(mapper).length > 0;
    return call.in.array(
      at,
      isMapped ? machine.call(mapper, argument(args, 2), { listed: [given, NUMBER] }, at) : given,
    );
  },
  "Array.prototype.toString": joined,
  "Array.of": (call) => call.in.array(call.at, argumentsFrom(call.args, 0)),
};
