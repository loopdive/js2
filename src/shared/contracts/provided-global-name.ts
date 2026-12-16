// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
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
  ...HOST_ONLY_GLOBAL_NAMES,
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

/** Names the language or host can provide even when the checker has no declaration. */
export const PROVIDED_GLOBAL_NAMES: ReadonlySet<string> = new Set([...GLOBAL_VALUE_NAMES, ...HOST_GLOBAL_NAMES]);

export function isProvidedGlobalName(name: string): boolean {
  return PROVIDED_GLOBAL_NAMES.has(name);
}

/**
 * (#7609) The provided names whose presence on a standalone realm's global object its embedder decides (a test262
 * runner's `print` and `$262`, a browser's `window`), or an optional or later-edition feature (`Intl`, Annex B's
 * `escape`): nothing proves such a property present or absent until a Script declares the name.
 */
export const EMBEDDER_DEPENDENT_GLOBAL_NAMES: ReadonlySet<string> = new Set([
  "console",
  "$262",
  "print",
  "self",
  "window",
  "global",
  "Temporal",
  "Intl",
  "escape",
  "unescape",
  "SharedArrayBuffer",
  "Atomics",
]);

/**
 * (#7609) The own string keys of a standalone Script's global object that a for-in cannot read from its storage.
 * `declared`: the Script's declarations (`IrModuleInitPlan.declaredProperties`), enumerable, in creation order, stored
 * on the object or not. `hidden`: the provided and realm globals the realm does not leave out
 * (`isUnheldGlobalName`), non-enumerable, each shadowing an inherited key of its name. `uncertain`: the
 * embedder-dependent names the Script does not declare, whose shadowing nothing proves.
 */
export interface GlobalObjectEnumeration {
  readonly declared: readonly string[];
  readonly hidden: readonly string[];
  readonly uncertain: readonly string[];
}
