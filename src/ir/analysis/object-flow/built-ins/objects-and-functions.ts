// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of Object, Reflect, Function and JSON give, store and call.
import {
  BOOLEAN,
  From,
  join,
  type Known,
  NONE,
  OBJECT,
  objectsOf,
  only,
  open,
  openPart,
  ownObjects,
  present,
  STRING,
} from "../known.js";
import type { Machine } from "../machine.js";
import { type Accessor, ANY, argument, type Arguments, argumentsFrom, type Key } from "../objects.js";
import { sharedIn } from "../provenance.js";
import { definedName, ownDefinitions } from "../own-definitions.js";
import { asObject, type Call, first, itself, type Row } from "./calls.js";

/** Runs `row` for each key that the second argument can spell. */
const forKeys = (path: string, call: Call, run: (key: Key) => void): void => keysOf(path, call, 1).forEach(run);

/** The keys that an argument can spell. */
const keysOf = (path: string, call: Call, index: number): readonly Key[] =>
  call.in.keysAt(call.in.isCalledDirectly(path, call) ? call.at : undefined, index, argument(call.args, index));

/** A property of the first argument; the guard of an audit does not stand between a built-in function and another. */
function property(call: Call, key: Key, self?: Known): Known {
  const { machine } = call.in;
  const all = key === ANY && machine.audit ? objectsOf(first(call)).filter(({ isBuiltIn }) => isBuiltIn) : [];
  return join(
    machine.read(first(call), key, call.at, self),
    ...all.map((object) => call.in.anyProperty(object.origin.at as string)),
  );
}

function defineProperty({ at, in: { machine } }: Call, target: Known, key: Key, descriptor: Known): void {
  machine.list(join(target, descriptor), "use by a define", at);
  // A getter of the descriptor runs.
  for (const flag of ["enumerable", "configurable", "writable"]) machine.read(descriptor, flag, at);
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
  if (descriptors.open) defineProperty(call, target, ANY, openPart(descriptors));
}

/** (#9664) What the statement of a constructor gives its object. */
function defineOwn(call: Call): Known | undefined {
  const { machine } = call.in;
  const own = ownDefinitions(call.at, machine);
  if (!own) return undefined;
  // Where the object is no struct, the function of the language takes the descriptors apart.
  machine.list(argument(call.args, call.args.listed.length - 1), "use by a define", call.at);
  for (const definition of own.each) {
    machine.list(machine.valueAt(definition.parent), "use by a define", call.at);
    const name = definedName(definition);
    machine.define(first(call), name, machine.valueAt(definition.initializer));
    for (const object of machine.outside.changed(first(call), name)) {
      object.definesItself(name, true);
      object.defineOnce(name, definition);
      object.fix(name);
    }
  }
  return first(call);
}

const defineOne =
  (path: string, result: (call: Call) => Known): Row =>
  (call) => {
    const own = defineOwn(call);
    if (own) return own;
    forKeys(path, call, (key) => defineProperty(call, first(call), key, argument(call.args, 2)));
    return result(call);
  };

const defineAccessor =
  (path: string, accessor: Accessor): Row =>
  (call) => {
    for (const key of keysOf(path, call, 0)) define(call.in.machine, call.self, accessor, key, argument(call.args, 1));
    return only("undefined");
  };

const setPrototype =
  (result: (call: Call) => Known): Row =>
  (call) => {
    for (const { prototypes } of call.in.machine.outside.changed(first(call), "__proto__"))
      prototypes.add(argument(call.args, 1));
    return result(call);
  };

const getPrototype = (call: Call): Known => call.in.machine.above(first(call), call.at);

/** The same object stands for the descriptors of all properties that `at` asks for. */
function descriptor(call: Call, value: Known): Known {
  const { machine } = call.in;
  const made = only(call.in.object(call.at, "descriptor"));
  machine.store(made, "value", value);
  const from = sharedIn(first(call)) ? From.reached : From.given;
  for (const name of ["get", "set"] as const) {
    const holders = ownObjects(first(call));
    const own = holders.map((object) => object.accessors(name));
    machine.store(made, name, join(open(`${name} of a descriptor`, call.at, from), ...own));
  }
  for (const name of ["writable", "enumerable", "configurable"]) machine.store(made, name, BOOLEAN);
  return made;
}

const ownValues = (call: Call): Known => property(call, ANY);
const names: Row = (call) => call.in.array(call.at, STRING);

