// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the constructors of the language store in the objects that they make.
import { type Call, first, KEYS } from "./built-in-results.mts";
import { type Known, NUMBER, objectsOf, only, present, STRING, UNDEFINED } from "./known.mts";

/** What `new` stores in the object that it makes. */
export const CONSTRUCTORS: Record<string, (call: Call) => void> = {
  Error: ({ self, in: { machine } }) => {
    for (const name of ["message", "stack"]) machine.store(self, name, STRING);
  },
  RegExp: ({ self, in: { machine } }) => machine.store(self, "lastIndex", NUMBER),
  String: ({ self }) => {
    for (const { elements } of objectsOf(self)) elements.add(STRING);
  },
  Set: (call) => {
    const values = call.in.machine.iterate(present(first(call)), call.at);
    for (const { elements } of objectsOf(call.self)) elements.add(values);
    fillWith("add", call, values);
  },
  Map: storeEntries,
  WeakMap: storeEntries,
  Promise: (call) => {
    const { self, at, in: builtIns } = call;
    const listed = builtIns.settlers(at, "new", (value) => {
      for (const { elements } of objectsOf(self)) elements.add(value);
    });
    builtIns.machine.call(first(call), UNDEFINED, { listed }, at);
  },
};

function storeEntries(call: Call): void {
  const { machine } = call.in;
  const parts = machine.elements(machine.iterate(present(first(call)), call.at), call.at);
  machine.store(call.self, KEYS, parts);
  for (const { elements } of objectsOf(call.self)) elements.add(parts);
  fillWith("set", call, parts);
}

/** The constructor calls the method that the file may have put in place of the built-in one. */
function fillWith(method: string, { self, at, in: { machine } }: Call, values: Known): void {
  const own = objectsOf(machine.read(self, method, at)).filter(({ isBuiltIn }) => !isBuiltIn);
  machine.call(only(...own), self, { listed: [values, values] }, at);
}
