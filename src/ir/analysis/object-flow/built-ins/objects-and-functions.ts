// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of Object, Reflect, Function and JSON give, store and call.
import { BOOLEAN, join, type Known, NONE, OBJECT, objectsOf, only, open, openPart, present, STRING } from "../known.js";
import type { Machine } from "../machine.js";
import { type Accessor, ANY, argument, type Arguments, argumentsFrom, type Key } from "../objects.js";
import { asObject, type Call, first, type Row } from "./calls.js";

/** Runs `row` for each key that the second argument can spell. */
const forKeys = (call: Call, run: (key: Key) => void): void =>
  call.in.keysAt(call.at, 1, argument(call.args, 1)).forEach(run);

function defineProperty({ at, in: { machine } }: Call, target: Known, key: Key, descriptor: Known): void {
  machine.store(target, key, machine.stored(descriptor, "value", at));
  for (const object of machine.outside.changed(target, key))
    typeof key === "string" ? object.fix(key) : object.freeze();
  for (const accessor of ["get", "set"] as const)
    define(machine, target, accessor, key, machine.read(descriptor, accessor, at));
}

function define({ outside }: Machine, target: Known, accessor: Accessor, key: Key, fn: Known): void {
  for (const object of outside.changed(target, key)) object.define(accessor, key, present(fn));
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
    for (const { prototypes } of call.in.machine.outside.changed(first(call), "__proto__"))
      prototypes.add(argument(call.args, 1));
    return result(call);
  };

const getPrototype = (call: Call): Known => {
  if (call.in.machine.audit) return call.in.machine.above(first(call), call.at);
  const above = objectsOf(first(call)).map(({ prototypes }) => prototypes);
  const isPlain = [...first(call).types].some((type) => typeof type === "string");
  const other = isPlain ? open("prototype of a primitive value", call.at) : NONE;
  return join(only("null"), openPart(first(call)), other, ...above);
};

/** The same object stands for the descriptors of all properties that `at` asks for. */
function descriptor(call: Call, value: Known): Known {
  const { machine } = call.in;
  const made = only(call.in.object(call.at, "descriptor"));
  machine.store(made, "value", value);
  for (const name of ["get", "set"])
    machine.store(made, name, open(`${name} of a descriptor`, call.at, machine.audit && "reached"));
  for (const name of ["writable", "enumerable", "configurable"]) machine.store(made, name, BOOLEAN);
  return made;
}

const ownValues = (call: Call): Known => call.in.machine.read(first(call), ANY, call.at);
const names: Row = (call) => call.in.array(call.at, STRING);

/** Later stores can fail. */
const freeze: Row = (call) => {
  call.in.machine.audit?.change(first(call), undefined, call.at);
  for (const object of objectsOf(first(call))) object.freeze();
  return first(call);
};

export const OBJECTS_AND_FUNCTIONS: Record<string, Row> = {
  "Function.prototype.call": ({ self, args: { listed, more }, at, in: { machine } }) =>
    machine.call(self, argument({ listed, more }, 0), { listed: listed.slice(1), more }, at),
  "Function.prototype.apply": ({ self, args, at, in: { machine } }) =>
    machine.call(self, argument(args, 0), machine.spread(argument(args, 1), at), at),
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
    // A function can be bound to itself: such a call adds its arguments to those of the one that runs already.
    const [inner, result] = [machine.cellAt(at, "inner"), machine.cellAt(at, "result")];
    let isRunning = false;
    const once = (later: Arguments, run: (args: Arguments) => Known): Known => {
      if (isRunning) {
        inner.add(argumentsFrom(later, 0));
        return result;
      }
      isRunning = true;
      const hasInner = inner.open !== undefined || inner.types.size > 0;
      const given = run(joined(hasInner ? { listed: later.listed, more: join(later.more ?? NONE, inner) } : later));
      result.add(given);
      isRunning = false;
      return given;
    };
    return builtIns.function(at, "bound", {
      call: (_, later, from) => once(later, (args) => machine.call(target, own, args, from)),
      construct: (_, later, from) => once(later, (args) => machine.construct(target, args, from)),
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
  "Object.freeze": freeze,
  "Object.seal": freeze,
  "Object.preventExtensions": freeze,
  "Object.getOwnPropertyDescriptor": (call) => {
    const values: Known[] = [];
    forKeys(call, (key) => values.push(call.in.machine.read(first(call), key, call.at)));
    return join(descriptor(call, join(...values)), only("undefined"));
  },
  "Object.getOwnPropertyDescriptors": (call) => {
    const made = only(call.in.object(call.at, "descriptors"));
    call.in.machine.store(made, ANY, descriptor(call, ownValues(call)));
    return made;
  },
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
  "Reflect.apply": ({ args, at, in: { machine } }) =>
    machine.call(argument(args, 0), argument(args, 1), machine.spread(argument(args, 2), at), at),
  "Reflect.construct": ({ args, at, in: { machine } }) => {
    if (args.listed.length < 3 && !args.more)
      return machine.construct(argument(args, 0), machine.spread(argument(args, 1), at), at);
    machine.outside.handOutLoose(argumentsFrom(args, 0));
    return open("object with the prototype of another constructor", at);
  },
  "Reflect.defineProperty": defineOne(() => BOOLEAN),
  "Reflect.deleteProperty": (call) => {
    forKeys(call, (key) => call.in.machine.remove(first(call), key));
    return BOOLEAN;
  },
  "Reflect.get": (call) => {
    const { keysAt, machine } = call.in;
    const self = call.args.listed[2];
    return join(
      ...keysAt(call.at, 1, argument(call.args, 1)).map((key) => machine.read(first(call), key, call.at, self)),
    );
  },
  "Reflect.getPrototypeOf": getPrototype,
  "Reflect.ownKeys": (call) => call.in.array(call.at, only("string", "symbol")),
  "Reflect.set": (call) => {
    // The fourth argument gets the value instead.
    if (call.args.listed.length > 3 || call.args.more)
      call.in.machine.outside.handOutLoose(argumentsFrom(call.args, 0));
    forKeys(call, (key) => call.in.machine.store(argument(call.args, 3), key, argument(call.args, 2)));
    forKeys(call, (key) => call.in.machine.store(first(call), key, argument(call.args, 2)));
    return BOOLEAN;
  },
  "Reflect.setPrototypeOf": setPrototype(() => BOOLEAN),
  "JSON.stringify": (call) => {
    call.in.readAll(first(call), call.at);
    const replacer = argument(call.args, 1);
    // It gets every object on the way.
    if (replacer.open || objectsOf(replacer).length > 0)
      call.in.machine.outside.handOutLoose(join(first(call), replacer));
    return only("string", "undefined");
  },
};
