// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9315) `lockdown` and `harden` of Endo's package `ses`, for a program that imports it. */
import { harden } from "./harden.js";
import { type Options, readOptions } from "./options.js";
import { BUILT_INS, GLOBAL, defineProperty, freezeBuiltIns, getOwnPropertyDescriptor, keysOf } from "./realm.js";
import { checkShapes, removeAdditions, tameFunctionConstructors, tameLocale, tameRegExp } from "./tame.js";

/** Whether the program's code spells `eval` or `Function`: the compiler writes this line of the library. */
declare const COMPILES_CODE: boolean;

const define = (object: object, key: PropertyKey, value: unknown): boolean =>
  defineProperty(object, key, { value, writable: true, enumerable: false, configurable: true });

/** In `ses` such code sees only the global scope, or fails. Here it is part of the compiled program and sees its names. */
function checkEval({ evalTaming }: Options): void {
  if (COMPILES_CODE && evalTaming !== "unsafe-eval")
    throw new Error(
      `lockdown(): js2 does not support evalTaming "${evalTaming}" in a program that uses eval or Function, only "unsafe-eval"`,
    );
}

function hardenValues(object: object, keys: readonly PropertyKey[]): void {
  for (let index = 0; index < keys.length; index++) {
    const descriptor = getOwnPropertyDescriptor(object, keys[index]!);
    if (descriptor === undefined) continue;
    harden(descriptor.value);
    harden(descriptor.get);
    harden(descriptor.set);
  }
}

/** What the built-ins lead to and are not themselves: functions the program or a library has put there. */
function hardenReplacements(): void {
  for (let at = 0; at < BUILT_INS.length; at++) {
    const { object } = BUILT_INS[at]!;
    hardenValues(object, keysOf(object));
  }
  hardenValues(GLOBAL.object, GLOBAL.keys);
}

const MISSING = ["Compartment", "assert", "repairIntrinsics", "hardenIntrinsics"].map((name) => {
  // biome-ignore lint/complexity/useArrowFunction: `new Compartment()` has to reach this error too.
  const missing = function (): never {
    throw new Error(`js2 does not support ${name} of the package ses, only lockdown and harden`);
  };
  defineProperty(missing, "name", { value: name });
  define(globalThis, name, missing);
  return missing;
});

/** Comes last and may fail: `console.error` can be a function of the program. */
function report(removed: string): void {
  try {
    console.error(removed);
  } catch {}
}

let isLockedDown = false;

const { lockdown } = {
  lockdown(given?: Readonly<Record<string, unknown>>): void {
    const options = readOptions(given === undefined ? {} : given);
    checkEval(options);
    if (isLockedDown) throw new TypeError("Already locked down (SES_ALREADY_LOCKED_DOWN)");
    const removed = removeAdditions();
    checkShapes();
    isLockedDown = true;
    if (options.localeTaming === "safe") tameLocale();
    if (options.regExpTaming === "safe") tameRegExp();
    tameFunctionConstructors();
    freezeBuiltIns();
    hardenReplacements();
    harden([harden, lockdown, MISSING]);
    define(globalThis, "harden", harden);
    if (removed && options.reporting !== "none") report(removed);
  },
};
define(globalThis, "lockdown", lockdown);
