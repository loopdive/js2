// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of Object, Reflect, Function and JSON give, store and call.
import type ts from "typescript";
import { AFTER_THE_FILE, BEFORE_THE_FILE } from "../clock.js";
import {
  BOOLEAN,
  From,
  isNothing,
  isNullish,
  join,
  keep,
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
  Reason,
  type Type,
} from "../known.js";
import { textOfNames } from "../listed-names.js";
import type { Machine } from "../machine.js";
import {
  type AbstractObject,
  type Accessor,
  ANY,
  argument,
  type Arguments,
  argumentsFrom,
  type Key,
  oneObject,
  UNKNOWN_KEYS,
} from "../objects.js";
import { sharedIn } from "../provenance.js";
import { hasLayout } from "../conversions.js";
import { ownDefinitions } from "../own-definitions.js";
import { canNameSlot, SYMBOL } from "../property-values.js";
import { type Call, first, itself, type Row } from "./calls.js";

const ACCESSORS: readonly Accessor[] = ["get", "set"];

/** Runs `row` for each key that the second argument can spell. */
const forKeys = (path: string, call: Call, run: (key: Key) => void): void => keysOf(path, call, 1).forEach(run);

/** The keys that an argument can spell. */
const keysOf = (path: string, call: Call, index: number): readonly Key[] =>
  call.in.keysAt(call.in.isCalledDirectly(path, call) ? call.at : undefined, index, argument(call.args, index));

/** A property of the first argument; the guard of an audit does not stand between a built-in function and another. */
function property(call: Call, key: Key, self?: Known): Known {
  const { machine } = call.in;
  const all = key === ANY && machine.audit ? objectsOf(first(call)).filter(({ isBuiltIn }) => isBuiltIn) : [];
  for (const object of all) machine.audit?.readAll(object, call.at);
  return join(
    machine.read(first(call), key, call.at, self),
    ...all.map((object) => call.in.anyProperty(object.origin.at as string)),
  );
}

/** The property that a define gives `target`. By `moment`, that is there for certain, should it be an accessor. */
interface Defined {
  readonly target: Known;
  readonly key: Key;
  readonly moment: number;
}

/** They throw where they cannot define the property. `Reflect.defineProperty` does not. */
const DEFINES = ["Object.defineProperty", "Object.defineProperties", "Object.create"] as const;

/** When the call has defined what it defines for certain, in one object. */
function momentOf({ at, in: { machine } }: Call, target: Known): number {
  const isDefine = DEFINES.some((path) => machine.functions.isOnlyCallee(at, path));
  const isCertain = isDefine && oneObject(present(target)) && machine.runByStartUp(at) === "certain";
  return isCertain ? machine.clock.stores : AFTER_THE_FILE;
}

const offersAbove = (object: AbstractObject, name: string): boolean =>
  [...object.chain()].some((each) => each.offers(name));

/**
 * Whether a define gives `type` a property as a store does: a function, whose text nothing reads, and the prototype that
 * it starts with, any, and (#9702) an object that has none by itself one that the file names, or one under a symbol.
 */
const getsAsProperty = (type: Type, key: Key): boolean => {
  if (!hasLayout(type)) return true;
  const isOwn = typeof type !== "string" && !type.isIterable && !type.isBuiltIn;
  return isOwn && typeof key === "string" && (key === SYMBOL || canNameSlot(key));
};

function defineProperty({ at, in: { machine } }: Call, { target, key, moment }: Defined, descriptor: Known): void {
  const others = keep(target, (type) => !getsAsProperty(type, key));
  machine.list(join(others, descriptor), "use by a define", at);
  // A getter of the descriptor runs.
  for (const flag of ["enumerable", "configurable", "writable"]) machine.read(descriptor, flag, at);
  machine.define(target, key, machine.stored(descriptor, "value", at));
  const given = ACCESSORS.map((accessor) => machine.read(descriptor, accessor, at));
  // `undefined` takes away the accessor that was there.
  const named = given.filter((_, index) => objectsOf(descriptor).some((each) => offersAbove(each, ACCESSORS[index]!)));
  const isCertain = named.length > 0 && !named.some(({ types, open }) => open || [...types].some(isNullish));
  for (const object of machine.outside.changed(target, key))
    if (typeof key !== "string") object.freeze();
    else {
      object.fix(key);
      object.definesItself(key, isCertain ? moment : AFTER_THE_FILE);
      object.defineOnce(key, "several");
    }
  ACCESSORS.forEach((accessor, index) => machine.defineAccessor(target, key, accessor, present(given[index]!), at));
}

