// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7979) §28.1: the functions of the Reflect object, each with its `length`, the abstract operations it performs and
 * whether the Prepared path has its algorithm (`native`), in the specification's order. The catalog's row
 * ({@link REFLECT_OBJECT}) and the IR's algorithms read this one table; a function that is not native is a function object whose call is the realm's
 * named run-time abort.
 */
export const REFLECT_METHODS = {
  apply: { length: 3, requires: ["IsCallable", "CreateListFromArrayLike", "Call"], native: true },
  construct: { length: 2, requires: ["IsConstructor", "CreateListFromArrayLike", "Construct"], native: true },
  defineProperty: {
    length: 3,
    requires: ["ToPropertyKey", "ToPropertyDescriptor", "[[DefineOwnProperty]]"],
    native: true,
  },
  deleteProperty: { length: 2, requires: ["ToPropertyKey", "[[Delete]]"], native: false },
  get: { length: 2, requires: ["ToPropertyKey", "[[Get]]"], native: false },
  getOwnPropertyDescriptor: { length: 2, requires: ["ToPropertyKey", "FromPropertyDescriptor"], native: true },
  getPrototypeOf: { length: 1, requires: ["[[GetPrototypeOf]]"], native: true },
  has: { length: 2, requires: ["ToPropertyKey", "[[HasProperty]]"], native: true },
  isExtensible: { length: 1, requires: ["[[IsExtensible]]"], native: true },
  ownKeys: { length: 1, requires: ["[[OwnPropertyKeys]]", "CreateArrayFromList"], native: false },
  preventExtensions: { length: 1, requires: ["[[PreventExtensions]]"], native: true },
  set: { length: 3, requires: ["ToPropertyKey", "[[Set]]"], native: false },
  setPrototypeOf: { length: 2, requires: ["[[SetPrototypeOf]]"], native: false },
} as const;
export type ReflectMethod = keyof typeof REFLECT_METHODS;
/** The functions the Prepared path answers. */
export type NativeReflectMethod = {
  [M in ReflectMethod]: (typeof REFLECT_METHODS)[M]["native"] extends true ? M : never;
}[ReflectMethod];
export const NATIVE_REFLECT_METHODS = Object.freeze(
  (Object.keys(REFLECT_METHODS) as ReflectMethod[]).filter((name) => REFLECT_METHODS[name].native),
) as readonly NativeReflectMethod[];
/** The Reflect object's catalog row (`native-realm-catalog.ts`, `plainObjectRows`): its functions and own @@toStringTag. */
export const REFLECT_OBJECT = Object.freeze({
  name: "Reflect",
  methods: Object.entries(REFLECT_METHODS).map(
    ([name, { length, requires }]): readonly [string, number, readonly string[]] => [name, length, requires],
  ),
  tagged: true,
  nativeMethods: NATIVE_REFLECT_METHODS,
} as const);
