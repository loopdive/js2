// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — which built-ins a library reads after it has started, in node. The library has a realm of its own, and its callers live
// in the realm of the test. So the prototypes behind the objects of a caller are not watched, only those of the library.
import { createContext, runInContext } from "node:vm";

const LIBRARY = "library.js";

/** The prototypes whose own prototype can be replaced by a watcher. Object.prototype cannot, so names stand in for it. */
const WATCHED_BEHIND = ["Array", "String", "Function"];

export interface BuiltInUse {
  /** The text of the line of the library. */
  readonly line: string;
  /** For example `Array.prototype.at`. */
  readonly property: string;
}

/** The place in the code from which `callee` was called. */
function callSite(callee: Function): NodeJS.CallSite | undefined {
  const { prepareStackTrace, stackTraceLimit } = Error;
  Error.prepareStackTrace = (_, [site]) => site;
  Error.stackTraceLimit = 1;
  const place: { stack?: NodeJS.CallSite } = {};
  Error.captureStackTrace(place, callee);
  const site = place.stack;
  Error.prepareStackTrace = prepareStackTrace;
  Error.stackTraceLimit = stackTraceLimit;
  return site;
}

/**
 * Runs the script `library`, whose completion value holds its public types, then `use` with that value and the globals of the
 * realm. Returns every place in `library` that read or wrote a property of a built-in, of a public type or of the global object
 * while `use` ran.
 */
export function builtInUses(library: string, use: (types: any, globals: any) => void): BuiltInUse[] {
  const realm = createContext({});
  const types = runInContext(library, realm, { filename: LIBRARY });
  const lines = library.split("\n");
  const uses = new Map<string, BuiltInUse>();

  /** Notes a use of `property` where a line of the library is the direct caller of `watcher`. */
  const note = (property: string, watcher: Function) => {
    const site = callSite(watcher);
    if (site?.getFileName() !== LIBRARY) return;
    const number = site.getLineNumber()!;
    uses.set(`${number} ${property}`, { line: lines[number - 1]!.trim(), property });
  };
  const watch = (owner: object, key: PropertyKey, label: string) => {
    const property = Object.getOwnPropertyDescriptor(owner, key) ?? { configurable: true };
    if (!property.configurable) return;
    const get = function (this: unknown) {
      note(label, get);
      return property.get ? Reflect.apply(property.get, this, []) : property.value;
    };
    const set = () => note(label, set);
    Object.defineProperty(owner, key, { configurable: true, get, set });
  };
  const watchAll = (owner: object, label: string) => {
    for (const key of Reflect.ownKeys(owner)) watch(owner, key, `${label}${String(key)}`);
  };
  /** The members of the functions and objects that `owner` holds, and of their prototypes. */
  const watchHeld = (owner: object, label: string) => {
    for (const [name, { value: held }] of Object.entries(Object.getOwnPropertyDescriptors(owner))) {
      if (Object(held) !== held || held === owner) continue;
      if (held.prototype) watchAll(held.prototype, `${label}${name}.prototype.`);
      watchAll(held, `${label}${name}.`);
    }
  };

  const globals = runInContext("globalThis", realm);
  const objectPrototype = globals.Object.prototype;
  for (const name of WATCHED_BEHIND) {
    const behind: ProxyHandler<object> = {
      get: function get(_, key) {
        note(`${name}.prototype.${String(key)}`, get);
        return objectPrototype[key];
      },
      set: function set(_, key) {
        note(`${name}.prototype.${String(key)}`, set);
        return true;
      },
      has: function has(_, key) {
        note(`${name}.prototype.${String(key)}`, has);
        return false;
      },
    };
    Object.setPrototypeOf(globals[name].prototype, new Proxy(objectPrototype, behind));
  }
  watchHeld(globals, "");
  watchHeld(types, "");
  watchAll(globals, "");
  for (const name of new Set(library.match(/[A-Za-z_$][\w$]*|\b\d\b/g))) {
    if (!Object.hasOwn(objectPrototype, name)) watch(objectPrototype, name, `Object.prototype.${name}`);
  }

  use(types, globals);
  return [...uses.values()];
}
