// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) How the tables describe a function of the language, and what several of them share.
import type ts from "typescript";
import type { BuiltIns } from "../built-ins.js";
import { From, isPrimitive, join, type Known, NONE, objectsOf, only, open, openPart, UNDEFINED } from "../known.js";
import { argument, type Arguments, INDEX } from "../objects.js";

export interface Call {
  readonly self: Known;
  readonly args: Arguments;
  readonly at: ts.Node;
  readonly in: BuiltIns;
}

/** What a function gives. It also stores and calls what the function does. */
export type Row = Known | ((call: Call) => Known);

export const PROMISE = "Promise<any>";

export const first = ({ args }: Call): Known => argument(args, 0);

/** Calls the method under `name` that the file can have given `self`, or that an unknown one can have. */
export function callAdded({ at, in: { machine } }: Call, self: Known, name: string, args: Arguments): Known {
  const run = (getter: Known): Known => machine.call(getter, self, { listed: [] }, at);
  const places = objectsOf(join(self, machine.above(self, at)));
  const methods = join(openPart(self), ...places.map((object) => object.added(name, run)));
  return machine.call(methods, self, args, at);
}

/** What the array, Map or Set that a method runs on holds. */
export const elementsOf = ({ self, at, in: { machine, missing } }: Call): Known =>
  join(machine.elements(self, at), objectsOf(self).some(({ isTypedArray }) => isTypedArray) ? missing : NONE);
export const element = (call: Call): Known => join(elementsOf(call), UNDEFINED);

/** Puts `added` into the array, Map or Set that a method runs on. */
export function insert({ self, at, in: { machine } }: Call, added: Known): void {
  for (const object of machine.outside.changed(self, INDEX)) {
    if (object.isTypedArray) machine.convert(added, "store in a typed array", at);
    object.insert(added);
    machine.keptIn(object, added);
  }
}

/** What functions that take an iterable, or else an object like an array, find in the value. */
export function listedIn({ at, in: { machine } }: Call, value: Known): Known {
  machine.read(value, "length", at);
  return join(machine.iterate(value, at), machine.elements(value, at));
}

/** ToObject of a value. */
export const asObject = (value: Known, at: ts.Node): Known =>
  [...value.types].some(isPrimitive)
    ? join(only(...objectsOf(value)), openPart(value), open("object made of a primitive value", at, From.given))
    : value;

/** What a method gives that returns what it runs on. */
export const itself = ({ self, at }: Call): Known => asObject(self, at);

/** Calls back with each element, its index or key and the array. */
export const each =
  (result: (call: Call, given: Known) => Known, key: (call: Call) => Known): Row =>
  (call) => {
    const { args, at } = call;
    const listed = [elementsOf(call), key(call), itself(call)];
    return result(call, call.in.machine.call(argument(args, 0), argument(args, 1), { listed }, at));
  };
