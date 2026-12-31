// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The realm catalog's row types and the builders of its rows (`native-realm-catalog.ts`). */
import type { RealmMethod } from "../../shared/contracts/realm-method.js";
import type { WellKnownSymbolName } from "./well-known-symbols.js";

/** Semantic data only. A catalog entry is never an implementation or completion capability.
 * ECMA-262 2026 §§9.3.2, 10.2.4, 18, 20.1, 20.2:
 * https://tc39.es/ecma262/2026/multipage/fundamental-objects.html
 */
export type NativeRealmPropertyKey =
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "symbol"; readonly value: `Symbol.${WellKnownSymbolName}` };
export type NativeRealmPropertyValue =
  | { readonly kind: "undefined" }
  | { readonly kind: "well-known-symbol"; readonly id: number }
  | { readonly kind: "intrinsic"; readonly id: string }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "boolean"; readonly value: boolean };
export type NativeRealmProperty = {
  readonly key: NativeRealmPropertyKey;
  /** Enumerable only on (#7709) the console's methods, which node's console makes enumerable. */
  readonly enumerable: boolean;
  readonly configurable: boolean;
  readonly normativeOptional?: true;
  readonly legacy?: true;
} & (
  | { readonly kind: "data"; readonly writable: boolean; readonly value: NativeRealmPropertyValue }
  | { readonly kind: "accessor"; readonly get: string; readonly set?: string }
);
export interface NativeRealmIntrinsic {
  readonly id: string;
  /**
   * (#7354 G1) The realm value whose presence in a realm brings this row: a family's constructor (the Error family's
   * prototypes and methods come with it), or (#7561) the row itself, a wrapper family member a realm holds one by one.
   * A row without one belongs to every realm. What a realm holds, and so the literals it carries, follows this field.
   */
  readonly heldWith?: string;
  /**
   * (#7350 B3a) The realm models only this row's identity and the own properties named here (`length`, `name`,
   * Number's eight constants, (#7561) `prototype`): the rest of `properties` (the statics) is catalog data no realm
   * holds yet (`modelledRow`). A query that misses the modelled properties is unknown unless the full
   * constructor row proves its absence (see `lacksOwnKey`).
   */
  readonly identityOnly?: readonly string[];
  /** Complete initial string-key set for ordinary reads of a partially materialized singleton. */
  readonly initialStringKeys?: readonly string[];
  /**
   * (#8138) `properties` lists every own key, string and symbol: where a realm holds each, an own-key walk is exact.
   * Without it an object may own a key the catalog does not list (%Date.prototype%'s @@toPrimitive).
   */
  readonly listsEveryOwnKey?: true;
  /**
   * (#7580) The own properties whose value the Prepared path answers without reading them (an `Object` static's call,
   * `src/ir/realm/realm-static-call.ts`), which holds only while each is the realm's. Where a realm holds one, the kernel
   * aborts a define on the row, function or plain object, and a [[Set]] or a delete that would take effect
   * (`BUILTIN_FIXED_FLAG`); where it holds none, a write of one misses the identity row, which aborts already.
   */
  readonly fixed?: readonly string[];
  /**
   * (#7826, #8150) The own properties the realm answers for without reading them: the RegExp VM from a RegExp's matcher
   * (flags, `exec`, `constructor`), the string scans, (#9680) a TypedArray's `length`. A realm that holds one of them marks
   * the object. Unlike `fixed`, a write takes effect: a write of any property, one the object lacks included, clears the
   * mark (`BUILTIN_GUARDED_FLAG`), after which the realm reads the properties.
   */
  readonly guarded?: readonly string[];
  /** (#7350 B3b-0) A wrapper prototype's [[StringData]], [[NumberData]] or [[BooleanData]] (§22.1.3, §21.1.3, §20.3.3). */
  readonly primitiveData?: string | number | boolean;
  /** (#7352) An Array exotic object: %Array.prototype% is itself an array (§23.1.3). */
  readonly array?: true;
  readonly aliases: readonly string[];
  readonly prototype: string | null;
  readonly extensible: boolean;
  readonly immutablePrototype: boolean;
  readonly constructible: boolean;
  readonly normativeOptional: boolean;
  readonly legacy: boolean;
  readonly properties: readonly NativeRealmProperty[];
  readonly callable?: {
    readonly initialName: string;
    readonly length: number;
    readonly algorithm: string;
    /**
     * (#7354 O1) `native`: the Prepared path lowers the built-in's call form (`src/ir/realm/realm-static-call.ts`); (P1, G1)
     * for a member of `NATIVE_VALUE_INTRINSICS`, the realm also holds it as a function object.
     */
    readonly implementation: "function-prototype" | "throw-type-error" | "native" | "unavailable";
    readonly requires: readonly string[];
  };
}
export const objectPrototype = "%Object.prototype%",
  functionPrototype = "%Function.prototype%",
  throwTypeError = "%ThrowTypeError%";