function defineAll(call: Call, target: Known, descriptors: Known): void {
  const moment = momentOf(call, target);
  const one = oneObject(descriptors);
  for (const object of objectsOf(descriptors))
    for (const key of call.in.keysFrom(object)) {
      const isCertain = object === one && typeof key === "string" && object.isAlways(key) && !object.isFixed(key);
      const defined: Defined = { target, key, moment: isCertain ? moment : AFTER_THE_FILE };
      defineProperty(call, defined, call.in.machine.read(only(object), key, call.at));
    }
  if (descriptors.open) defineProperty(call, { target, key: ANY, moment: AFTER_THE_FILE }, openPart(descriptors));
}

/** (#9664) What the statement of a constructor gives its object. */
function defineOwn(call: Call): Known | undefined {
  const { machine } = call.in;
  const own = ownDefinitions(call.at, machine);
  if (!own) return undefined;
  // Where the object is no struct, the function of the language takes the descriptors apart.
  machine.list(argument(call.args, call.args.listed.length - 1), "use by a define", call.at);
  for (const { name, value, isWritable } of own.each) {
    machine.list(machine.valueAt(value.parent as ts.Expression), "use by a define", call.at);
    machine.define(first(call), name, machine.valueAt(value.initializer));
    for (const object of machine.outside.changed(first(call), name)) {
      object.definesItself(name, BEFORE_THE_FILE);
      object.defineOnce(name, value, !isWritable);
      object.fix(name);
    }
  }
  return first(call);
}

const definesOwn =
  (general: (call: Call) => Known): Row =>
  (call) =>
    defineOwn(call) ?? general(call);

const defineOne =
  (path: string, result: (call: Call) => Known) =>
  (call: Call): Known => {
    const { machine } = call.in;
    const target = first(call);
    const keys = keysOf(path, call, 1);
    const moment = keys.length === 1 ? momentOf(call, target) : AFTER_THE_FILE;
    for (const key of keys) defineProperty(call, { target, key: machine.ownKey(key), moment }, argument(call.args, 2));
    return result(call);
  };

const defineAccessor =
  (path: string, accessor: Accessor): Row =>
  (call) => {
    const { machine } = call.in;
    for (const key of keysOf(path, call, 0)) {
      machine.defineAccessor(call.self, machine.ownKey(key), accessor, present(argument(call.args, 1)), call.at);
      if (typeof key === "string") for (const object of objectsOf(call.self)) object.definesItself(key, AFTER_THE_FILE);
    }
    return only("undefined");
  };

const lookupAccessor =
  (accessor: Accessor): Row =>
  ({ self, at }) =>
    join(
      open("accessor", at),
      ...objectsOf(self).flatMap((object) => [...object.chain()].map((each) => each.accessors(accessor))),
    );

const setPrototype =
  (result: (call: Call) => Known): Row =>
  (call) => {
    const { machine } = call.in;
    const prototype = argument(call.args, 1);
    for (const object of machine.outside.changed(first(call), "__proto__")) {
      object.prototypes.add(prototype);
      machine.keptIn(object, prototype);
    }
    return result(call);
  };

const getPrototype = (call: Call): Known => call.in.machine.above(first(call), call.at);

/** The getters of the properties `keys` where all are the language's own, undefined else. */
function builtInGetters(call: Call, keys: readonly Key[]): Known[] | undefined {
  const holders = first(call);
  const getters = objectsOf(holders).flatMap((object) => keys.map((key) => call.in.getterOf(object, key)));
  const known = getters.filter((getter) => getter !== undefined);
  return holders.open || known.length < getters.length ? undefined : known;
}

/** The same object stands for the descriptors of all properties that `at` asks for. */
function descriptor(call: Call, keys: readonly Key[]): Known {
  const { machine } = call.in;
  const made = only(call.in.object(call.at, "descriptor"));
  machine.define(made, "value", join(...keys.map((key) => property(call, key))));
  const from = sharedIn(first(call)) ? From.reached : From.given;
  const getters = builtInGetters(call, keys);
  for (const name of ACCESSORS) {
    const own = objectsOf(first(call)).map((object) => object.accessors(name));
    const others = (name === "get" && getters) || [open(`${name} of a descriptor`, call.at, from)];
    machine.define(made, name, join(...others, ...own));
  }
  for (const name of ["writable", "enumerable", "configurable"]) machine.define(made, name, BOOLEAN);
  return made;
}

