// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of the language give and store. A function without a row here gives an open value.
import type ts from "typescript";
import {
  BOOLEAN,
  isPrimitive,
  join,
  keep,
  type Known,
  NONE,
  NUMBER,
  OBJECT,
  objectsOf,
  only,
  open,
  openPart,
  present,
  STRING,
  UNDEFINED,
} from "./known.mts";
import { ANY, argument, type Arguments, argumentsFrom, INDEX, type Key, SYMBOL } from "./objects.mts";
import { type BuiltIns, PROMISE } from "./built-ins.mts";

export interface Call {
  readonly self: Known;
  readonly args: Arguments;
  readonly at: ts.Node;
  readonly in: BuiltIns;
}

export type Row = Known | ((call: Call) => Known);

/** The key of what a Map or Set is asked for. */
export const KEYS = "@@keys";

/** Functions that give one primitive type and store nothing. */
export const RESULTS: readonly (readonly [Known, Record<string, string>])[] = [
  [
    NUMBER,
    {
      "Array.prototype": "indexOf lastIndexOf",
      "String.prototype": "charCodeAt indexOf lastIndexOf localeCompare",
      "Date.prototype":
        "getDate getDay getFullYear getHours getMilliseconds getMinutes getMonth getSeconds getTime getTimezoneOffset getUTCDate getUTCDay getUTCFullYear getUTCHours getUTCMilliseconds getUTCMinutes getUTCMonth getUTCSeconds setTime valueOf",
      Date: "now parse UTC",
      Math: "abs acos acosh asin asinh atan atan2 atanh cbrt ceil clz32 cos cosh exp expm1 floor fround hypot imul log log10 log1p log2 max min pow random round sign sin sinh sqrt tan tanh trunc",
      Number: "parseFloat parseInt",
      "Number.prototype": "valueOf",
      "": "Number parseFloat parseInt",
    },
  ],
  [
    STRING,
    {
      "Array.prototype": "join toString toLocaleString",
      "Function.prototype": "toString",
      "Object.prototype": "toString toLocaleString",
      "Error.prototype": "toString",
      "RegExp.prototype": "toString",
      "Number.prototype": "toExponential toFixed toLocaleString toPrecision toString",
      "BigInt.prototype": "toLocaleString toString",
      "Boolean.prototype": "toString",
      "Symbol.prototype": "toString",
      "Date.prototype": "toDateString toISOString toLocaleDateString toLocaleString toString toUTCString",
      "String.prototype":
        "charAt concat normalize padEnd padStart repeat slice substr substring toLocaleLowerCase toLocaleUpperCase toLowerCase toString toUpperCase trim trimEnd trimStart valueOf",
      String: "fromCharCode fromCodePoint raw",
      "": "String decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape",
    },
  ],
  [
    BOOLEAN,
    {
      "Array.prototype": "includes",
      Array: "isArray",
      "Map.prototype": "delete has",
      "Set.prototype": "delete has",
      "WeakMap.prototype": "delete has",
      "WeakSet.prototype": "delete has",
      "Object.prototype": "hasOwnProperty isPrototypeOf propertyIsEnumerable",
      Object: "hasOwn is isExtensible isFrozen isSealed",
      Number: "isFinite isInteger isNaN isSafeInteger",
      "RegExp.prototype": "test",
      "String.prototype": "endsWith includes startsWith",
      "Boolean.prototype": "valueOf",
      "": "Boolean isFinite isNaN",
    },
  ],
  [UNDEFINED, { console: "debug error info log trace warn", "Map.prototype": "clear", "Set.prototype": "clear" }],
  [only("symbol"), { Symbol: "for", "": "Symbol" }],
  [only("bigint"), { BigInt: "asIntN asUintN", "": "BigInt" }],
  [only("number", "undefined"), { "String.prototype": "codePointAt" }],
  [only("string", "undefined"), { "String.prototype": "at" }],
];

export const first = ({ args }: Call): Known => argument(args, 0);
/** What the array, Map or Set that a method runs on holds. */
const elementsOf = ({ self, at, in: { machine } }: Call): Known => machine.elements(self, at);
const element = (call: Call): Known => join(elementsOf(call), UNDEFINED);

