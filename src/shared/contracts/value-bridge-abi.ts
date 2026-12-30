// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8932) What the appended module exports and their JavaScript driver agree on. */

/** Every export of the bridge starts with this; `wrapExports` hides them. */
export const VALUE_BRIDGE_PREFIX = "__js2b_";

/** A private request to the WIT adapter. Both parameters and the answer are bridge numbers. */
export const COMPONENT_CALL = VALUE_BRIDGE_PREFIX + "component_call";
export const COMPONENT_INVOKE = "js.object.component-invoke";
export const COMPONENT_ADAPTER = { module: "bindings", name: "invoke" } as const;

/**
 * (#9352) The exports `() -> ()` and `(from: number) -> ()` around the calls that carry the values of one call: the module
 * forgets the values from the number `from` on, and with linear memory gives back what the calls allocated. The pairs
 * do not lie inside each other. One may begin while an older call of the module waits for the host; that call goes on only
 * after the pair has ended.
 */
export const VALUES_BEGIN = `${VALUE_BRIDGE_PREFIX}begin`;
export const VALUES_END = `${VALUE_BRIDGE_PREFIX}release`;

/** `<this><public name>`: the form of an untyped function that takes and returns numbers; it gets the public name. */
export const PLAIN_NUMBERS_PREFIX = `${VALUE_BRIDGE_PREFIX}plain_`;

/** (#9876) `<this><public name>`: 1 where the last call of that export, which returned NaN, has an `undefined` to return. */
export const ABSENT_PREFIX = `${VALUE_BRIDGE_PREFIX}absent_`;

/** (#8980) The IR path lowers a call of this name as the run of the realm's queued promise jobs. */
export const RUN_REALM_JOBS = `${VALUE_BRIDGE_PREFIX}run_realm_jobs`;
/** The export that runs the promise jobs a call left. */
export const RUN_JOBS = `${VALUE_BRIDGE_PREFIX}run_jobs`;
/** (#9257) The IR path lowers a call of this name to run the timers that are due. */
export const RESUME_REALM = `${VALUE_BRIDGE_PREFIX}resume_realm`;
/** (#9257) The export by which its host enters a program with timers again. */
export const RESUME = `${VALUE_BRIDGE_PREFIX}resume`;
/** (#9315) And calls of these, in the library behind `lockdown` and `harden`, as operations of the realm. */
export const BUILT_INS = `${VALUE_BRIDGE_PREFIX}built_ins`;
export const BUILT_IN_KEYS = `${VALUE_BRIDGE_PREFIX}built_in_keys`;
export const BUILT_IN_LINK = `${VALUE_BRIDGE_PREFIX}built_in_link`;
export const FREEZE_BUILT_INS = `${VALUE_BRIDGE_PREFIX}freeze_built_ins`;
export const MARK_HARDENED = `${VALUE_BRIDGE_PREFIX}mark_hardened`;
export const UNMARK_HARDENED = `${VALUE_BRIDGE_PREFIX}unmark_hardened`;

/** (#10336) Defines an own enumerable data field of a new record without calling an inherited setter. */
export const DEFINE_RECORD_FIELD = `${VALUE_BRIDGE_PREFIX}set`;

/** (#9300) The IR path lowers calls of these names as the realm's operations on the units of a string. */
export const TEXT_CALLS = {
  /** `(length) -> string`: a string that is still to be filled. */
  create: `${VALUE_BRIDGE_PREFIX}new_text`,
  /** `(string, index, number)`: stores the number's low 16 bits. */
  put: `${VALUE_BRIDGE_PREFIX}put_unit`,
  /** `(string, index) -> number`: NaN past the end. */
  unitAt: `${VALUE_BRIDGE_PREFIX}unit_at`,
} as const;

/**
 * The source that a file of the bridge declares them with. It never runs (`ir/realm/compiler-calls.ts`), but what the
 * functions return is the type of the calls.
 */
export const TEXT_CALL_TYPES = `function ${TEXT_CALLS.create}(n) { return ""; }
function ${TEXT_CALLS.put}(t, i, c) {}
function ${TEXT_CALLS.unitAt}(t, i) { return 0; }
`;

/**
 * (#9300) How many code units one number carries, the first one in its low 16 bits. A double holds 53 bits exactly, so
 * no more fit; both sides write the three out.
 */
export const TEXT_PACK = 3;

export function isValueBridgeName(name: string): boolean {
  return name.startsWith(VALUE_BRIDGE_PREFIX);
}

/** Whether a file is one that the compiler joins to the program for the bridge (`value-bridge-handles.ts`). */
export function isValueBridgeFile(fileName: string): boolean {
  return isValueBridgeName(fileName.slice(Math.max(fileName.lastIndexOf("/"), fileName.lastIndexOf("\\")) + 1));
}

/** Answers of the module's `kind(value)`. */
export const VALUE_KIND = {
  undefined: 0,
  null: 1,
  boolean: 2,
  number: 3,
  string: 4,
  bigint: 5,
  function: 6,
  symbol: 7,
  array: 8,
  object: 9,
  error: 10,
  map: 11,
  set: 12,
  date: 13,
  promise: 14,
  bytes: 15,
  regexp: 16,
} as const;

/**
 * A wrapper export is `<prefix><form>_<types>_<public name>`:
 * - `call`: takes and returns `any`. `types` is the typed array to rebuild from the result, which the module's own
 *   arrays no longer tell apart, or `any`.
 * - `rest`: the same, and the last parameter is the array of the remaining arguments.
 * - `scalar`: typed parameters. `types` has one letter for each and one for the result: `s`tring, `n`umber,
 *   `b`oolean, `v`oid; a capital letter is an optional parameter.
 */
export const VALUE_BRIDGE_WRAPPER = new RegExp(`^${VALUE_BRIDGE_PREFIX}(call|rest|scalar)_([A-Za-z0-9]+)_(.*)$`);

/** `Float16Array` is last: an engine that lacks it gets no further than the type of an array it has. */
export const TYPED_ARRAY_NAMES = [
  "Uint8Array",
  "Uint8ClampedArray",
  "Int8Array",
  "Uint16Array",
  "Int16Array",
  "Uint32Array",
  "Int32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "Float16Array",
] as const;
export type TypedArrayName = (typeof TYPED_ARRAY_NAMES)[number];
