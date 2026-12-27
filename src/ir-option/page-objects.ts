// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The page's objects as a program has them, in JavaScript that is part of `page-library.ts`. */
import { operation } from "../shared/contracts/page-abi.js";
import { VALUE_BRIDGE_PREFIX as B } from "../shared/contracts/value-bridge-abi.js";

/** Read an assigned method as a property. A write to it may shadow a method on this receiver. */
export type MemberKind = "method" | "property" | "assignedMethod";

interface ObjectNeeds {
  /** The names that objects of a page have. */
  readonly members: ReadonlyMap<string, MemberKind>;
  /** The members of the class of the page's objects. */
  readonly accessors: string;
  /** The members of that class whose keys are symbols. */
  readonly symbols: string;
  /** Whether the program finds members by names that it only has at run time. */
  readonly hasNames: boolean;
  /** Whether it uses the prototypes of the page's classes. */
  readonly hasPrototypes: boolean;
}

/** Without prototypes nothing but the page's own object says what a name stands for. */
const WITHOUT_PROTOTYPES = {
  isAdded: "const isAdded = Object.hasOwn;",
  removed: "false",
  found: "",
  set: "",
};

/** What the program puts into a prototype or a class of its own stands for the page's member. */
const WITH_PROTOTYPES = {
  isAdded: `const ofPage = Object.getOwnPropertyDescriptors(PageObject.prototype);
const declaredBy = new Map();
const methodHolders = new Map();
/** Keep the template out of the chain once an actual prototype provides the member. */
function memberOf(prototype, key, owner) {
  if (!Object.hasOwn(ofPage, key)) return undefined;
  let holders = declaredBy.get(key);
  if (!holders) {
    holders = [];
    declaredBy.set(key, holders);
    delete PageObject.prototype[key];
  }
  holders.push(prototype);
  // A method exposed by a delete belongs to its declaring prototype, even though the page still has the override.
  // Leave the program's own methods (customElements.define) in place.
  if (owner !== undefined && written.has(key)) {
    const value = function (...args) { return run(${operation("call")}, this, key, args, owner); };
    methodHolders.set(value, prototype);
    return { value, writable: true, configurable: true };
  }
  return ofPage[key];
}

/** The page still has its original member after a program deletes its copy. */
function removedFrom(target, key) {
  const holders = declaredBy.get(key);
  return holders !== undefined && holders.some((holder) => Object.prototype.isPrototypeOf.call(holder, target))
    && askAbout(${operation("owns")}, target, key) === undefined;
}

function isAdded(target, key) {
  let holder = target;
  while (!Object.hasOwn(holder, key)) holder = Object.getPrototypeOf(holder);
  if (holder === Object.prototype) return false;
  const now = Object.getOwnPropertyDescriptor(holder, key);
  if (methodHolders.get(now.value) === holder) return false;
  return now.value !== ofPage[key]?.value || now.get !== ofPage[key]?.get;
}`,
  removed: "removedFrom(target, key)",
  // The member asks the page itself, unless the program put another one there.
  found: `    if (key in target && written.has(key) && !(written.get(key) && isStore(target))) {
      const value = Reflect.get(target, key, receiver);
      // A host own method also takes precedence over an inherited Object.prototype method such as toString.
      if ((methodHolders.has(value) || Object.hasOwn(Object.prototype, key)) && !isAdded(target, key)
          && askAbout(${operation("owns")}, target, key) !== undefined)
        return askAbout(${operation("get")}, target, key);
      return value;
    }
`,
  set: `    if (key in target && written.has(key) && !written.get(key)) return Reflect.set(target, key, value, receiver);
`,
};

const created = (hasPrototypes: boolean): string =>
  hasPrototypes ? "Object.setPrototypeOf(new PageObject(id), prototype)" : "new PageObject(id)";

/** Functions that call the page's method `name` of their `this`, which is never the global object. */
const METHODS = `
const methods = new Map();
function methodNamed(name) {
  "use strict";
  let known = methods.get(name);
  if (known === undefined) {
    known = function (...args) { return run(${operation("call")}, this, name, args); };
    methods.set(name, known);
  }
  return known;
}
`;

