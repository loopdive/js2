// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9315) What the library asks the compiler for (`src/ir/realm/compiler-calls.ts`), and the built-ins as they are
 * before the program runs. The program may replace any method until `lockdown` ends. So the library's functions call
 * none, and no iterator either: only what this file takes at the start.
 */

/** Every object and function the realm holds but the global object, and the own keys of one of them. */
declare function __js2b_built_ins(): object[];
declare function __js2b_built_in_keys(builtIn: object): PropertyKey[];
/** The prototype one of them stores: null also where js2 does not know it, as of `console`. */
declare function __js2b_built_in_link(builtIn: object): object | null;
/** Freezes all of them and sets their mark, whatever properties they have now. */
declare function __js2b_freeze_built_ins(): void;
/** Set and clear the mark of `harden`, and throw for a proxy. The first answers whether `object` had it. */
declare function __js2b_mark_hardened(object: object): boolean;
declare function __js2b_unmark_hardened(object: object): boolean;

export const { apply, defineProperty, deleteProperty, getOwnPropertyDescriptor, getPrototypeOf, ownKeys } = Reflect;
export const { create, freeze, preventExtensions } = Object;
export const { stringify } = JSON;
export const toText = String;

export const keysOf = (builtIn: object): PropertyKey[] => __js2b_built_in_keys(builtIn);
export const linkOf = (builtIn: object): object | null => __js2b_built_in_link(builtIn);
export function freezeBuiltIns(): void {
  __js2b_freeze_built_ins();
}
export const mark = (object: object): boolean => __js2b_mark_hardened(object);
export function unmark(object: object): void {
  __js2b_unmark_hardened(object);
}

export const isObject = (value: unknown): value is object =>
  typeof value === "function" || (typeof value === "object" && value !== null);

export function contains(list: readonly unknown[], sought: unknown): boolean {
  for (let index = 0; index < list.length; index++) if (list[index] === sought) return true;
  return false;
}

export interface BuiltIn {
  readonly object: object;
  /** Its own keys when the program starts. */
  readonly keys: readonly PropertyKey[];
}

export const BUILT_INS: readonly BuiltIn[] = __js2b_built_ins().map((object) => ({ object, keys: keysOf(object) }));

/** The global object with those of its keys that lead to a built-in: the program may add others, before and after. */
export const GLOBAL: BuiltIn = {
  object: globalThis,
  keys: keysOf(globalThis).filter((key) => {
    const value: unknown = getOwnPropertyDescriptor(globalThis, key)?.value;
    return BUILT_INS.some(({ object }) => object === value);
  }),
};

/** The built-ins that have the property `key` when the program starts. */
export const holdersOf = (key: PropertyKey): object[] =>
  BUILT_INS.filter(({ keys }) => keys.includes(key)).map(({ object }) => object);
