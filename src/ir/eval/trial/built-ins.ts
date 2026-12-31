// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The built-in functions of a trial run: those that programs put texts together with. */
import { TYPED_ARRAY_NAMES } from "../../../shared/contracts/value-bridge-abi.js";
import { WORKER_THREADS_GLOBAL } from "../../../shared/contracts/thread-host.js";
import { CREATE_REALM_ENTRY } from "../../program/host-realm-entry.js";
import { MAX_ROUNDS, MAX_TEXT } from "./limits.js";
import { computed } from "./operators.js";
import {
  BuiltIn,
  Fn,
  isPrimitive,
  List,
  Obj,
  type Primitive,
  Regex,
  truth,
  type Unknown,
  UNKNOWN,
  type Value,
} from "./values.js";

/** What a built-in asks of the run. */
export interface Caller {
  call(callee: Value, args: readonly Value[], receiver?: Value): Value;
  /** ToString; it may run code of the program. */
  text(value: Value): string | Unknown;
  /** Counts work that no statement or expression of the program stands for. */
  step(count: number): void;
  /** The lists that are being joined. */
  readonly joining: Set<List>;
}

/** The globals whose functions or names are known, those that make functions of texts, and the one that makes a realm. */
const GLOBALS: ReadonlySet<string> = new Set(
  "eval Function String Number Boolean Object Array JSON Math Reflect Symbol ShadowRealm parseInt parseFloat escape unescape encodeURIComponent decodeURIComponent"
    .split(" ")
    .concat(TYPED_ARRAY_NAMES, CREATE_REALM_ENTRY, WORKER_THREADS_GLOBAL),
);

export const builtInGlobal = (name: string): Value => (GLOBALS.has(name) ? new BuiltIn(name) : UNKNOWN);

/** The global object of another realm that the test host makes, and what stands before the names of its members. */
export const OTHER_REALM = "%realm%";

/** A ShadowRealm, and what stands before the names of its members. */
export const SHADOW_REALM = "%shadow realm%";

/** The globals of {@link GLOBALS} that are no functions, and so have no name. */
const NAMESPACES: ReadonlySet<string> = new Set(["JSON", "Math", "Reflect", WORKER_THREADS_GLOBAL]);

/** The name of the function that `path` leads to; unknown where that may be no function. */
export const builtInName = (path: string): Value => {
  const name = path.slice(path.lastIndexOf(".") + 1);
  return GLOBALS.has(name) && !NAMESPACES.has(name) ? name : UNKNOWN;
};

/** Methods of strings that only read primitives. */
const STRING_METHODS: ReadonlySet<string> = new Set(
  "at charAt charCodeAt codePointAt concat endsWith includes indexOf lastIndexOf normalize padEnd padStart repeat replace replaceAll slice split startsWith substr substring toLowerCase toString toUpperCase trim trimEnd trimStart valueOf".split(
    " ",
  ),
);

type ListMethod = (list: List, args: readonly Value[], caller: Caller) => Value;

const each = (list: List, args: readonly Value[], caller: Caller): Value[] =>
  list.elements.map((element, index) => caller.call(args[0], [element, index, list], args[1]));

/** The elements of the lists among `values`, and the other values: one level of `flat`. */
const flattened = (values: readonly Value[]): Value[] =>
  values.flatMap<Value>((value) => (value instanceof List ? value.elements : [value]));

const LIST_METHODS: Readonly<Record<string, ListMethod>> = {
  concat: ({ elements }, args) => new List([...elements, ...flattened(args)]),
  entries: ({ elements }) => new List(elements.map((element, index) => new List([index, element]))),
  filter: (list, args, caller) => {
    const kept = each(list, args, caller);
    return new List(list.elements.filter((_, index) => truth(kept[index]) !== false));
  },
  flat: ({ elements }) => new List(flattened(elements)),
  flatMap: (list, args, caller) => new List(flattened(each(list, args, caller))),
  forEach: (list, args, caller) => {
    each(list, args, caller);
    return undefined;
  },
  includes: ({ elements }, [value]) =>
    value === UNKNOWN || (elements.includes(UNKNOWN) && !elements.includes(value)) ? UNKNOWN : elements.includes(value),
  join: (list, [separator], caller) => joined(list, separator === undefined ? "," : caller.text(separator), caller),
  keys: ({ elements }) => new List(elements.map((_, index) => index)),
  map: (list, args, caller) => new List(each(list, args, caller)),
  pop: ({ elements }) => elements.pop(),
  push: ({ elements }, args) => (elements.length < MAX_TEXT ? elements.push(...args) : UNKNOWN),
  reduce: ({ elements }, args, caller) => {
    const rest = args.length > 1 ? elements : elements.slice(1);
    return rest.reduce<Value>(
      (sum, element) => caller.call(args[0], [sum, element]),
      args.length > 1 ? args[1] : elements[0],
    );
  },
  reverse: (list) => {
    list.elements.reverse();
    return list;
  },
  shift: ({ elements }) => elements.shift(),
  slice: ({ elements }, args) =>
    args.every(isPrimitive)
      ? (computed(() => new List(elements.slice(...(args as readonly number[])))) as Value)
      : UNKNOWN,
  toString: (list: List, _: readonly Value[], caller: Caller) => joined(list, ",", caller),
  unshift: ({ elements }, args) => elements.unshift(...args),
  values: ({ elements }) => new List([...elements]),
};

