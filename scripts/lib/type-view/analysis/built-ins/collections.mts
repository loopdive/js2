// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the methods of Map, Set and iterators give, store and call.
import { type Known, UNDEFINED } from "../known.mts";
import { argument } from "../objects.mts";
import { type Call, each, element, elementsOf, first, insert, type Row } from "./calls.mts";

/** The key of what a Map or WeakMap is asked for. */
export const KEYS = "@@keys";

const keysOf = ({ self, at, in: { machine } }: Call): Known => machine.stored(self, KEYS, at);

const set: Row = (call) => {
  call.in.machine.store(call.self, KEYS, first(call));
  insert(call, argument(call.args, 1));
  return call.self;
};

const add: Row = (call) => {
  insert(call, first(call));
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
  "Set.prototype.values": iterates(elementsOf),
  "Set.prototype.entries": pairs(elementsOf),
  "WeakSet.prototype.add": add,
  "Iterator.prototype.@@symbol": ({ self }) => self,
  "AsyncIterator.prototype.@@symbol": ({ self }) => self,
};
