// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) The built-ins that every inspection asks, and the test of an internal slot. */

export const { getOwnPropertyDescriptor, getOwnPropertySymbols, getPrototypeOf, keys: enumerableKeys } = Object;
const { hasOwnProperty: hasOwnIn, propertyIsEnumerable: isEnumerableIn } = Object.prototype;

export const hasOwn = (object: object, key: PropertyKey): boolean => hasOwnIn.call(object, key);
export const isEnumerable = (object: object, key: PropertyKey): boolean => isEnumerableIn.call(object, key);
/** Whether `object` inherits from `Object.prototype` directly. */
export const isPlain = (object: object): boolean => getPrototypeOf(object) === Object.prototype;

/** The names of the built-in constructors whose objects a program prints. */
export const BUILT_IN_CLASSES = [
  ...["Object", "Function", "Array", "Number", "String", "Boolean", "Symbol", "BigInt", "Date", "RegExp", "Promise"],
  ...["Error", "AggregateError", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError"],
  ...["Map", "Set", "WeakMap", "WeakSet", "WeakRef", "ArrayBuffer", "SharedArrayBuffer", "DataView"],
  ...["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array"],
  ...["Float16Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array"],
];

/**
 * What reads an internal slot. Each getter of one is looked up where the code spells its object and its key: so the
 * audit behind `library-facts.ts` knows which it is.
 */
export type Reader = (this: unknown) => unknown;

/** What `read` answers for `value`; undefined where it throws, as every reader of an internal slot does without it. */
export function slotOf(read: Reader, value: object): unknown {
  try {
    return read.call(value);
  } catch {
    return undefined;
  }
}

/** Whether `value` inherits from the prototype of `maker`; a `Symbol.hasInstance` is not asked. */
export function isInstance(value: object, maker: Function): boolean {
  const { prototype } = maker;
  let object: object | null = getPrototypeOf(value);
  while (object !== null && object !== prototype) object = getPrototypeOf(object);
  return object !== null;
}
