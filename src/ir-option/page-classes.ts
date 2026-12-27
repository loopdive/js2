// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9613) The page's classes as a program has them, in JavaScript that is part of `page-library.ts`. */
import { operation, TAG, WINDOW } from "../shared/contracts/page-abi.js";
import { VALUE_BRIDGE_PREFIX as B } from "../shared/contracts/value-bridge-abi.js";

/** `instanceof` for a class of the page, and for what the program derives from it. */
export const INSTANCES = {
  member: `  knowInstances(member, object, name);
`,
  helper: `
function knowInstances(member, object, name) {
  Object.defineProperty(member, Symbol.hasInstance, {
    value(value) {
      const isPrototype = value instanceof PageObject && value.${B}id === undefined;
      if (this !== member || isPrototype) return Function.prototype[Symbol.hasInstance].call(this, value);
      return value instanceof PageObject
        ? askOne(${operation("instance")}, object.${B}id, name, toPage(value))
        : name === "DOMException" && value instanceof Error && value.${B}dom === true;
    },
  });
}
`,
  /** The page's errors arrive as the program's, but for the class that only the page has. */
  error: `  if (dom) Object.defineProperty(error, "${B}dom", { value: true });
`,
};

/**
 * For a program that uses prototypes. Each prototype of the page has one here, with its class and those of the known
 * members that are its own, so that a change to it reaches the objects of its class and no others. Programs that
 * look up names at run time use the proxy for missing members. Other programs keep the accessors on the shared
 * `PageObject.prototype` for objects without a class, and for members that an object has itself.
 */
export const PROTOTYPES = {
  /** A class of the page's window is the same function at each read. */
  known: `  const isClass = object.${B}id === ${WINDOW} && /^[A-Z]/.test(name);
  if (isClass && classes.has(name)) return classes.get(name);
`,
  member: `  if (isClass) becomeClass(member, name);
  else member.prototype = PageObject.prototype;
`,
  toPage: `  if (value instanceof PageObject && value.${B}id === undefined) return pagePrototype(value);
`,
  helper: (hasNames: boolean): string => `
const classes = new Map();
const prototypes = [];

/** The prototype of the page's object \`id\`, or the one that its class \`name\` gives to instances. */
function prototypeOf(id, name) {
  const number = askEmpty(${operation("prototype")}, id, name);
  return number === null ? PageObject.prototype : (prototypes[number] ?? addPrototype(number));
}

function addPrototype(number) {
  const prototype = Object.create(prototypeOf(number, ""));
  prototypes[number] = prototype;
  const [className, methods, others] = askEmpty(${operation("members")}, number, "");
  for (const name of methods) addMember(prototype, name, true, number);
  for (const name of others) addMember(prototype, name, false);
  if (className !== "") {
    const value = method({ ${B}id: ${WINDOW} }, className);
    Object.defineProperty(prototype, "constructor", { value, writable: true, configurable: true });
  }
  return prototype;
}

/** Some of the page's objects have a method under \`name\`, others a value. */
function addMember(prototype, name, isMethod, owner) {
  if (name === "constructor") return;
  const known = ${hasNames ? "memberOf(prototype, name, owner)" : "Object.getOwnPropertyDescriptor(PageObject.prototype, name)"};
  if (known === undefined) return;
  const isOther = isMethod && known.get !== undefined;
  const member = isOther ? { value: methodNamed(name), writable: true, configurable: true } : known;
  Object.defineProperty(prototype, name, member);
}

/** What stands on the way to the page for a prototype, also for that of the program's own class. */
function pagePrototype(prototype) {
  let at = prototype;
  while (at !== PageObject.prototype && !prototypes.includes(at)) at = Object.getPrototypeOf(at);
  return at === PageObject.prototype ? null : new PageObject(prototypes.indexOf(at));
}

function becomeClass(member, name) {
  classes.set(name, member);
  Object.defineProperty(member, "name", { value: name });
  member.prototype = prototypeOf(${WINDOW}, name);
}
`,
};

/**
 * `'name' in X.prototype` is how a program asks what its page can do. The last prototype loses a name that none of
 * the asked classes has. Its objects get by without: a program that looks for names asks the page about each.
 */
