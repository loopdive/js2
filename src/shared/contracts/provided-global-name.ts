// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Globals that are values (not just types) in every JS host we target. */
export const GLOBAL_VALUE_NAMES: ReadonlySet<string> = new Set([
  "globalThis",
  "undefined",
  "NaN",
  "Infinity",
  "Object",
  "Function",
  "Boolean",
  "Symbol",
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
  "AggregateError",
  "Number",
  "BigInt",
  "Math",
  "Date",
  "String",
  "RegExp",
  "Array",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "WeakRef",
  "FinalizationRegistry",
  "ArrayBuffer",
  "SharedArrayBuffer",
  "DataView",
  "Atomics",
  "JSON",
  "Promise",
  "Reflect",
  "Proxy",
  "Intl",
  "eval",
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
  "decodeURI",
  "decodeURIComponent",
  "encodeURI",
  "encodeURIComponent",
  "escape",
  "unescape",
  "console",
  "process",
  "globalThis",
  "queueMicrotask",
  "structuredClone",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
]);

/**
 * Global names the hosts define beyond {@link GLOBAL_VALUE_NAMES} (the
 * checker's curated table): newer ES globals and test262's host names.
 */
const HOST_GLOBAL_NAMES: ReadonlySet<string> = new Set([
  "$262",
  "print",
  "self",
  "window",
  "global",
  "Iterator",
  "Float16Array",
  "Temporal",
]);

/**
 * (#8004) The provided names that are no ECMAScript global but a host's (HTML's `structuredClone`, the timers, Node's
 * `process`): a realm without a host has no such property on its global object.
 */
export const HOST_ONLY_GLOBAL_NAMES: ReadonlySet<string> = new Set([
  "structuredClone",
  "queueMicrotask",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "process",
]);

/** Names the language or host can provide even when the checker has no declaration. */
export function isProvidedGlobalName(name: string): boolean {
  return GLOBAL_VALUE_NAMES.has(name) || HOST_GLOBAL_NAMES.has(name);
}
