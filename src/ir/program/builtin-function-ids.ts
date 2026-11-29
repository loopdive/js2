// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 P1, G1, #7557) The realm's built-in function objects the IR names: their catalog ids, the member names a
 * program reads them under, and which of them the catalog marks native. The realm catalog
 * (`runtime/contracts/native-realm-catalog.ts`) is the one source; every IR reader reads it here.
 */
import {
  FUNCTION_PROTOTYPE_ID,
  HELD_OBJECT_STATICS,
  NATIVE_OBJECT_PROTOTYPE_CONVERSIONS,
  NATIVE_OBJECT_PROTOTYPE_METHODS,
  NATIVE_PROTOTYPE_METHODS,
  NATIVE_REALM_CATALOG,
  NATIVE_VALUE_INTRINSICS,
  STRING_TRIM_METHOD,
  realmMethodId,
  type NativeObjectPrototypeConversion,
  type NativeObjectPrototypeMethod,
  type NativeObjectStatic,
  type NativeWrapperConstructor,
} from "../../runtime/contracts/native-realm-catalog.js";

/** The catalog `length` of every callable the catalog marks native, by id: built once, read per member access. */
const NATIVE_LENGTHS: ReadonlyMap<string, number> = new Map(
  NATIVE_REALM_CATALOG.intrinsics.flatMap(({ id, callable }) =>
    callable?.implementation === "native" ? [[id, callable.length] as const] : [],
  ),
);
/** The catalog `length` of `parent.name` when the catalog marks it native. */
const nativeLength = (parent: string, name: string): number | undefined =>
  NATIVE_LENGTHS.get(realmMethodId(parent, name));

/**
 * (#7354 O1) `Object.<name>` with its catalog `length` when the catalog marks it native (`NATIVE_OBJECT_STATICS`): the
 * IR's one read of which statics the Prepared path lowers.
 */
export function nativeObjectStatic(
  name: string,
): { readonly name: NativeObjectStatic; readonly length: number } | undefined {
  const length = nativeLength("Object", name);
  return length === undefined ? undefined : { name: name as NativeObjectStatic, length };
}

/**
 * (#7354 P1) `name` when the catalog marks `%Object.prototype.<name>%` native: the realm's Object.prototype holds it as
 * a built-in function object (`NATIVE_OBJECT_PROTOTYPE_METHODS`).
 */
export const nativeObjectPrototypeMethod = (name: string): NativeObjectPrototypeMethod | undefined =>
  nativeLength("Object.prototype", name) === undefined || objectPrototypeConversion(name) !== undefined
    ? undefined
    : (name as NativeObjectPrototypeMethod);

/** (#7580) The catalog id of the `Object` static `name` (`%Object.defineProperty%`). */
export const objectStaticId = (name: string): string => realmMethodId("Object", name);

/** (#7580) The `Object` statics a realm holds as function values (`identityOnly` of `%Object%`). */
export { HELD_OBJECT_STATICS };

/** (#7354 P1) The catalog id of the native Object.prototype method `name`, (#7574) a conversion method's too. */
export const objectPrototypeMethodId = (name: NativeObjectPrototypeMethod | NativeObjectPrototypeConversion): string =>
  realmMethodId("Object.prototype", name);

/** (#7574) `name` when it is an Object.prototype method a realm holds with `Object` (`toString`, `valueOf`, …). */
export const objectPrototypeConversion = (name: string): NativeObjectPrototypeConversion | undefined =>
  (NATIVE_OBJECT_PROTOTYPE_CONVERSIONS as readonly string[]).includes(name)
    ? (name as NativeObjectPrototypeConversion)
    : undefined;

export { STRING_TRIM_METHOD, realmMethodId };

/** (#7354 G1) The catalog ids of `%Error%` and of `Error.prototype.toString`. */
export const ERROR_ID = "%Error%";
export const ERROR_TO_STRING_ID = realmMethodId("Error.prototype", "toString");
/** (#7609) The catalog id of the global object. */
/** (#7352) The catalog id of `Array.isArray`, a static the realm holds as a function value. */
export const IS_ARRAY_ID = realmMethodId("Array", "isArray");
/** (#7557) The catalog ids of `Function.prototype` and of `Function.prototype.call`; the P1 methods' names. */
export { FUNCTION_PROTOTYPE_ID, NATIVE_OBJECT_PROTOTYPE_METHODS };
export const FUNCTION_CALL_ID = realmMethodId("Function.prototype", "call");

/**
 * (#7352) Whether a realm that holds the family of `path`'s constructor holds the static `path` (`"Array.isArray"`) as
 * a function value, so its call is the realm's method call (`dynamic-builtin-methods.ts`) and no static fold.
 */
export const realmHoldsStatic = (path: string): boolean => NATIVE_VALUE_INTRINSICS.includes(`%${path}%`);

/** (#7354 P1, G1) The realm's selector of the built-in function object `id` (`js.object.intrinsic`). */
export const realmIntrinsicSelector = (id: string): number => NATIVE_VALUE_INTRINSICS.indexOf(id);

/** (#7557) The catalog ids of the prototype methods a realm holds by name (`NATIVE_PROTOTYPE_METHODS`), by name. */
const PROTOTYPE_METHOD_IDS: ReadonlyMap<string, string> = new Map(
  Object.entries(NATIVE_PROTOTYPE_METHODS).flatMap(([parent, names]) =>
    names.map((name): [string, string] => [name, realmMethodId(parent, name)]),
  ),
);
export const PROTOTYPE_METHOD_NAMES: ReadonlySet<string> = new Set(PROTOTYPE_METHOD_IDS.keys());
/**
 * (#7557) The member names of the built-in functions a call through a value may answer, by the group of
 * `heldBuiltinRungs` that names its rungs from it: the source walk's `methodValues` reads the same table
 * ({@link VALUE_BUILTIN_NAMES}), so a rung and the walk cannot differ.
 */
export const BUILTIN_RUNG_NAMES = Object.freeze({
  call: NATIVE_PROTOTYPE_METHODS["Function.prototype"],
  methods: NATIVE_OBJECT_PROTOTYPE_METHODS,
  trim: STRING_TRIM_METHOD,
  conversions: ["toString", "valueOf"],
  isArray: "isArray",
  statics: HELD_OBJECT_STATICS,
} as const);
export const VALUE_BUILTIN_NAMES: ReadonlySet<string> = new Set(Object.values(BUILTIN_RUNG_NAMES).flat());

/** (#7557) The catalog id of a wrapper prototype's method `name` (`%Number.prototype.valueOf%`). */
export const wrapperMethodId = (wrapper: NativeWrapperConstructor, name: string): string =>
  realmMethodId(`${wrapper}.prototype`, name);
