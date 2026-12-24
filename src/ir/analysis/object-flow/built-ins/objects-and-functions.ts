// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of Object, Reflect, Function and JSON give, store and call.
import { BOOLEAN, join, type Known, NONE, OBJECT, objectsOf, only, open, openPart, present, STRING } from "../known.js";
import type { Machine } from "../built-ins.js";
import { type Accessor, ANY, argument, type Arguments, argumentsFrom, type Key } from "../objects.js";
import { asObject, type Call, first, type Row } from "./calls.js";

/** Runs `row` for each key that the second argument can spell. */
const forKeys = (call: Call, run: (key: Key) => void): void =>
  call.in.keysAt(call.at, 1, argument(call.args, 1)).forEach(run);

function defineProperty({ at, in: { machine } }: Call, target: Known, key: Key, descriptor: Known): void {
  machine.store(target, key, machine.stored(descriptor, "value", at));
  for (const accessor of ["get", "set"] as const)
    define(machine, target, accessor, key, machine.read(descriptor, accessor, at));
}

function define({ outside }: Machine, target: Known, accessor: Accessor, key: Key, fn: Known): void {
  for (const object of outside.changed(target)) object.define(accessor, key, present(fn));
}

function defineAll(call: Call, target: Known, descriptors: Known): void {
  for (const object of objectsOf(descriptors))
    for (const key of object.names() ?? ([ANY] as const))
      defineProperty(call, target, key, call.in.machine.read(only(object), key, call.at));
}

const defineOne =
  (result: (call: Call) => Known): Row =>
  (call) => {
    forKeys(call, (key) => defineProperty(call, first(call), key, argument(call.args, 2)));
    return result(call);
  };

const defineAccessor =
  (accessor: Accessor): Row =>
  (call) => {
    for (const key of call.in.keysAt(call.at, 0, first(call)))
      define(call.in.machine, call.self, accessor, key, argument(call.args, 1));
    return only("undefined");
  };

const setPrototype =
  (result: (call: Call) => Known): Row =>
  (call) => {
    for (const { prototypes } of call.in.machine.outside.changed(first(call))) prototypes.add(argument(call.args, 1));
    return result(call);
  };

const getPrototype = (call: Call): Known => {
  const above = objectsOf(first(call)).map(({ prototypes }) => prototypes);
  const isPlain = [...first(call).types].some((type) => typeof type === "string");
  const other = isPlain ? open("prototype of a primitive value", call.at) : NONE;
  return join(only("null"), openPart(first(call)), other, ...above);
};

const ownValues = (call: Call): Known => call.in.machine.read(first(call), ANY, call.at);
const names: Row = (call) => call.in.array(call.at, STRING);

export const OBJECTS_AND_FUNCTIONS: Record<string, Row> = {
  "Function.prototype.call": ({ self, args: { listed, more }, at, in: { machine } }) =>
    machine.call(self, argument({ listed, more }, 0), { listed: listed.slice(1), more }, at),
  "Function.prototype.apply": ({ self, args, at, in: builtIns }) => {
    const more = builtIns.machine.elements(argument(args, 1), at);
    return builtIns.machine.call(self, argument(args, 0), { listed: [], more }, at);
  },
  "Function.prototype.bind": ({ self, args, at, in: builtIns }) => {
    const { machine } = builtIns;
    // What is bound can grow after the bound function was made.
    const bound = (role: string, value: Known): Known => {
      const cell = machine.cellAt(at, role);
      cell.add(value);
      return cell;
    };
    const [target, own] = [bound("target", self), bound("this", argument(args, 0))];
    const listed = args.listed.slice(1).map((value, index) => bound(`argument ${index}`, value));
    const more = args.more && bound("more", args.more);
    const joined = (later: Arguments): Arguments =>
      more
        ? { listed, more: join(more, argumentsFrom(later, 0)) }
        : { listed: [...listed, ...later.listed], more: later.more };
    return builtIns.function(at, "bound", {
      call: (_, later, from) => machine.call(target, own, joined(later), from),
      construct: (_, later, from) => machine.construct(target, joined(later), from),
    });
  },
  "Object.assign": (call) => {
    call.in.copy(argumentsFrom(call.args, 1), first(call), call.at);
    return asObject(first(call), call.at);
  },
  "Object.create": (call) => {
    const { machine } = call.in;
    const made = only(machine.objectAt(call.at, "created", { name: OBJECT, prototype: first(call) }));
    defineAll(call, made, argument(call.args, 1));
    return made;
  },
  "Object.defineProperty": defineOne(first),
  "Object.defineProperties": (call) => {
    defineAll(call, first(call), argument(call.args, 1));
    return first(call);
  },
  "Object.prototype.__defineGetter__": defineAccessor("get"),
  "Object.prototype.__defineSetter__": defineAccessor("set"),
  "Object.freeze": first,
  "Object.seal": first,
  "Object.preventExtensions": first,
  "Object.getPrototypeOf": getPrototype,
  "Object.setPrototypeOf": setPrototype(first),
  "Object.keys": names,
  "Object.getOwnPropertyNames": names,
  "Object.values": (call) => call.in.array(call.at, ownValues(call)),
  "Object.entries": (call) => call.in.array(call.at, call.in.pair(call.at, STRING, ownValues(call))),
  "Object.fromEntries": (call) => {
    const { machine } = call.in;
    const made = only(call.in.object(call.at, "from entries"));
    machine.store(made, ANY, machine.elements(machine.iterate(first(call), call.at), call.at));
    return made;
  },
  "Reflect.apply": ({ args, at, in: { machine } }) => {
    const more = machine.elements(argument(args, 2), at);
    return machine.call(argument(args, 0), argument(args, 1), { listed: [], more }, at);
  },
  "Reflect.construct": ({ args, at, in: { machine } }) => {
    const more = machine.elements(argument(args, 1), at);
    const made = machine.construct(argument(args, 0), { listed: [], more }, at);
    // It may get the prototype of the third argument.
    machine.uses.add(made, "constructed indirectly");
    return made;
  },
  "Reflect.defineProperty": defineOne(() => BOOLEAN),
  "Reflect.deleteProperty": (call) => {
    forKeys(call, (key) => call.in.machine.remove(first(call), key));
    return BOOLEAN;
  },
  "Reflect.getPrototypeOf": getPrototype,
  "Reflect.ownKeys": (call) => call.in.array(call.at, only("string", "symbol")),
  "Reflect.set": (call) => {
    forKeys(call, (key) => call.in.machine.store(first(call), key, argument(call.args, 2)));
    return BOOLEAN;
  },
  "Reflect.setPrototypeOf": setPrototype(() => BOOLEAN),
  "JSON.stringify": (call) => {
    call.in.readAll(first(call), call.at);
    call.in.machine.outside.handOutLoose(argument(call.args, 1));
    return only("string", "undefined");
  },
};
