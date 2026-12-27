// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9298) Which kind of value the page hands to a program. */
import { SYMBOL } from "../shared/contracts/page-abi.js";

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

/** Inspect a property without running the getter of the member or of Symbol.toStringTag. */
function descriptorOf(holder: Holder, key: PropertyKey): PropertyDescriptor | undefined {
  for (let at: Holder | null = holder; at !== null; at = Object.getPrototypeOf(at)) {
    const found = Object.getOwnPropertyDescriptor(at, key);
    if (found) return found;
  }
  return undefined;
}

/** Only shadow a method where an ordinary write can succeed. Let the host invoke setters or reject the write. */
export function takesValue(holder: Holder, member: string, storeProbe = false): boolean {
  if (!storeProbe) {
    const descriptor = descriptorOf(holder, member);
    if (descriptor && (!descriptor.writable || typeof descriptor.value !== "function")) return true;
    if (!Object.hasOwn(holder, member) && !Object.isExtensible(holder)) return true;
  }
  return STORES.has(descriptorOf(holder, Symbol.toStringTag)?.value);
}

const isBytes = (tag: string): boolean => tag === "ArrayBuffer" || tag === "Uint8Array";

/** Copy the bytes before the page can change them. A transferred buffer throws here. */
export function bytesOf(value: Holder, tag = tagOf(value)): { b: ArrayBuffer | Uint8Array } | null {
  if (!isBytes(tag)) return null;
  const bytes = value as ArrayBuffer | Uint8Array;
  // An overridden slice can distinguish no arguments from an explicit zero.
  return { b: ArrayBuffer.isView(bytes) ? bytes.slice() : bytes.slice(0) };
}

/** What the program has of bytes after the page had them: nothing when the page moved them, as to a worker. */
export function bytesAfter(value: Holder): { b: ArrayBuffer | Uint8Array } | false | null {
  const tag = tagOf(value);
  if (!isBytes(tag)) return null;
  const { detached } = (ArrayBuffer.isView(value) ? value.buffer : value) as { readonly detached?: boolean };
  return !detached && bytesOf(value, tag);
}

/** The page's own iterators, such as a "Headers Iterator", are none of its classes. */
export const isIterator = (tag: string): boolean => tag.endsWith(" Iterator");

/** The key of the member that the program calls `member`. */
export const keyOf = (member: string): string =>
  (member.startsWith(SYMBOL) && (Symbol as unknown as Record<string, string>)[member.slice(SYMBOL.length)]) || member;

/** The key of what converts an object: `toString`, `valueOf` or `Symbol.toPrimitive`. */
export const conversionKey = (name: string): string | symbol => (name === "toPrimitive" ? Symbol.toPrimitive : name);

export const isPageList = (tag: string): boolean => LISTS.has(tag);
