// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The proposal ShadowRealm (tc39/proposal-shadowrealm). Every realm of a program runs this library for itself, so a
// TypeError here, and a function that `makeWrapped` makes, is of the realm whose code it is.
import { defineMember, defineToStringTag } from "../shared/define-member.js";
import { isObject } from "../shared/get-option.js";
import {
  append,
  call,
  createObject,
  createSlotMap,
  defineProperty,
  requireSlots,
  setSlots,
  type SlotMap,
  typeError,
} from "../shared/intrinsics.js";

/** The global object of a new realm, which has run this library. */
declare function __js2wasm_create_realm(): { eval(text: string): unknown };
/** Whether `text` is no Script, for a text that the compiler has seen. */
declare function __js2wasm_is_no_script(text: string): boolean;
/** The text for which a realm's `eval` answers the exports of the module `specifier`. */
declare function __js2wasm_module_text(specifier: string): string;
/** The realms whose library ran, in the order in which they were made. */
declare const __js2wasm_shadow_realms: Realm[];

type Callable = (...args: unknown[]) => unknown;

/** What the library of a realm does for the others. */
interface Realm {
  readonly evaluate: (text: string) => unknown;
  /** The exports of the module `specifier`, which runs once in this realm. */
  readonly importModule: (specifier: string) => object;
  /** WrappedFunctionCreate in this realm of `target`, a function of the realm `of`; none where it throws. */
  readonly wrap: (target: Callable, of: Realm) => Callable | undefined;
  readonly instances: SlotMap<Instance>;
}
/** The slots of a ShadowRealm. */
interface Instance {
  readonly realm: Realm;
}

const syntaxErrorClass = SyntaxError;
const ownPropertyTest = Object.prototype.hasOwnProperty;
// biome-ignore lint/security/noGlobalEval: `evaluate` is the eval of its realm.
const evaluateGlobal = eval;
const integralPart = Math.trunc;
const realms = __js2wasm_shadow_realms;
/** The instances of every realm. */
const instances = realms.length === 0 ? createSlotMap<Instance>() : realms[0]!.instances;

/** GetWrappedValue: `value` of the realm `of`, as the realm `into` may see it. */
function wrappedValue(into: Realm, value: unknown, of: Realm): unknown {
  if (typeof value === "function") {
    const wrapped = into.wrap(value as Callable, of);
    if (wrapped === undefined) throw typeError("the name or length of the function cannot be read");
    return wrapped;
  }
  if (isObject(value)) throw typeError("only a primitive value or a function can pass between realms");
  return value;
}

/** CopyNameAndLength. */
function copyNameAndLength(wrapped: Callable, target: Callable): void {
  let length = 0;
  if (call(ownPropertyTest, target, ["length"])) {
    const own: unknown = target.length;
    if (typeof own === "number") length = own > 0 ? integralPart(own) : 0;
  }
  defineProperty(wrapped, "length", { value: length, configurable: true });
  const name: unknown = target.name;
  defineProperty(wrapped, "name", { value: typeof name === "string" ? name : "", configurable: true });
}

function wrap(target: Callable, of: Realm): Callable | undefined {
  // A method has no `prototype` and no [[Construct]].
  const { wrapped } = {
    wrapped(this: unknown, ...args: unknown[]): unknown {
      const passed: unknown[] = [];
      for (let at = 0; at < args.length; at++) append(passed, wrappedValue(of, args[at], own));
      const receiver = wrappedValue(of, this, own);
      let result: unknown;
      try {
        result = call(target, receiver, passed);
      } catch {
        throw typeError("the wrapped function threw");
      }
      return wrappedValue(own, result, of);
    },
  };
  try {
    copyNameAndLength(wrapped, target);
  } catch {
    // The error is of the realm that asked.
    return undefined;
  }
  return wrapped;
}

/** The modules that this realm ran: the exports of each, or that it threw. */
const modules: Record<string, { readonly exports?: object }> = createObject(null);

function importModule(specifier: string): object {
  let module = modules[specifier];
  if (module === undefined) {
    let exports: object | undefined;
    try {
      exports = evaluateGlobal(__js2wasm_module_text(specifier));
    } catch {
      // The error is of this realm, which the importing one does not see.
    }
    module = modules[specifier] = { exports };
  }
  if (module.exports === undefined) throw typeError(`the module ${specifier} cannot be loaded`);
  return module.exports;
}

/** ShadowRealmImportValue. */
async function importInto(realm: Realm, specifier: string, exportName: string): Promise<unknown> {
  await undefined;
  let exports: object | undefined;
  try {
    exports = realm.importModule(specifier);
  } catch {
    // As above.
  }
  if (exports === undefined || !call(ownPropertyTest, exports, [exportName]))
    throw typeError(`the module ${specifier} has no export ${exportName}`);
  return wrappedValue(own, (exports as Record<string, unknown>)[exportName], realm);
}

class ShadowRealm {
  constructor() {
    __js2wasm_create_realm();
    setSlots(instances, this, { realm: realms[realms.length - 1]! });
  }

  evaluate(sourceText: string): unknown {
    const { realm } = requireSlots(instances, this, "ShadowRealm");
    if (typeof sourceText !== "string") throw typeError("evaluate takes a string");
    if (__js2wasm_is_no_script(sourceText)) throw new syntaxErrorClass("invalid code for evaluate");
    let result: unknown;
    try {
      result = realm.evaluate(sourceText);
    } catch {
      throw typeError("the evaluated code threw");
    }
    return wrappedValue(own, result, realm);
  }

  importValue(specifier: string, exportName: string): Promise<unknown> {
    const { realm } = requireSlots(instances, this, "ShadowRealm");
    const module = `${specifier}`;
    if (typeof exportName !== "string") throw typeError("the name of an export is a string");
    return importInto(realm, module, exportName);
  }
}

const own: Realm = {
  evaluate: (text) => evaluateGlobal(text),
  importModule,
  wrap,
  instances,
};
realms[realms.length] = own;
defineToStringTag(ShadowRealm.prototype, "ShadowRealm");
defineMember(globalThis, "ShadowRealm", ShadowRealm);
