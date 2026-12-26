// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9298) Which kind of value the page hands to a program. */
import { ITERATOR } from "../shared/contracts/page-abi.js";

export type Holder = Record<string, any>;

export const isHolder = (value: unknown): value is Holder =>
  value !== null && (typeof value === "object" || typeof value === "function");

/** Lists the page keeps up to date; a program gets the entries of now, as an array. */
const LISTS = new Set(["NodeList", "HTMLCollection", "DOMRectList", "FileList", "RadioNodeList"]);

/**
 * Whether `value` is a record of data, such as parsed JSON, and no object with a class or with functions. The window of
 * a page of another origin does not show its class.
 */
export function isRecord(value: Holder): boolean {
  if (value.window === value) return false;
  const prototype = Object.getPrototypeOf(value);
  const isPlain = prototype === null || Object.getPrototypeOf(prototype) === null;
  return isPlain && !Object.values(value).some((entry) => typeof entry === "function");
}

/** Whether `value` is the prototype of a class, and not the one that every object has. */
export const isClassPrototype = (value: unknown): value is Holder =>
  isHolder(value) && Object.getPrototypeOf(value) !== null;

/**
 * What `prototype` has itself: the name of its class, empty where `globalNamed` does not find it, the names of its
 * methods, and those of its other members.
 */
export function membersOf(
  prototype: Holder,
  globalNamed: (name: string) => unknown,
): [className: string, methods: string[], others: string[]] {
  const name = String(prototype.constructor?.name);
  const found = globalNamed(name);
  const members = Object.entries(Object.getOwnPropertyDescriptors(prototype));
  const names = (areMethods: boolean): string[] =>
    members.filter(([, { value }]) => (typeof value === "function") === areMethods).map(([name]) => name);
  return [isHolder(found) && found.prototype === prototype ? name : "", names(true), names(false)];
}

export const tagOf = (value: Holder): string => Object.prototype.toString.call(value).slice(8, -1);

/** Objects that keep a value under any name. */
const STORES = new Set(["Storage", "DOMStringMap"]);

/** Whether `holder` has the method `member`, and no property such as `onclick` that holds a function. */
function hasMethod(holder: Holder, member: string): boolean {
  let at = holder;
  while (!Object.hasOwn(at, member)) at = Object.getPrototypeOf(at);
  return typeof Object.getOwnPropertyDescriptor(at, member)!.value === "function";
}

/** Whether a value written to `member` is the page's. Under a new name or a method's only the program sees it. */
export const takesValue = (holder: Holder, member: string): boolean =>
  STORES.has(tagOf(holder)) || (member in holder && !hasMethod(holder, member));

const ERRORS = new Set(["Error", "DOMException"]);
const BYTES = new Set(["ArrayBuffer", "Uint8Array"]);

export const isError = (value: Holder): boolean => ERRORS.has(tagOf(value));

export const isBytes = (value: Holder): value is ArrayBuffer | Uint8Array => BYTES.has(tagOf(value));

/** Whether the page moved the bytes elsewhere, as a transfer to a worker does. */
export const isGivenAway = (bytes: ArrayBuffer | Uint8Array): boolean =>
  ((ArrayBuffer.isView(bytes) ? bytes.buffer : bytes) as ArrayBuffer & { readonly detached: boolean }).detached;

/** The bytes as they are now. Throws where the page gave them away. */
export const copyOfBytes = (bytes: ArrayBuffer | Uint8Array): ArrayBuffer | Uint8Array =>
  ArrayBuffer.isView(bytes) ? bytes.slice() : bytes.slice(0);

/** The page's own iterators, such as a "Headers Iterator", are none of its classes. */
export const isIterator = (value: Holder): boolean => tagOf(value).endsWith(" Iterator");

/** The key of the member that the program calls `member`. */
export const keyOf = (member: string): string =>
  member === ITERATOR ? (Symbol.iterator as unknown as string) : member;

/** The key of what converts an object: `toString`, `valueOf` or `Symbol.toPrimitive`. */
export const conversionKey = (name: string): string | symbol => (name === "toPrimitive" ? Symbol.toPrimitive : name);

export const isList = (value: Holder): boolean => Array.isArray(value) || LISTS.has(tagOf(value));
