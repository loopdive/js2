// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) The conversions of Web IDL that the classes of the web platform share. */

export const isObject = (value: unknown): value is object =>
  (typeof value === "object" && value !== null) || typeof value === "function";

/** A USVString. */
export const text = (value: unknown): string =>
  (`${value as string}` as unknown as { toWellFormed(): string }).toWellFormed();

export function argumentCount(values: { readonly length: number }, least: number, message: string): void {
  if (values.length < least) throw new TypeError(message);
}

/** A `sequence<sequence<…>>` of pairs or a `record`: the pairs of either. */
export function pairsOf(init: object, notPair: string): [unknown, unknown][] {
  const iterator = (init as Iterable<unknown>)[Symbol.iterator];
  if (iterator === undefined || iterator === null)
    return Reflect.ownKeys(init)
      .filter((key) => Object.getOwnPropertyDescriptor(init, key)?.enumerable)
      .map((key) => [key, (init as Record<PropertyKey, unknown>)[key]]);
  return Array.from(init as Iterable<Iterable<unknown>>, (entry) => {
    if (!isObject(entry) || typeof entry[Symbol.iterator] !== "function") throw new TypeError(notPair);
    const pair = [...entry];
    if (pair.length !== 2) throw new TypeError(notPair);
    return pair as [unknown, unknown];
  });
}

/** Defines a global that no enumeration shows. */
export function defineGlobal(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}

/** Makes the members of a class enumerable, as Web IDL has them. */
export function exposeMembers(prototype: object): void {
  for (const key of Object.getOwnPropertyNames(prototype))
    if (key !== "constructor") Object.defineProperty(prototype, key, { enumerable: true });
}

/** Defines a class of the web platform: a global that no enumeration shows, its members enumerable. */
export function defineClass(value: { readonly name: string; readonly prototype: object }, entries = false): void {
  const { name, prototype } = value;
  exposeMembers(prototype);
  Object.defineProperty(prototype, Symbol.toStringTag, { value: name, configurable: true });
  if (entries)
    Object.defineProperty(prototype, Symbol.iterator, {
      value: (prototype as Record<string, unknown>).entries,
      writable: true,
      configurable: true,
    });
  defineGlobal(name, value);
}

/** The bytes an ArrayBuffer, a SharedArrayBuffer or a view holds; `undefined` for any other value. */
export function bytesOf(value: unknown): Uint8Array<ArrayBuffer> | undefined {
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer as ArrayBuffer, value.byteOffset, value.byteLength);
  const isBuffer =
    value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer);
  return isBuffer ? new Uint8Array(value as ArrayBuffer) : undefined;
}

export function concatenate(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const joined = new Uint8Array(chunks.reduce((size, { length }) => size + length, 0));
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.length;
  }
  return joined;
}

/** A token of HTTP (RFC 9110 §5.6.2): the name of a header or of a method. */
export const isToken = (value: string): boolean => /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(value);

/** Given to a constructor that programs may not call: this library makes the object. */
export const OWN = Symbol("own");