export const probes = (probed: ReadonlyMap<string, ReadonlySet<string>>): string => `
const lacks = (type, member) => {
  if (!askEmpty(${operation("has")}, ${WINDOW}, type)) return true;
  const prototype = askEmpty(${operation("prototype")}, ${WINDOW}, type);
  return prototype === null || !askEmpty(${operation("has")}, prototype, member);
};
for (const [member, types] of ${JSON.stringify([...probed].map(([member, types]) => [member, [...types]]))})
  if (types.every((type) => lacks(type, member))) delete PageObject.prototype[member];
`;

/** What the page's classes have themselves. */
export const STATICS = {
  member: `  addStatics(member, object, name);
`,
  helper: (statics: ReadonlyMap<string, ReadonlySet<string>>): string => `
const statics = ${JSON.stringify(Object.fromEntries([...statics].map(([name, keys]) => [name, [...keys]])))};
function addStatics(member, object, name) {
  if (!Object.hasOwn(statics, name)) return;
  let holder;
  for (const key of statics[name])
    Object.defineProperty(member, key, {
      configurable: true,
      set: (value) => Object.defineProperty(member, key, { value, writable: true, enumerable: true, configurable: true }),
      get: () => askEmpty(${operation("get")}, (holder ??= askEmpty(${operation("class")}, object.${B}id, name)).${B}id, key),
    });
}
`,
};

/**
 * For a program that extends classes of the page. An object that the page made gets the prototype of the program's
 * class. The page makes the elements of a custom element's class: when it does so by itself, as for the text of
 * `innerHTML`, it calls the class, whose constructor finds the element in `making`.
 */
export const SUBCLASSES = {
  element: `  if (isClass && /^HTML\\w*Element$/.test(name)) return elementClass(object, name);
`,
  result: `new.target && value instanceof PageObject ? become(value, new.target) : value`,
  /** The method \`define\` of the page's registry. */
  define: `
  define(...args) { return define(this, ...args); }`,
  helper: (memberSetup: string): string => `
const become = (object, type) => Object.setPrototypeOf(object, type.prototype);

const elementNames = new Map();
/** The element that the page is making of each class. */
const making = new Map();

function elementClass(object, name) {
  const member = function () {
    if (new.target === undefined) throw new TypeError("Illegal constructor");
    const element = making.get(new.target) ?? askEmpty(${operation("element")}, numberOf(new.target), "");
    making.delete(new.target);
    return become(element, new.target);
  };
${memberSetup}  becomeClass(member, name);
  elementNames.set(member, name);
  return member;
}

function elementClassBehind(type) {
  for (let at = type; at !== null; at = Object.getPrototypeOf(at))
    if (elementNames.has(at)) return elementNames.get(at);
  throw new TypeError("The class does not extend HTMLElement");
}

const REACTIONS = [
  "connectedCallback", "disconnectedCallback", "adoptedCallback", "attributeChangedCallback", "connectedMoveCallback",
];
const FORM_REACTIONS = [
  "formAssociatedCallback", "formResetCallback", "formDisabledCallback", "formStateRestoreCallback",
];

function define(registry, name, type, options) {
  const reactions = {};
  const add = (names) => {
    for (const name of names) if (type.prototype[name] !== undefined) reactions[name] = type.prototype[name];
  };
  const base = elementClassBehind(type);
  add(REACTIONS);
  const observed = reactions.attributeChangedCallback && type.observedAttributes;
  const forForms = Boolean(type.formAssociated);
  if (forForms) add(FORM_REACTIONS);
  const make = (element) => {
    making.set(type, element);
    try {
      new type();
    } finally {
      making.delete(type);
    }
  };
  const description = { base, make, reactions, observed: observed ? [...observed].map(String) : [], forForms };
  ask(${operation("define")}, registry.${B}id, String(name), [numberOf(type), toPage(description), toPage(options)]);
}
`,
};

/** An object that listens gets the call itself, with the `handleEvent` it has then. */
export const LISTENERS = {
  toPage: `  if (typeof value.handleEvent === "function") return new Tagged(${TAG.listener}, numberOf(value));
`,
  called: `typeof called === "function" ? called.apply(self, args) : called.handleEvent(...args)`,
  /** Any object of the program can hold the options of a listener: lit passes the listener itself. */
  options: `  if ((name === "addEventListener" || name === "removeEventListener") && args.length > 2) args[2] = listenerOptions(args[2]);
`,
  helper: `
function listenerOptions(options) {
  if ((typeof options !== "object" && typeof options !== "function") || options === null) return options;
  const copy = {};
  for (const name of ["capture", "once", "passive", "signal"]) {
    const value = options[name];
    if (value !== undefined) copy[name] = value;
  }
  return copy;
}
`,
};