/** The names that the program writes out are accessors, which cost nothing else. */
const byWrittenName = ({ accessors, symbols, hasPrototypes }: ObjectNeeds): string => `
class PageObject {
  constructor(id) { this.${B}id = id; }
${accessors}
${symbols}}

const pageObject = (id, prototype) => ${created(hasPrototypes)};
`;

/** About a name that it has only at run time the program asks the page, through a proxy. */
function byAnyName({ members, accessors, symbols, hasPrototypes }: ObjectNeeds): string {
  const { isAdded, found, set, removed } = hasPrototypes ? WITH_PROTOTYPES : WITHOUT_PROTOTYPES;
  // With prototypes the generated methods were already tried. A remaining host own value may be non-callable.
  const methodFallback = hasPrototypes ? "" : "written.get(key) && !isStore(target) ? methodNamed(key) : ";
  return `
class PageObject {
  constructor(id) { Object.defineProperty(this, "${B}id", { value: id }); }
${hasPrototypes ? accessors : ""}
${symbols}}

/** True for a method, false for a property, null for a method that needs the page's answer on reads and writes. */
const written = new Map(${JSON.stringify([...members].map(([name, kind]) => [name, kind === "assignedMethod" ? null : kind === "method"]))});

/** Whether the program gave \`key\` to the object. */
${isAdded}

/** Whether the page has no say about \`key\`: the program added it, it is a symbol, or every object has the same. */
const isKept = (target, key) =>
  typeof key === "symbol" ||
  (key in target ? (key !== "toString" && !written.has(key)) || isAdded(target, key) : ${removed});

const askAbout = (operation, target, key) => askEmpty(operation, target.${B}id, key);

/** Whether each object keeps a value under any name, so that an entry may have the name of a method. */
const stores = [];
const isStore = (target) => (stores[target.${B}id] ??= askOne(${operation("takes")}, target.${B}id, "", true));

/** The target has the number of the page's object and the properties that the program added. */
const traps = {
  get(target, key, receiver) {
${found}    if (isKept(target, key)) return Reflect.get(target, key, receiver);
    return ${methodFallback}askAbout(${operation("get")}, target, key);
  },
  set(target, key, value, receiver) {
${set}    const isOfPage = !isKept(target, key) && ((written.get(key) === false && !isOwn(value)) || askAbout(${operation("takes")}, target, key));
    if (!isOfPage) {
      // A host descriptor seen through the proxy is not a descriptor on its target. A local shadow starts configurable.
      if (!(key in target) && receiver === objects[target.${B}id]) return Reflect.set(target, key, value);
      return Reflect.set(target, key, value, receiver);
    }
    askOne(${operation("set")}, target.${B}id, key, toPage(value));
    return true;
  },
  has: (target, key) => (isKept(target, key) ? key in target : askAbout(${operation("has")}, target, key)),
  deleteProperty(target, key) {
    const isCovered = isKept(target, key);
    const isDeleted = Reflect.deleteProperty(target, key);
    return typeof key === "symbol" ? isDeleted : isDeleted && askOne(${operation("delete")}, target.${B}id, key, isCovered);
  },
  ownKeys: (target) => [...new Set([...askAbout(${operation("keys")}, target, ""), ...Reflect.ownKeys(target)])],
  getOwnPropertyDescriptor(target, key) {
    if (isKept(target, key)) return Reflect.getOwnPropertyDescriptor(target, key);
    const own = askAbout(${operation("owns")}, target, key);
    if (own === undefined) return undefined;
    // Inspecting a descriptor, including through Object.hasOwn, cannot run a getter.
    if (Array.isArray(own)) return {
      get: own[1] ? function () { return askAbout(${operation("get")}, target, key); } : undefined,
      set: own[2] ? function (value) { askOne(${operation("set")}, target.${B}id, key, toPage(value)); } : undefined,
      enumerable: own[0], configurable: true
    };
    return { value: askAbout(${operation("get")}, target, key), writable: true, enumerable: own, configurable: true };
  },
};

const pageObject = (id, prototype) => new Proxy(${created(hasPrototypes)}, traps);
`;
}

/** How a program finds the members of the page's objects. */
export const pageObjects = (needs: ObjectNeeds): string =>
  (needs.hasNames || needs.hasPrototypes ? METHODS : "") + (needs.hasNames ? byAnyName(needs) : byWrittenName(needs));
