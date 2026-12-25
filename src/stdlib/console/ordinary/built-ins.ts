// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) `../built-ins.ts` for the ordinary pipeline. There a program that reads a built-in prototype as a value
 * holds all of them, which adds 600 kB, and symbol keys cannot be listed. So an object is told by `instanceof` and
 * `Object.prototype.toString`, which cost next to nothing.
 */
/** Whether `key` is an index of an array: those of an array of objects are not seen as its own properties. */
function isElement(object: object, key: PropertyKey): boolean {
  return typeof key === "number" && Array.isArray(object) && key in object;
}
export function hasOwn(object: object, key: PropertyKey): boolean {
  return isElement(object, key) || Object.prototype.hasOwnProperty.call(object, key);
}
export function isEnumerable(object: object, key: PropertyKey): boolean {
  return Object.prototype.propertyIsEnumerable.call(object, key);
}
export function isPlain(object: object): boolean {
  return object instanceof Object;
}
export function getOwnPropertyDescriptor(object: object, key: PropertyKey): PropertyDescriptor | undefined {
  if (Array.isArray(object) && !hasOwn(object, key)) return undefined;
  const own = Array.isArray(object) ? undefined : Object.getOwnPropertyDescriptor(object, key);
  return own ?? { value: (object as Record<PropertyKey, unknown>)[key], enumerable: true };
}
export function getOwnPropertySymbols(_object: object): symbol[] {
  return [];
}
/** A class lists the fields of its instances as its own, so nothing is told of a function. */
export function enumerableKeys(object: object): string[] {
  return typeof object === "function" ? [] : Object.keys(object);
}
export function isInstance(value: object, maker: Function): boolean {
  return value instanceof maker;
}
/** What `Object.prototype.toString` calls `value`: "Map". */
export function kindOf(value: object): string {
  return Object.prototype.toString.call(value).slice(8, -1);
}
