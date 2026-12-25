// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9168) The page's classes as a program has them, in JavaScript that is part of `page-library.ts`. */
import { WINDOW } from "../shared/contracts/page-abi.js";
import { VALUE_BRIDGE_PREFIX as B } from "../shared/contracts/value-bridge-abi.js";

/** `instanceof` for a class of the page, and for what the program derives from it. */
export const INSTANCES = {
  member: `  knowInstances(member, object, name);
`,
  helper: `
function knowInstances(member, object, name) {
  Object.defineProperty(member, Symbol.hasInstance, {
    value(value) {
      if (this !== member) return Function.prototype[Symbol.hasInstance].call(this, value);
      return value instanceof PageObject
        ? ask("instance", object.${B}id, name, toPage(value))
        : name === "DOMException" && value instanceof Error && value.${B}dom === true;
    },
  });
}
`,
};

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
      get: () => ask("get", (holder ??= ask("class", object.${B}id, name)).${B}id, key),
    });
}
`,
};

/**
 * For a program that extends classes of the page. An object that the page made gets the prototype of the program's
 * class. The page makes the elements of a custom element's class: when it does so by itself, as for the text of
 * `innerHTML`, it calls the class, whose constructor finds the element in `making`.
 */
export const subclasses = (ofClass: string) => ({
  element: `  if (object.${B}id === ${WINDOW} && /^HTML\\w*Element$/.test(name)) return (elementClasses[name] ??= elementClass(object, name));
`,
  result: `new.target && value instanceof PageObject ? ofClass(value, new.target) : value`,
  prototype: `  member.prototype = prototypeOf(member);
`,
  /** The method \`define\` of the page's registry. */
  define: `  define(...args) { return define(this, ...args); }`,
  helper: `
const prototypeOf = (constructor) =>
  Object.create(PageObject.prototype, { constructor: { value: constructor, configurable: true, writable: true } });

const ofClass = (object, type) => Object.setPrototypeOf(object, type.prototype);

const elementClasses = {};
/** The element that the page is making of each class. */
const making = new Map();

function elementClass(object, name) {
  const member = function () {
    if (new.target === undefined) throw new TypeError("Illegal constructor");
    const element = making.get(new.target) ?? ask("element", numberOf(new.target));
    making.delete(new.target);
    return ofClass(element, new.target);
  };
  member.prototype = prototypeOf(member);
  Object.defineProperty(member, "name", { value: name });
${ofClass}  return member;
}

function elementClassBehind(type) {
  for (let at = type; at !== null; at = Object.getPrototypeOf(at))
    for (const name of Object.keys(elementClasses)) if (elementClasses[name] === at) return name;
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
  ask("define", registry.${B}id, String(name), numberOf(type), toPage(description), toPage(options));
}
`,
});
