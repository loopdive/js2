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

export const isError = (value: Holder): boolean => tagOf(value) === "Error" || tagOf(value) === "DOMException";

/** The bytes of a buffer, a character each. */
export function textOfBytes(value: Holder): string | undefined {
  const tag = tagOf(value);
  if (tag !== "ArrayBuffer" && tag !== "Uint8Array") return undefined;
  const bytes = tag === "ArrayBuffer" ? new Uint8Array(value as ArrayBuffer) : (value as Uint8Array);
  return Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
}

export function bytesOf(text: string, tag: string): ArrayBuffer | Uint8Array {
  const bytes = Uint8Array.from(text, (character) => character.charCodeAt(0));
  return tag === "ArrayBuffer" ? bytes.buffer : bytes;
}

export const isList = (value: Holder): boolean => Array.isArray(value) || LISTS.has(tagOf(value));

/** Whether a program that sets `member` changes the page: a new entry of a map such as `dataset` does too. */
export const hasMember = (object: Holder, member: string): boolean =>
  member in object || tagOf(object) === "DOMStringMap" || tagOf(object) === "Storage";
