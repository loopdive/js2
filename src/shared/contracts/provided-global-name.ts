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

/** (#8718) The keys a program's Script gives the global object: data of the program, which its start hands to the realm. */
export interface GlobalScriptKeys {
  /** The keys whose bindings are properties stored on the object. */
  readonly stored: readonly string[];
  /** (#7372 slice 3, #7363) The keys no realm property answers until a sloppy write or a direct eval's `var` creates them. */
  readonly created: readonly string[];
  /**
   * (#8045) Every key the Script declares (`IrModuleInitPlan.declaredProperties`), enumerable, in creation order, stored
   * or not. Absent where the keys of the global object are not all known.
   */
  readonly declared?: readonly string[];
}