const key = (value: string): NativeRealmPropertyKey => ({ kind: "string", value });
export function data(
  name: string,
  value: NativeRealmPropertyValue,
  writable = true,
  configurable = true,
  enumerable = false,
): NativeRealmProperty {
  return { key: key(name), kind: "data", value, writable, enumerable, configurable };
}
export function reference(
  name: string,
  id: string,
  writable = true,
  configurable = true,
  enumerable = false,
): NativeRealmProperty {
  return data(name, { kind: "intrinsic", id }, writable, configurable, enumerable);
}
/** An accessor property; (#7739) without `set`, its [[Set]] is undefined. */
export function accessor(name: string, get: string, set?: string): NativeRealmProperty {
  return {
    key: key(name),
    kind: "accessor",
    get,
    ...(set === undefined ? {} : { set }),
    enumerable: false,
    configurable: true,
  };
}
export function callable(
  id: string,
  initialName: string,
  length: number,
  algorithm: string,
  requires: readonly string[],
  properties: readonly NativeRealmProperty[] = [],
  constructible = false,
  implementation: NonNullable<NativeRealmIntrinsic["callable"]>["implementation"] = "unavailable",
  legacy = false,
): NativeRealmIntrinsic {
  const restricted = id === throwTypeError;
  return {
    id,
    aliases: [id],
    prototype: id === functionPrototype ? objectPrototype : functionPrototype,
    extensible: !restricted,
    immutablePrototype: false,
    constructible,
    normativeOptional: legacy,
    legacy,
    callable: { initialName, length, algorithm, implementation, requires },
    properties: [
      data("length", { kind: "number", value: length }, false, !restricted),
      data("name", { kind: "string", value: initialName }, false, !restricted),
      ...properties,
    ],
  };
}
/** The function of one half of the accessor property `name`, whose algorithm is `half` of `property` (`RegExp.input`). */
export const accessorFunction = (
  half: "get" | "set",
  id: string,
  name: string,
  property: string,
  requires: readonly string[],
  implementation: NonNullable<NativeRealmIntrinsic["callable"]>["implementation"] = "unavailable",
  legacy = false,
): NativeRealmIntrinsic =>
  callable(
    id,
    `${half} ${name}`,
    half === "get" ? 0 : 1,
    `${half} ${property}`,
    requires,
    [],
    false,
    implementation,
    legacy,
  );
/** The functions of the native accessor property `key` of `parent`, each held on its own; `legacy`: an Annex B member's. */
export const accessorPairRows = (
  parent: string,
  key: string,
  halves: Readonly<Record<"get" | "set", { readonly id: string; readonly needs: readonly string[] }>>,
  legacy = false,
): readonly NativeRealmIntrinsic[] =>
  (["get", "set"] as const).map((half) => {
    const { id, needs } = halves[half];
    return { ...accessorFunction(half, id, key, `${parent}.${key}`, needs, "native", legacy), heldWith: id };
  });
export const realmMethodId = (parent: string, name: string) => `%${parent}.${name}%`;
export const methodProperties = (parent: string, rows: readonly RealmMethod[], enumerable = false) =>
  rows.map(([name]) => reference(name, realmMethodId(parent, name), true, true, enumerable));
/** An Annex B member's property: Normative Optional and legacy. */
export const legacyProperty = (row: NativeRealmProperty): NativeRealmProperty => ({
  ...row,
  normativeOptional: true,
  legacy: true,
});
const TO_STRING_TAG_KEY: NativeRealmPropertyKey = { kind: "symbol", value: "Symbol.toStringTag" };
/** An object's own `@@toStringTag` (non-writable, configurable). */
export const toStringTag = (value: string): NativeRealmProperty => ({
  ...data("", { kind: "string", value }, false),
  key: TO_STRING_TAG_KEY,
});
/** `property` under the well-known symbol `value` instead of its string key. */
export const symbolKeyed = (
  property: NativeRealmProperty,
  value: Extract<NativeRealmPropertyKey, { kind: "symbol" }>["value"],
): NativeRealmProperty => ({ ...property, key: { kind: "symbol", value } });

/** Collect each reference once in catalog order. Explicit aliases precede the paths through other intrinsics. */
export function withAliases(rows: readonly NativeRealmIntrinsic[]): NativeRealmIntrinsic[] {
  const aliases = new Map(rows.map((row) => [row.id, new Set(row.aliases)]));
  aliases.get("%Object%")?.add("Object");
  aliases.get("%Function%")?.add("Function");
  for (const parent of rows) {
    const owner = parent.id.slice(1, -1);
    for (const property of parent.properties) {
      const { kind, value } = property.key;
      const path = owner + (kind === "string" ? "." + value : `[@@${value.slice("Symbol.".length)}]`);
      if (property.kind === "data") {
        if (property.value.kind === "intrinsic") aliases.get(property.value.id)?.add(path);
      } else {
        aliases.get(property.get)?.add(path + ".get");
        if (property.set) aliases.get(property.set)?.add(path + ".set");
      }
    }
  }
  return rows.map((row) => ({ ...row, aliases: [...aliases.get(row.id)!] }));
}