/** `list.join(separator)`; a list inside itself is empty there, as in the engines. */
export function joined(list: List, separator: string | Unknown, caller: Caller): string | Unknown {
  if (caller.joining.has(list)) return "";
  caller.joining.add(list);
  const text = joinedElements(list, separator, caller);
  caller.joining.delete(list);
  return text;
}

function joinedElements(list: List, separator: string | Unknown, caller: Caller): string | Unknown {
  caller.step(list.elements.length);
  if (separator === UNKNOWN || separator.length * list.elements.length > MAX_TEXT) return UNKNOWN;
  const texts: string[] = [];
  for (const element of list.elements) {
    const text = element === undefined || element === null ? "" : caller.text(element);
    if (text === UNKNOWN) return UNKNOWN;
    texts.push(text);
  }
  return computed(() => texts.join(separator));
}

/** The call of the method `name` of `receiver`; unknown where no rule says what it does. */
export function callMethod(receiver: Value, name: string, args: readonly Value[], caller: Caller): Value {
  if (receiver instanceof List && Object.hasOwn(LIST_METHODS, name)) {
    caller.step(receiver.elements.length);
    return LIST_METHODS[name]!(receiver, args, caller);
  }
  if ((receiver instanceof Fn || receiver instanceof Regex) && name === "toString") return caller.text(receiver);
  if (receiver instanceof Obj && name === "hasOwnProperty" && typeof args[0] === "string")
    return receiver.members.has(args[0]);
  if (receiver === null || receiver === undefined || !isPrimitive(receiver)) return UNKNOWN;
  if (typeof receiver === "string" && STRING_METHODS.has(name)) return callOfString(receiver, name, args, caller);
  return typeof receiver !== "string" && name === "toString" && args.every(isPrimitive)
    ? computed(() => (receiver as number).toString(args[0] as number | undefined))
    : UNKNOWN;
}

function callOfString(receiver: string, name: string, args: readonly Value[], caller: Caller): Value {
  caller.step(receiver.length >> 6);
  const [pattern, replacer] = args;
  if (name.startsWith("replace") && replacer instanceof Fn && typeof pattern === "string") {
    const by = caller.text(caller.call(replacer, [pattern, receiver.indexOf(pattern), receiver]));
    if (by === UNKNOWN) return UNKNOWN;
    // `$` has no meaning in what a function answers.
    return callOfString(receiver, name, [pattern, by.replaceAll("$", "$$$$")], caller);
  }
  if (!args.every(isPrimitive) || (name === "repeat" && Number(pattern) * receiver.length > MAX_TEXT)) return UNKNOWN;
  const method = String.prototype[name as "concat"] as (...given: unknown[]) => Primitive | string[];
  const value = computed(() => method.apply(receiver, [...args]));
  return Array.isArray(value) ? new List(value) : (value as Primitive);
}

type Pure = (...args: never[]) => Primitive;

const PURE: Readonly<Record<string, Pure>> = {
  Boolean,
  Number,
  parseFloat,
  parseInt,
  escape,
  unescape,
  encodeURIComponent,
  decodeURIComponent,
  "Math.floor": Math.floor,
  "Math.max": Math.max,
  "Math.min": Math.min,
  "Math.pow": Math.pow,
  "String.fromCharCode": String.fromCharCode,
  "String.fromCodePoint": String.fromCodePoint,
};

type Reader = (args: readonly Value[], caller: Caller) => Value;

/** What `of` makes of each member of `value` that a loop over its keys sees. */
export const membersOf = (value: Value, of: (key: string, value: Value) => Value): List | Unknown => {
  if (value instanceof List) return new List(value.elements.map((element, index) => of(String(index), element)));
  return value instanceof Obj ? new List(value.named().map(([key, member]) => of(key, member))) : UNKNOWN;
};

