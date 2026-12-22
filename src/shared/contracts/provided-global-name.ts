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

/** (#8551) The standard's globals of the later editions, which {@link PROVIDED_GLOBAL_NAMES} leaves out. */
export const LATER_EDITION_GLOBAL_NAMES: readonly string[] = [
  "SuppressedError",
  "DisposableStack",
  "AsyncDisposableStack",
];

export function isProvidedGlobalName(name: string): boolean {
  return PROVIDED_GLOBAL_NAMES.has(name);
}

/**
 * (#8045) The provided names only a host defines (a test262 runner's `print` and `$262`, a browser's `window`), and
 * `Temporal`, of a later edition: a standalone realm's global object lives inside the module, where no embedder adds
 * a property, so it has none of them, whatever the lib declares.
 */
export const STANDALONE_ABSENT_GLOBAL_NAMES: ReadonlySet<string> = new Set([
  "$262",
  "print",
  "self",
  "window",
  "global",
  "Temporal",
]);

/**
 * (#8045) The own string keys of a standalone Script's global object that a for-in cannot read from its storage;
 * (#8143) any other key its storage lacks is a proven own miss.
 * `declared`: the Script's declarations (`IrModuleInitPlan.declaredProperties`), enumerable, in creation order, stored
 * on the object or not. `hidden`: the provided and realm globals the realm has, non-enumerable, each shadowing an
 * inherited key of its name; a stored one (`NaN`, a held `JSON`) is read from storage instead.
 */
export interface GlobalObjectEnumeration {
  readonly declared: readonly string[];
  readonly hidden: readonly string[];
  /**
   * (#8551) Present where code reads the global object by a key the source does not spell, so its storage holds every
   * built-in the realm models: the other names a standard or a host gives a global, whose own miss aborts.
   */
  readonly unmodelled?: readonly string[];
}
