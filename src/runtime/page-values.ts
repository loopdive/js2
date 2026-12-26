// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9298) Which kind of value the page hands to a program. */

export type Holder = Record<string, any>;

export const isHolder = (value: unknown): value is Holder =>
  value !== null && (typeof value === "object" || typeof value === "function");

/** Lists the page keeps up to date; a program gets the entries of now, as an array. */
const LISTS = new Set(["NodeList", "HTMLCollection", "DOMRectList", "FileList", "RadioNodeList"]);

/** Whether `value` is a record of data, such as parsed JSON, and no object with a class or with functions. */
export function isRecord(value: Holder): boolean {
  const prototype = Object.getPrototypeOf(value);
  const isPlain = prototype === null || Object.getPrototypeOf(prototype) === null;
  return isPlain && !Object.values(value).some((entry) => typeof entry === "function");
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

/** Copy the bytes before the page can change them. A transferred buffer throws here. */
export function bytesOf(value: Holder, tag = tagOf(value)): { b: ArrayBuffer | Uint8Array } | null {
  if (tag !== "ArrayBuffer" && tag !== "Uint8Array") return null;
  const bytes = value as ArrayBuffer | Uint8Array;
  // An overridden slice can distinguish no arguments from an explicit zero.
  return { b: ArrayBuffer.isView(bytes) ? bytes.slice() : bytes.slice(0) };
}

export const isPageList = (tag: string): boolean => LISTS.has(tag);
