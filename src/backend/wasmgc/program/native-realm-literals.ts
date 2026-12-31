// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { unstoredOwnKeys } from "../../../runtime/contracts/realm-own-misses.js";
import { REALM_ARRAY_LITERALS } from "../../../runtime/wasmgc/values/realm-array-bodies.js";
import {
  assertNativeRealmRequirementsIssued,
  heldCatalogRows,
  heldCatalogRowTexts,
  unheldKeysOf,
  type NativeRealmRequirements,
} from "../../../ir/program/native-realm-requirements.js";
import type { IrStringEncoding } from "../../../ir/core/string-types.js";
import {
  ARRAY_BUFFER_PROTOTYPE_ID,
  BIGINT_ARRAY_PROTOTYPE_ID,
  REGEXP_PROTOTYPE_SOURCE,
  regexpGetterId,
  TYPED_ARRAY_PROTOTYPE_ID,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { IMMUTABLE_BUFFER_IDS, IMMUTABLE_BUFFER_MESSAGE } from "../../../runtime/contracts/realm-buffer-family.js";
import { REALM_BUFFER_LITERALS } from "../../../runtime/wasmgc/values/realm-buffer-bodies.js";
import { realmTypedArrayLiterals } from "../../../runtime/wasmgc/values/realm-typed-array-bodies.js";
import { NATIVE_BUILTIN_FUNCTION_LITERALS } from "../resources/native-builtin-function-requests.js";
import { NATIVE_OBJECT_DESCRIPTOR_LITERALS } from "../resources/native-object-descriptors.js";
import { nativeSourceObjectLiterals } from "../resources/native-source-objects.js";
import { holdsSymbolDescriptionGetter } from "../resources/native-realm-symbols.js";
import { WELL_KNOWN_SYMBOL_DESCRIPTIONS } from "../../../runtime/wasmgc/values/symbol-realm-bodies.js";

export interface NativeRealmLiteralPlan {
  readonly requirements: NativeRealmRequirements;
  readonly utf8Storage: boolean;
  readonly literals: readonly { readonly value: string; readonly encoding: IrStringEncoding }[];
}
const owners = new WeakMap<
  NativeRealmLiteralPlan,
  { readonly requirements: NativeRealmRequirements; readonly utf8Storage: boolean }
>();
const cache = new WeakMap<NativeRealmRequirements, Map<boolean, NativeRealmLiteralPlan>>();
function fail(detail: string): never {
  throw Error("native realm literals: " + detail);
}
/** (#8847) Whether `exec` builds the `d` flag's indices: a literal has the flag, or a RegExp is made at run time. */
export function buildsMatchIndices({ program, description: { features } }: NativeRealmRequirements): boolean {
  return (
    features.includes("js.object.regexp-exec") &&
    (features.includes("js.object.construct-regexp") ||
      program.runtimeSupport?.regexpLiterals?.rows.some(({ flags }) => flags.includes("d")) === true)
  );
}
/** Authenticate before a cache hit; the cache does not grant currentness. */
export function planNativeRealmLiterals(
  requirements: NativeRealmRequirements,
  utf8Storage: boolean,
): NativeRealmLiteralPlan {
  assertNativeRealmRequirementsIssued(requirements);
  if (typeof utf8Storage !== "boolean") fail("invalid encoding selection");
  const prior = cache.get(requirements)?.get(utf8Storage);
  if (prior) return prior;
  const heldRows = heldCatalogRows(requirements.description);
  const heldIds = new Set(heldRows.map(({ id }) => id));
  const unheld = unheldKeysOf(requirements.description);
  const texts = [
    ...new Set([
      "TypeError",
      "Value is not callable",
      ...NATIVE_BUILTIN_FUNCTION_LITERALS,
      ...NATIVE_OBJECT_DESCRIPTOR_LITERALS,
      ...(requirements.description.globalKeys?.declared.map(({ name }) => name) ?? []),
      ...(requirements.description.globalKeys?.realm ?? []),
      ...nativeSourceObjectLiterals(requirements.description.features),
      // (#7692) The keys the realm left out, where the program asks whether a key names one.
      ...(unheld ? [...unheld.error, ...unheld.boundFunction, ...unheld.objects.flatMap(({ keys }) => keys)] : []),
      // (#7354 A1) The array define's messages and the error it throws, where the realm holds arrays.
      ...(heldRows.some((row) => row.array) ? [...REALM_ARRAY_LITERALS, "RangeError"] : []),
      // (#7932) The buffer bodies' alike, where the realm holds the buffer family.
      ...(heldIds.has(ARRAY_BUFFER_PROTOTYPE_ID) ? [...Object.values(REALM_BUFFER_LITERALS), "RangeError"] : []),
      ...(IMMUTABLE_BUFFER_IDS.some((id) => heldIds.has(id)) ? [IMMUTABLE_BUFFER_MESSAGE] : []),
      // (#7978) The TypedArray bodies' messages and tags, where the realm holds the TypedArrays.
      ...(heldIds.has(TYPED_ARRAY_PROTOTYPE_ID)
        ? realmTypedArrayLiterals(
            heldIds.has(BIGINT_ARRAY_PROTOTYPE_ID),
            requirements.description.features.includes("js.object.set-integrity"),
          )
        : []),
      // (#7739) The `source` getter's answer for %RegExp.prototype%.
      ...(heldIds.has(regexpGetterId("source")) ? [REGEXP_PROTOTYPE_SOURCE] : []),
      ...(buildsMatchIndices(requirements) ? ["indices"] : []),
      // (#7934) The `description` getter's answers for the well-known symbols.
      ...(holdsSymbolDescriptionGetter(requirements.description.intrinsics) ? WELL_KNOWN_SYMBOL_DESCRIPTIONS : []),
      // (#7354 G1) Only the rows the realm holds: a family the program never reaches adds no string to it.
      ...heldCatalogRowTexts(heldRows),
      // (#9787) The names a list of them completes an object held in part with (`unstoredNames`), and those it stores.
      ...(requirements.description.features.includes("js.object.own-names")
        ? heldRows.flatMap(({ id, callable }) => (callable ? [] : (unstoredOwnKeys(id) ?? [])))
        : []),
    ]),
  ];
  const selected = texts.map((value) =>
    Object.freeze({ value, encoding: utf8Storage ? ("utf8-guaranteed" as const) : ("wtf16" as const) }),
  );
  // Flattening and String creation require these canonical carriers even with
  // UTF8 primary storage. Retain selected UTF8 literals alongside prerequisites.
  for (const value of ["", "length"])
    if (!selected.some((row) => row.value === value && row.encoding === "wtf16"))
      selected.push(Object.freeze({ value, encoding: "wtf16" as const }));
  const pack = Object.freeze({
    requirements,
    utf8Storage,
    literals: Object.freeze(selected),
  });
  owners.set(pack, { requirements, utf8Storage });
  let encodings = cache.get(requirements);
  if (!encodings) cache.set(requirements, (encodings = new Map()));
  encodings.set(utf8Storage, pack);
  return pack;
}
export function requireNativeRealmLiteralPlan(
  pack: NativeRealmLiteralPlan,
  requirements: NativeRealmRequirements,
  utf8Storage: boolean,
): NativeRealmLiteralPlan {
  const owner = owners.get(pack);
  if (!owner || owner.requirements !== requirements || owner.utf8Storage !== utf8Storage)
    fail("foreign, copied or substituted literal plan");
  if (planNativeRealmLiterals(requirements, utf8Storage) !== pack) fail("detached literal plan");
  return pack;
}
export interface NativeRealmLiteralInput {
  readonly realmRequirements?: NativeRealmRequirements;
  readonly realmLiterals?: NativeRealmLiteralPlan;
}
/** Both absent, or the exact issued pair in visible data fields. No getter is evaluated. */
export function readNativeRealmLiteralInput(input: NativeRealmLiteralInput, utf8Storage: boolean) {
  const requirements = Object.getOwnPropertyDescriptor(input, "realmRequirements"),
    literals = Object.getOwnPropertyDescriptor(input, "realmLiterals");
  if (!requirements && !literals) {
    if ("realmRequirements" in input || "realmLiterals" in input) fail("inherited realm input");
    return undefined;
  }
  for (const field of [requirements, literals])
    if (!field || !Object.hasOwn(field, "value") || !field.enumerable || !field.value)
      fail("realm requirements/literals must be a complete own enumerable data pair");
  const realmRequirements = requirements!.value as NativeRealmRequirements;
  const realmLiterals = requireNativeRealmLiteralPlan(literals!.value, realmRequirements, utf8Storage);
  return { realmRequirements, realmLiterals };
}
