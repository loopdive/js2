// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of arrays give, store and call.
import type ts from "typescript";
import { ts as api } from "../../../../ts-api.js";
import {
  BOOLEAN,
  isArray,
  isNothing,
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
import { type Call, each, element, elementsOf, first, insert, itself, listedIn, type Row } from "./calls.js";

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
const flattened = ({ at, in: { machine } }: Call, values: Known): Known =>
  join(
    keep(values, (type) => !isArray(type)),
    machine.iterate({ types: keep(values, canBeArray).types }, at),
  );

/** The values, and what the arrays among them hold, as deep as they go. */
function ofAllLevels(call: Call, values: Known): Known {
  const levels = [values];
  const seen = new Set<Type>();
  for (const level of levels) {
    const arrays = [...level.types].filter((type) => canBeArray(type) && !seen.has(type));
    for (const array of arrays) seen.add(array);
    if (arrays.length > 0) levels.push(flattened(call, { types: new Set(arrays) }));
  }
  return join(...levels);
}

/** The depth that the source spells for `flat`: a number or `Infinity`. */
function spelledDepth(call: Call): string | undefined {
  const { listed, more } = call.args;
  if (listed.length === 0 && !more) return "1";
  if (!call.in.isCalledDirectly("Array.prototype.flat", call)) return undefined;
  const [depth] = (call.at as ts.CallExpression).arguments;
  return depth && (api.isNumericLiteral(depth) || api.isIdentifier(depth)) ? depth.text : undefined;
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
    const { machine } = call.in;
    machine.conversions.addOperands(machine.call(first(call), UNDEFINED, { listed }, call.at));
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
export function elementsForFrom(call: Call): Known {
  const { args, at } = call;
  const { machine } = call.in;
  // An object with a length but without elements gives undefined.
  const isLike = objectsOf(first(call)).some(({ isIterable }) => !isIterable);
  const given = join(listedIn(call, first(call)), isLike ? UNDEFINED : NONE);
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
    // `Symbol.isConcatSpreadable` lets an object pass for an array, or an array for another object.
    const marked = only(...objectsOf(added).filter((object) => !isNothing(object.added(SYMBOL))));
    return call.in.array(at, elementsOf(call), flattened(call, added), marked, machine.elements(marked, at));
  },
  "Array.prototype.flat": (call) => {
    const elements = elementsOf(call);
    const depth = spelledDepth(call);
    if (depth === "1") return call.in.array(call.at, flattened(call, elements));
    const all = ofAllLevels(call, elements);
    return call.in.array(call.at, depth === "Infinity" ? keep(all, (type) => !isArray(type)) : all);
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
  "Array.prototype.flatMap": forEach((call, given) => call.in.array(call.at, flattened(call, given))),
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
  "Array.from": (call) => call.in.array(call.at, elementsForFrom(call)),
  "Array.prototype.toString": joined,
  "Array.of": (call) => call.in.array(call.at, argumentsFrom(call.args, 0)),
};
