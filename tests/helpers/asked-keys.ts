// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10220, #10221) Programs that ask for a built-in's member with a key that no text of the program holds. */

export const WAYS: readonly (readonly [way: string, answer: string])[] = [
  ["a read", "typeof { a: 1 }[own]"],
  ["a read off a constructor", "typeof constructor[entries]"],
  ["a pattern", "(({ [own]: taken }) => typeof taken)({ a: 1 })"],
  ["a store", "(({ stored }) => ((stored[own] = 1), Object.keys(stored).join()))({ stored: {} })"],
  ["a read off a number's constructor", "typeof (own ? Number : constructor)[integer]"],
  ["`in`", "String(entries in constructor)"],
  ["a list of names", "Object.getOwnPropertyNames(Object.getPrototypeOf({ a: 1 })).sort().join()"],
  ["a frozen prototype", "String(Object.isFrozen(Object.freeze(Object.getPrototypeOf({ a: 1 }))))"],
  ["a list for JSON.stringify", 'JSON.stringify({ a: 1 }, ["a", own])'],
  ["Reflect.get with a list", "typeof Reflect.get(...[{ a: 1 }, own])"],
  ["Reflect.get as a value", "(({ get }) => typeof get({ a: 1 }, own))(globalThis.Reflect)"],
];

/** A program whose export `asked` answers `answer`, after `statement`. */
export const asking = (answer: string, statement = ""): string => `
const built = (reversed) => reversed.split("").reverse().join("");
const own = built("ytreporPnwOsah"), entries = built("seirtne"), integer = built("regetnIsi"), constructor = Object;
${statement}
export function asked() { return ${answer}; }`;

/** What JavaScript answers. */
export const answerOf = (answer: string): unknown =>
  new Function("own", "entries", "integer", "constructor", `return ${answer};`)(
    "hasOwnProperty",
    "entries",
    "isInteger",
    Object,
  );

/** The methods of built-in prototypes that a module holds, by the names in its text. */
export const heldMethods = (wat: string): ReadonlySet<string> =>
  new Set([...wat.matchAll(/builtins:%(\w+\.prototype\.\w+)%/g)].map(([, name]) => name!));
