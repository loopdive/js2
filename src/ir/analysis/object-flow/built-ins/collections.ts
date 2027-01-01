// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the methods of Map, Set and iterators give, store and call.
import { type Known, UNDEFINED } from "../known.js";
import { argument } from "../objects.js";
import { type Call, each, element, elementsOf, first, insert, type Row } from "./calls.js";

/** The key of what a Map or WeakMap is asked for. */
const KEYS = "@@keys";

const keysOf = ({ self, at, in: { machine } }: Call): Known => machine.stored(self, KEYS, at);

export function insertEntry(call: Call, key: Known, value: Known): void {
  const { machine } = call.in;
  machine.collectionKeys.add(key);
  machine.define(call.self, KEYS, key);
  insert(call, value);
}

export function insertKey(call: Call, key: Known): void {
  call.in.machine.collectionKeys.add(key);
  insert(call, key);
}

const set: Row = (call) => {
  insertEntry(call, first(call), argument(call.args, 1));
  return call.self;
};

const add: Row = (call) => {
  insertKey(call, first(call));
  return call.self;
};

const iterates =
  (values: (call: Call) => Known): Row =>
  (call) =>
    call.in.iterator(call.at, values(call));

const pairs =
  (key: (call: Call) => Known): Row =>
  (call) =>
    call.in.iterator(call.at, call.in.pair(call.at, key(call), elementsOf(call)));

const iteratesItself = (...owners: string[]): Record<string, Row> =>
  Object.fromEntries(owners.map((owner) => [`${owner}.prototype.@@symbol`, ({ self }) => self]));

export const COLLECTIONS: Record<string, Row> = {
  "Map.prototype.get": element,
  "Map.prototype.set": set,
  "Map.prototype.forEach": each(() => UNDEFINED, keysOf),
  "Map.prototype.keys": iterates(keysOf),
  "Map.prototype.values": iterates(elementsOf),
  "Map.prototype.entries": pairs(keysOf),
  "WeakMap.prototype.get": element,
  "WeakMap.prototype.set": set,
  "Set.prototype.add": add,
  "Set.prototype.forEach": each(() => UNDEFINED, elementsOf),
  "Set.prototype.keys": iterates(elementsOf),
  "Set.prototype.values": iterates(elementsOf),
  "Set.prototype.entries": pairs(elementsOf),
  "WeakSet.prototype.add": add,
  ...iteratesItself("Iterator", "%Iterator%", "GeneratorFunction.prototype"),
  ...iteratesItself("AsyncIterator", "AsyncGeneratorFunction.prototype"),
};
