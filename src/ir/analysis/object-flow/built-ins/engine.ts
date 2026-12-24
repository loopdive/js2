// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The global names of the language and the property names that its functions use, read off the running engine.
import { isIndexName, type Key, SYMBOL } from "../objects.js";

/** The global names of a context of V8 alone: what a host adds is left out, so that nothing depends on where this runs. */
const GLOBAL_NAMES =
  "Object Function Array Number parseFloat parseInt Infinity NaN undefined Boolean String Symbol Date Promise RegExp " +
  "Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError globalThis JSON Math Intl " +
  "ArrayBuffer Atomics Uint8Array Int8Array Uint16Array Int16Array Uint32Array Int32Array Float32Array Float64Array " +
  "Uint8ClampedArray BigUint64Array BigInt64Array DataView Map BigInt Set WeakMap WeakSet WeakRef Proxy Reflect " +
  "FinalizationRegistry decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape eval isFinite isNaN " +
  "console Iterator SharedArrayBuffer WebAssembly";

export const ENGINE = Object.fromEntries(
  GLOBAL_NAMES.split(" ")
    .filter((name) => name in globalThis)
    .map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
);

export type WithPrototype = { readonly prototype: object };

const above = (object: object): object => Object.getPrototypeOf(object) as object;
const FUNCTION_KINDS = [function* () {}, async () => {}, async function* () {}].map(
  (fn) => fn.constructor as Function & WithPrototype,
);

/** Constructors that no global name holds, or not in every engine. */
export const UNNAMED: Record<string, WithPrototype> = {
  ...Object.fromEntries(FUNCTION_KINDS.map((kind) => [kind.name, kind])),
  Iterator: { prototype: above(above([].values())) },
  AsyncIterator: {
    prototype: above(above(async function* () {}.prototype as object)),
  },
};

/** Properties that the language asks any object for, besides those that its own objects have. */
const PROTOCOLS =
  "next return throw done value get set writable enumerable configurable raw index groups indices cause errors " +
  "deleteProperty getOwnPropertyDescriptor stack prepareStackTrace";

const namesOf = (value: unknown): string[] =>
  (typeof value === "object" && value !== null) || typeof value === "function"
    ? Object.getOwnPropertyNames(value).filter((name) => name !== "arguments" && name !== "caller")
    : [];

/** Every property name that a function of the language can ask an object for. */
const LANGUAGE_NAMES: ReadonlySet<string> = new Set([
  ...PROTOCOLS.split(" "),
  ...Object.entries({ ...ENGINE, ...UNNAMED }).flatMap(([name, value]) => [
    name,
    ...namesOf(value),
    ...namesOf((value as Partial<WithPrototype> | undefined)?.prototype),
  ]),
]);

/** Whether only the code of a program uses the property: nothing of the language reads it. */
export const isNameOfTheProgram = (key: Key): boolean =>
  typeof key === "string" && !LANGUAGE_NAMES.has(key) && key !== SYMBOL && !isIndexName(key);