const ownValues = (call: Call): Known => call.in.machine.owned(first(call), ANY, call.at);
const names = (call: Call, isAll?: boolean): Known => textOfNames(first(call), call.in.machine, isAll);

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
    // Two calls of a helper can make different wrappers at the same bind site. Only a wrapper can reenter itself.
    const run = (role: string, go: (args: Arguments, from: ts.Node) => Known) => {
      const result = machine.cellAt(at, role);
      return (_: Known, later: Arguments, from: ts.Node) =>
        builtIns.runs.runAt(result, { self: NONE, args: later, at, in: builtIns }, (call) =>
          go(joined(call.args), from),
        );
    };
    const made = builtIns.function(at, "bound", {
      call: run("bound call", (args, from) => machine.call(target, own, args, from)),
      construct: run("bound construction", (args, from) => {
        machine.list(target, "construction through a bound function", from);
        return machine.construct(target, args, from);
      }),
    });
    machine.conversions.answersAs(made, target);
    return made;
  },
  // An object comes back as it is.
  Object: (call) => call.in.asObject(first(call), call.at),
  "Object.prototype.valueOf": itself,
  "Object.assign": (call) => {
    const into = call.in.asObject(first(call), call.at);
    call.in.copy(argumentsFrom(call.args, 1), into, call.at);
    return into;
  },
  "Object.create": (call) => {
    const { machine } = call.in;
    const made = only(machine.objectAt(call.at, "created", { name: OBJECT, prototype: first(call) }));
    defineAll(call, made, argument(call.args, 1));
    return made;
  },
  "Object.defineProperty": definesOwn(defineOne("Object.defineProperty", first)),
  "Object.defineProperties": definesOwn((call) => {
    const descriptors = argument(call.args, 1);
    call.in.machine.list(descriptors, "use by a define", call.at);
    defineAll(call, first(call), descriptors);
    return first(call);
  }),
  "Object.prototype.__defineGetter__": defineAccessor("Object.prototype.__defineGetter__", "get"),
  "Object.prototype.__defineSetter__": defineAccessor("Object.prototype.__defineSetter__", "set"),
  "Object.prototype.__lookupGetter__": lookupAccessor("get"),
  "Object.prototype.__lookupSetter__": lookupAccessor("set"),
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
    const keys = keysOf("Object.getOwnPropertyDescriptor", call, 1);
    return join(descriptor(call, keys), only("undefined"));
  },
  "Object.getOwnPropertyDescriptors": (call) => {
    const made = only(call.in.object(call.at, "descriptors"));
    call.in.machine.leadingKeys.lose(names(call, true));
    for (const key of UNKNOWN_KEYS) call.in.machine.define(made, key, descriptor(call, [key]));
    return made;
  },
  "Object.getPrototypeOf": getPrototype,
  "Object.setPrototypeOf": setPrototype(first),
  "Object.keys": (call) => call.in.array(call.at, names(call)),
  "Object.getOwnPropertyNames": (call) => call.in.array(call.at, names(call, true)),
  "Object.getOwnPropertySymbols": (call) => call.in.array(call.at, only("symbol")),
  "Object.values": (call) => call.in.array(call.at, ownValues(call)),
  "Object.entries": (call) => call.in.array(call.at, call.in.pair(call.at, names(call), ownValues(call))),
  "Object.fromEntries": (call) => {
    const { machine } = call.in;
    const made = only(call.in.object(call.at, "from entries"));
    machine.define(made, ANY, machine.elements(machine.iterate(first(call), call.at), call.at));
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
  "Reflect.ownKeys": (call) => call.in.array(call.at, names(call, true), only("symbol")),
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
    machine.leadingKeys.parseJson();
    machine.outside.handOutLoose(argumentsFrom(args, 0));
    const revived = machine.call(
      argument(args, 1),
      machine.outside.anything,
      { listed: [STRING], more: machine.outside.anything },
      at,
    );
    const read = open(Reason.json, at, From.given);
    const isPlain = args.listed.length < 2 && !args.more;
    return join((isPlain && machine.audit?.fresh(read, at)) || read, revived);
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