const READERS: Readonly<Record<string, Reader>> = {
  ShadowRealm: () => new BuiltIn(SHADOW_REALM),
  [CREATE_REALM_ENTRY]: () => new BuiltIn(OTHER_REALM),
  String: (args, caller) => (args.length === 0 ? "" : caller.text(args[0])),
  Object: ([value]) => (value === undefined || value === null ? new Obj() : value),
  Array: (args) => {
    const [length] = args;
    if (args.length !== 1 || typeof length !== "number") return new List([...args]);
    return length <= MAX_TEXT ? (computed(() => new List(new Array(length).fill(undefined))) as Value) : UNKNOWN;
  },
  "Array.from": ([list, map], caller) => {
    const length = list instanceof Obj && list.members.get("length");
    const whole = wholeList(list, caller);
    const hasLength = Number.isInteger(length) && Number(length) >= 0 && Number(length) <= MAX_ROUNDS;
    if (whole === UNKNOWN && !hasLength) return UNKNOWN;
    const elements = whole === UNKNOWN ? new List(Array(Number(length)).fill(undefined)) : whole;
    return map === undefined ? elements : new List(each(elements, [map], caller));
  },
  "Array.isArray": ([value]) => (value === UNKNOWN ? UNKNOWN : value instanceof List),
  "Array.of": (args) => new List([...args]),
  "JSON.stringify": ([value, ...rest]) => {
    const isKnown = value instanceof List ? value.elements.every(isPrimitive) : isPrimitive(value);
    return isKnown && rest.length === 0
      ? computed(() => JSON.stringify(value instanceof List ? value.elements : value))
      : UNKNOWN;
  },
  "Object.assign": ([target, ...sources]) => {
    if (target instanceof Obj)
      for (const source of sources)
        if (source instanceof Obj) for (const [key, value] of source.members) target.members.set(key, value);
    return target;
  },
  "Object.create": () => new Obj(),
  "Object.entries": ([value]) => membersOf(value, (key, member) => new List([key, member])),
  "Object.freeze": ([value]) => value,
  // Of a function only its kind is asked for, by the `constructor` of its prototype.
  "Object.getPrototypeOf": ([value]) => (value instanceof Fn ? new Fn(value.node, value.scope) : UNKNOWN),
  "Object.keys": ([value]) => membersOf(value, (key) => key),
  "Object.values": ([value]) => membersOf(value, (_, member) => member),
  "Reflect.apply": ([callee, receiver, args], caller) =>
    args instanceof List ? caller.call(callee, args.elements, receiver) : UNKNOWN,
  // The object that a function of the program makes is not known.
  "Reflect.construct": ([callee, args], caller) => {
    const made = args instanceof List ? caller.call(callee, args.elements) : UNKNOWN;
    return callee instanceof BuiltIn ? made : UNKNOWN;
  },
};

/** The values that a loop over `value` takes; those of an iterator are made when they are asked for. */
export function iterated(value: Value, caller: Caller): Iterable<Value> | Unknown {
  if (value instanceof List) return [...value.elements];
  if (typeof value === "string") return value;
  const make = value instanceof Obj ? value.members.get(Symbol.iterator) : undefined;
  const iterator = make instanceof Fn ? caller.call(make, [], value) : undefined;
  const next = iterator instanceof Obj ? iterator.members.get("next") : undefined;
  return next instanceof Fn ? handedOut(() => caller.call(next, [], iterator)) : UNKNOWN;
}

/** What `next` hands out until it says that it is done, or what it says is not known. */
function* handedOut(next: () => Value): Generator<Value> {
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const result = next();
    const members = result instanceof Obj ? result.members : undefined;
    const isDone = members && truth(members.get("done"));
    if (!isDone) yield isDone === undefined ? UNKNOWN : members?.get("value");
    if (isDone !== false) return;
  }
  yield UNKNOWN;
}

/** All that `value` hands out; unknown where an iterator does not say that it is done. */
export function wholeList(value: Value, caller: Caller): List | Unknown {
  if (value instanceof List) return value;
  const values = iterated(value, caller);
  if (values === UNKNOWN) return UNKNOWN;
  const elements = [...values];
  return elements.at(-1) === UNKNOWN ? UNKNOWN : new List(elements);
}

export function callBuiltIn(path: string, args: readonly Value[], caller: Caller): Value {
  if (Object.hasOwn(READERS, path)) return READERS[path]!(args, caller);
  if (Object.hasOwn(PURE, path) && args.every(isPrimitive)) return computed(() => PURE[path]!(...(args as never[])));
  return callUnknown(args, caller);
}

/** The call of a function that is not known: it may call those it gets. */
export function callUnknown(args: readonly Value[], caller: Caller): Value {
  for (const value of args) if (value instanceof Fn) caller.call(value, []);
  return UNKNOWN;
}
