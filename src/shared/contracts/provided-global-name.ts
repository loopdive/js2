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
 * `Temporal` and (#8873) `Intl`, which a program that names one gets from a library: a standalone realm's global object
 * lives inside the module, where no embedder adds a property, so it has none of them, whatever the lib declares.
 */
export const STANDALONE_ABSENT_GLOBAL_NAMES: ReadonlySet<string> = new Set([
  "$262",
  "print",
  "self",
  "window",
  "global",
  "Intl",
  "Temporal",
]);

/**
 * (#8718) A property of the global object that a declaration makes enumerable or creates. `stored`: a binding lives
 * there, `undefined` at the start; `declared`: the object's storage lacks it; `undetermined`: the compiler does not
 * know whether the property exists (a source that could be a Script or a Module).
 */
export interface DeclaredGlobalKey {
  readonly name: string;
  readonly state: "stored" | "declared" | "undetermined";
}

/** (#8718) The own string keys of a standalone program's global object at the start; a write can only add to them. */
export interface GlobalObjectKeys {
  /** The program's, in creation order. */
  readonly declared: readonly DeclaredGlobalKey[];
  /**
   * The realm's (provided and realm globals), non-enumerable: the same for every program. Absent where no code can
   * look for a key that storage lacks.
   */
  readonly realm?: readonly string[];
  /**
   * The built-ins its storage holds beside those of its catalog row: (#8551) `"all"` the realm models, where code reads
   * the object by a key the source does not spell, (#8679) else those the source spells beside it.
   */
  readonly builtins: "all" | readonly string[];
  /**
   * The names whose bare reads ask the object, so a write may replace what it stores: (#8679) of `builtins`, and (#8213)
   * the global functions of its catalog row, (#9347) unless a direct call takes one for the built-in.
   */
  readonly live: readonly string[];
  /** (#8213) The global functions of its catalog row whose property it lacks, so that an access of one aborts. */
  readonly unseeded: readonly string[];
}

/** The operations whose walk lists the global object's own keys: (#9011) all its names or (#9369) the enumerable ones. */
export const LISTS_GLOBAL_KEYS: readonly string[] = [
  "js.object.own-names",
  "js.object.own-enumerable-names",
  "js.object.descriptors-define",
];