/** ToObject of a value. */
const asObject = (value: Known, at: ts.Node): Known =>
  [...value.types].some(isPrimitive)
    ? join(only(...objectsOf(value)), openPart(value), open("object made of a primitive value", at))
    : value;

/** What a method gives that returns what it runs on. */
const itself = ({ self, at }: Call): Known => asObject(self, at);

/** Calls back with each element, its index or key and the array. */
const each =
  (result: (call: Call, given: Known) => Known, key: (call: Call) => Known = () => NUMBER): Row =>
  (call) => {
    const { args, at } = call;
    const listed = [elementsOf(call), key(call), itself(call)];
    return result(call, call.in.machine.call(argument(args, 0), argument(args, 1), { listed }, at));
  };

const settledElements = (call: Call): Known =>
  call.in.machine.settled(call.in.machine.iterate(first(call), call.at), call.at);

/** What `then` gives: the result of either callback, or the value itself. */
function afterwards({ self, at, in: builtIns }: Call, fulfilled: Known, rejected: Known): Known {
  const { machine } = builtIns;
  const value = machine.settled(self, at);
  const results = [
    machine.call(fulfilled, UNDEFINED, { listed: [value] }, at),
    machine.call(rejected, UNDEFINED, { listed: [join(machine.thrown, builtIns.error(at))] }, at),
  ];
  return builtIns.promise(at, join(value, ...results));
}

/** `catch` and `finally` give what the `then` of another object gives. */
const ownThen = ({ self, at }: Call): Known =>
  [...self.types].every((type) => typeof type !== "string" && type.name === PROMISE)
    ? NONE
    : open("result of a then that is not that of a promise", at);

/** Puts `added` into the array that a method runs on. */
function insert({ self, in: { machine } }: Call, added: Known): void {
  for (const object of objectsOf(self)) {
    object.elements.add(added);
    if (!object.isIterable) machine.store(only(object), "length", NUMBER);
  }
}

/** An element can end up under any other index. */
function reorder(call: Call): void {
  insert(call, elementsOf(call));
  for (const object of objectsOf(call.self)) object.remove(INDEX);
}

/** What the method of a string gives, unless its argument brings a method of its own for it. */
const unlessDelegated =
  (row: (call: Call) => Known): Row =>
  (call) => {
    const { self, args, at } = call;
    const { machine } = call.in;
    const delegates = objectsOf(first(call)).map((object) => {
      const method = machine.read(only(object), SYMBOL, at);
      const own = object.name === "RegExp" ? only(...objectsOf(method)) : method;
      return machine.call(own, only(object), { listed: [self, ...args.listed.slice(1)], more: args.more }, at);
    });
    return join(row(call), ...delegates);
  };

const sameElements: Row = (call) => call.in.array(call.at, elementsOf(call));
const matches = ({ at, in: builtIns }: Call): Known => join(builtIns.match(at), only("null"));

const replace = ({ args, at, in: { machine } }: Call): Known => {
  const more = join(only("string", "number", "undefined"), open("groups of a match", at));
  machine.call(argument(args, 1), UNDEFINED, { listed: [STRING], more }, at);
  return STRING;
};

const reduce: Row = (call) => {
  const { args, at } = call;
  const start = args.listed.length > 1 || args.more ? argument(args, 1) : elementsOf(call);
  const total = call.in.machine.objectAt(at, "total", { name: "" }).elements;
  total.add(start);
  total.add(
    call.in.machine.call(first(call), UNDEFINED, { listed: [total, elementsOf(call), NUMBER, itself(call)] }, at),
  );
  return total;
};

const defineProperty = ({ in: { machine } }: Call, target: Known, key: Key, descriptor: Known, at: ts.Node): void => {
  machine.store(
    target,
    key,
    keep(machine.read(descriptor, "value", at), (type) => type !== "undefined"),
  );
  for (const accessor of ["get", "set"] as const)
    for (const object of objectsOf(target))
      object.define(accessor, key, present(machine.read(descriptor, accessor, at)));
};

