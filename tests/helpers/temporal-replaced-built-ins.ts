// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — a program that replaces built-ins after the Temporal library has started. The library must not notice.
import { linkedTemporalLibrary } from "./temporal-library.js";

/**
 * The built-ins that library code calls easily. The programs use push, join, Object.keys and Date.now themselves.
 * The functions of Number are missing: the Prepared path cannot replace them, and the scan finds a use of them.
 */
const REPLACED: Readonly<Record<string, readonly string[]>> = {
  "WeakMap.prototype": ["get", "has", "set"],
  "Array.prototype": ["every", "filter", "find", "findIndex", "forEach", "includes", "indexOf", "map", "slice", "some"],
  "String.prototype": [
    "at",
    "charAt",
    "charCodeAt",
    "endsWith",
    "includes",
    "indexOf",
    "padStart",
    "slice",
    "startsWith",
    "substring",
    "toLowerCase",
    "toUpperCase",
  ],
  "Date.prototype": ["getTime", "valueOf"],
  "Function.prototype": ["apply", "bind", "call"],
  Math: ["abs", "floor", "max", "min", "sign", "trunc"],
  Reflect: ["apply", "construct", "defineProperty"],
  Object: ["assign", "create", "entries", "defineProperty"],
};

/** With Object.defineProperty, which therefore comes last: the Prepared path cannot assign to a function of Object. */
const definitions = Object.entries(REPLACED).flatMap(([owner, names]) =>
  names.map((name) => `Object.defineProperty(${owner}, "${name}", { value: replaced });`),
);

/** The source that replaces the built-ins. */
export const REPLACEMENT = `function replaced() { throw new Error("a replaced built-in was called"); }
Array.prototype[Symbol.iterator] = String.prototype[Symbol.iterator] = replaced;
${definitions.join("\n")}`;

/** `program`, which begins with the library, with the replacement right behind the library. */
export function withReplacedBuiltIns(program: string): string {
  const library = linkedTemporalLibrary();
  if (!program.startsWith(library)) throw new Error("the program does not begin with the library");
  return `${library}\n${REPLACEMENT}\n${program.slice(library.length)}`;
}