/** Later stores can fail. */
const freeze = (call: Call): Known => {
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
    // A function can be bound to itself.
    const run = (role: string, later: Arguments, go: (args: Arguments) => Known): Known =>
      builtIns.runs.run(role, { self: NONE, args: later, at, in: builtIns }, (call) => go(joined(call.args)));
    return builtIns.function(at, "bound", {
      call: (_, later, from) => run("bound", later, (args) => machine.call(target, own, args, from)),
      construct: (_, later, from) => run("new bound", later, (args) => machine.construct(target, args, from)),
    });
  },
  // An object comes back as it is.
  Object: (call) => asObject(first(call), call.at),
  "Object.prototype.valueOf": itself,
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
  "Object.defineProperty": defineOne("Object.defineProperty", first),
  "Object.defineProperties": (call) => {
    const own = defineOwn(call);
    if (own) return own;
    const descriptors = argument(call.args, 1);
    call.in.machine.list(descriptors, "use by a define", call.at);
    defineAll(call, first(call), descriptors);
    return first(call);
  },
  "Object.prototype.__defineGetter__": defineAccessor("Object.prototype.__defineGetter__", "get"),
  "Object.prototype.__defineSetter__": defineAccessor("Object.prototype.__defineSetter__", "set"),
  "Object.prototype.__lookupGetter__": ({ at }) => open("accessor", at),
  "Object.prototype.__lookupSetter__": ({ at }) => open("accessor", at),
  // What is stored in the proxy gets to a trap, whatever it is.
  Proxy: ({ args, at, in: { machine } }) => {
    const [target, handler] = [argument(args, 0), argument(args, 1)];
    machine.outside.handOutLoose(join(target, handler));
    machine.audit?.handOver(target, at);
    const traps = machine.stored(handler, ANY, at);
    const passed = join(target, open("argument of a trap", at));
    const given = machine.call({ types: traps.types }, handler, { listed: [], more: passed }, at);
    // Any use of the proxy can give what a trap gives, or do what the target does.
    const isPlain = !sharedIn(given) && objectsOf(target).every(({ code }) => code === undefined);
    return open("proxy", at, isPlain ? From.given : From.reached);
  },
  FinalizationRegistry: ({ args, at, in: { machine } }) => {
    machine.call(argument(args, 0), machine.outside.anything, { listed: [open("held value", at)] }, at);
    return open("registry", at, From.given);
  },
  "Object.freeze": freeze,
  "Object.seal": freeze,
  "Object.preventExtensions": freeze,
  "Reflect.preventExtensions": (call) => {
    freeze(call);
    return BOOLEAN;
  },
  "Object.getOwnPropertyDescriptor": (call) => {
    const values: Known[] = [];
    forKeys("Object.getOwnPropertyDescriptor", call, (key) => values.push(property(call, key)));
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
    const made = machine.construct(argument(args, 0), machine.spread(argument(args, 1), at), at);
    return join(made, open("object with the prototype of another constructor", at));
  },
  "Reflect.defineProperty": defineOne("Reflect.defineProperty", () => BOOLEAN),
  "Reflect.deleteProperty": (call) => {
    forKeys("Reflect.deleteProperty", call, (key) => call.in.machine.remove(first(call), key));
    return BOOLEAN;
  },
  "Reflect.get": (call) => {
    const keys = keysOf("Reflect.get", call, 1);
    return join(...keys.map((key) => property(call, key, call.args.listed[2])));
  },
  "Reflect.getPrototypeOf": getPrototype,
  "Reflect.ownKeys": (call) => call.in.array(call.at, only("string", "symbol")),
  "Reflect.set": (call) => {
    // The fourth argument gets the value instead.
    if (call.args.listed.length > 3 || call.args.more)
      call.in.machine.outside.handOutLoose(argumentsFrom(call.args, 0));
    forKeys("Reflect.set", call, (key) => {
      for (const target of [argument(call.args, 3), first(call)])
        call.in.machine.store(target, key, argument(call.args, 2));
    });
    return BOOLEAN;
  },
  "Reflect.setPrototypeOf": setPrototype(() => BOOLEAN),
  "JSON.parse": ({ args, at, in: { machine } }) => {
    machine.outside.handOutLoose(argumentsFrom(args, 0));
    const revived = machine.call(
      argument(args, 1),
      machine.outside.anything,
      { listed: [STRING], more: machine.outside.anything },
      at,
    );
    return join(open("what a JSON text holds", at, From.given), revived);
  },
  "JSON.stringify": (call) => {
    call.in.readAll(first(call), call.at);
    const replacer = argument(call.args, 1);
    // It gets every object on the way.
    if (replacer.open || objectsOf(replacer).length > 0) {
      call.in.machine.outside.handOutLoose(join(first(call), replacer));
      call.in.machine.audit?.handOver(first(call), call.at);
    }
    return only("string", "undefined");
  },
};