function defineAll(call: Call, target: Known, descriptors: Known): void {
  for (const object of objectsOf(descriptors)) {
    for (const key of object.names() ?? ([ANY] as const))
      defineProperty(call, target, key, call.in.machine.read(only(object), key, call.at), call.at);
  }
}

export const ROWS: Record<string, Row> = {
  "Array.prototype.push": (call) => {
    insert(call, argumentsFrom(call.args, 0));
    return NUMBER;
  },
  "Array.prototype.unshift": (call) => {
    reorder(call);
    insert(call, argumentsFrom(call.args, 0));
    return NUMBER;
  },
  "Array.prototype.pop": (call) => {
    reorder(call);
    return element(call);
  },
  "Array.prototype.shift": (call) => {
    reorder(call);
    return element(call);
  },
  "Array.prototype.at": element,
  "Array.prototype.slice": sameElements,
  "Array.prototype.concat": (call) => {
    const added = join(argumentsFrom(call.args, 0), itself(call));
    const lists = keep(added, (type) => typeof type !== "string" && type.isIterable);
    return call.in.array(
      call.at,
      elementsOf(call),
      keep(added, (type) => !lists.types.has(type)),
      call.in.machine.iterate({ types: lists.types }, call.at),
    );
  },
  "Array.prototype.splice": (call) => {
    reorder(call);
    insert(call, argumentsFrom(call.args, 2));
    return call.in.array(call.at, elementsOf(call));
  },
  "Array.prototype.fill": (call) => {
    insert(call, first(call));
    return itself(call);
  },
  "Array.prototype.reverse": (call) => {
    reorder(call);
    return itself(call);
  },
  "Array.prototype.copyWithin": (call) => {
    reorder(call);
    return itself(call);
  },
  "Array.prototype.sort": (call) => {
    reorder(call);
    const listed = [elementsOf(call), elementsOf(call)];
    call.in.machine.call(first(call), UNDEFINED, { listed }, call.at);
    return itself(call);
  },
  "Array.prototype.forEach": each(() => UNDEFINED),
  "Array.prototype.map": each((call, given) => call.in.array(call.at, given)),
  "Array.prototype.filter": each((call) => call.in.array(call.at, elementsOf(call))),
  "Array.prototype.some": each(() => BOOLEAN),
  "Array.prototype.every": each(() => BOOLEAN),
  "Array.prototype.find": each(element),
  "Array.prototype.findLast": each(element),
  "Array.prototype.findIndex": each(() => NUMBER),
  "Array.prototype.findLastIndex": each(() => NUMBER),
  "Array.prototype.reduce": reduce,
  "Array.prototype.reduceRight": reduce,
  "Array.prototype.values": (call) => call.in.iterator(call.at, elementsOf(call)),
  "Array.prototype.keys": (call) => call.in.iterator(call.at, NUMBER),
  "Array.prototype.entries": (call) => call.in.iterator(call.at, call.in.array(call.at, NUMBER, elementsOf(call))),
  "Array.from": (call) => {
    const { args, at } = call;
    const given = join(call.in.machine.iterate(first(call), at), call.in.machine.elements(first(call), at));
    const mapper = argument(args, 1);
    const isMapped = mapper.open || objectsOf(mapper).length > 0;
    return call.in.array(
      at,
      isMapped ? call.in.machine.call(mapper, UNDEFINED, { listed: [given, NUMBER] }, at) : given,
    );
  },
  "Array.of": (call) => call.in.array(call.at, argumentsFrom(call.args, 0)),
  "String.prototype.split": unlessDelegated((call) => call.in.array(call.at, only("string", "undefined"))),
  "String.prototype.search": unlessDelegated(() => NUMBER),
  "String.prototype.match": unlessDelegated(matches),
  "String.prototype.matchAll": unlessDelegated(({ at, in: builtIns }) => builtIns.iterator(at, builtIns.match(at))),
  "String.prototype.replace": unlessDelegated(replace),
  "String.prototype.replaceAll": unlessDelegated(replace),
  "RegExp.prototype.exec": matches,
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
      const { elements } = machine.objectAt(at, role, { name: "" });
      elements.add(value);
      return elements;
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
  "Map.prototype.get": element,
  "Map.prototype.set": (call) => {
    call.in.machine.store(call.self, KEYS, first(call));
    for (const { elements } of objectsOf(call.self)) elements.add(argument(call.args, 1));
    return call.self;
  },
  "Map.prototype.forEach": each(
    () => UNDEFINED,
    ({ self, at, in: { machine } }) => machine.read(self, KEYS, at),
  ),
  "Set.prototype.add": (call) => {
    for (const { elements } of objectsOf(call.self)) elements.add(first(call));
    return call.self;
  },
  "Set.prototype.forEach": each(() => UNDEFINED, elementsOf),
  "Promise.resolve": (call) => {
    const promises = objectsOf(first(call)).filter(({ name }) => name === PROMISE);
    return join(call.in.promise(call.at, first(call)), only(...promises));
  },
  "Promise.reject": (call) => {
    call.in.machine.thrown.add(first(call));
    return call.in.promise(call.at, NONE);
  },
  "Promise.all": (call) => call.in.promise(call.at, call.in.array(call.at, settledElements(call))),
  "Promise.race": (call) => call.in.promise(call.at, settledElements(call)),
  "Promise.any": (call) => call.in.promise(call.at, settledElements(call)),
  "Promise.prototype.then": (call) => afterwards(call, argument(call.args, 0), argument(call.args, 1)),
  "Promise.prototype.catch": (call) => join(afterwards(call, UNDEFINED, first(call)), ownThen(call)),
  "Promise.prototype.finally": (call) => {
    call.in.machine.call(first(call), UNDEFINED, { listed: [] }, call.at);
    return join(call.in.promise(call.at, call.self), ownThen(call));
  },
  "Object.assign": (call) => {
    const { args, at } = call;
    for (const source of objectsOf(argumentsFrom(args, 1))) call.in.copy(only(source), first(call), at);
    if (argumentsFrom(args, 1).types.has("string")) call.in.machine.store(first(call), INDEX, STRING);
    if (argumentsFrom(args, 1).open) call.in.machine.store(first(call), ANY, argumentsFrom(args, 1));
    return asObject(first(call), at);
  },
  "Object.create": (call) => {
    const { machine } = call.in;
    const made = only(machine.objectAt(call.at, "created", { name: OBJECT, prototype: first(call) }));
    defineAll(call, made, argument(call.args, 1));
    return made;
  },
  "Object.defineProperty": (call) => {
    for (const key of call.in.keysAt(call.at, 1, argument(call.args, 1)))
      defineProperty(call, first(call), key, argument(call.args, 2), call.at);
    return first(call);
  },
  "Object.defineProperties": (call) => {
    defineAll(call, first(call), argument(call.args, 1));
    return first(call);
  },
  "Object.freeze": first,
  "Object.seal": first,
  "Object.preventExtensions": first,
  "Object.getPrototypeOf": (call) => {
    const above = objectsOf(first(call)).map(({ prototypes }) => prototypes);
    const isPlain = [...first(call).types].some((type) => typeof type === "string");
    const other = isPlain ? open("prototype of a primitive value", call.at) : NONE;
    return join(only("null"), openPart(first(call)), other, ...above);
  },
  "Object.setPrototypeOf": (call) => {
    for (const { prototypes } of objectsOf(first(call))) prototypes.add(argument(call.args, 1));
    return first(call);
  },
  "Object.keys": (call) => call.in.array(call.at, STRING),
  "Object.getOwnPropertyNames": (call) => call.in.array(call.at, STRING),
  "Object.values": (call) => call.in.array(call.at, call.in.machine.read(first(call), ANY, call.at)),
  "JSON.stringify": (call) => {
    call.in.readAll(first(call), call.at);
    call.in.machine.outside.giveToBuiltIn(argument(call.args, 1));
    return only("string", "undefined");
  },
};
