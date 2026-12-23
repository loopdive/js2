// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { preparedIrDataMismatch } from "../../../ir/program/data.js";
import { preparedValidationEnabled } from "../../../shared/contracts/prepared-validation.js";
import type { GlobalObjectEnumeration } from "../../../shared/contracts/provided-global-name.js";
import type { NativeClosureDeclarationRequirements } from "./native-closures.js";
import {
  nativeArgumentVectorReservationInventory,
  type NativeArgumentVectorReservations,
  type NativeArgumentVectorDeclarationPlan,
} from "./native-argument-vectors.js";
import {
  nativeStringLiteralReservationInventory,
  type NativeStringLiteralBinding,
  type NativeStringLiteralReservations,
} from "./native-string-literals.js";
import {
  assertNativeRealmRequirementsIssued,
  heldCatalogRows,
  heldCatalogRowTexts,
  type NativeRealmRequirements,
} from "../../../ir/program/native-realm-requirements.js";
import {
  GLOBAL_OBJECT_ID,
  NATIVE_REALM_CATALOG,
  OBJECT_PROTOTYPE_ID,
  completeRow,
  type NativeRealmIntrinsic,
} from "../../../runtime/contracts/native-realm-catalog.js";

/**
 * What a built-in entry is: one of the realm's two bootstrap functions, (#7354 P1) a method the realm's
 * Object.prototype holds, or (#7354 G1) a member of a family the realm holds (an Error constructor,
 * `Error.prototype.toString`), whose own properties and holder come from the catalog. A call of a method or a family
 * member through the dispatcher is the run-time abort: the Prepared path writes its algorithm where a call reads it
 * (`dynamic-prototype-methods.ts`, `dynamic-error-constructors.ts`).
 */
export type NativeBuiltinFunctionBehavior =
  | "function-prototype"
  | "throw-type-error"
  | "object-prototype-method"
  | "native";
/**
 * (#7354 G1) A property value the kernel seeds: a string, a number, a well-known symbol or the realm's entry or object with
 * that catalog id; (#7489) or an accessor whose getter and setter are realm entries (`writable` is then false and
 * unread), (#7739) a setter-less one without `set`.
 */
export type NativeBuiltinPropertyValue =
  | { readonly kind: "undefined" }
  | { readonly kind: "well-known-symbol"; readonly id: number }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "intrinsic"; readonly id: string }
  | { readonly kind: "accessor"; readonly get: string; readonly set?: string };
/** (#7354 G1) A property the kernel seeds on an entry's bag or on a realm object, non-enumerable unless marked. */
export interface NativeBuiltinProperty {
  readonly key: string | number;
  readonly value: NativeBuiltinPropertyValue;
  readonly writable: boolean;
  readonly configurable: boolean;
  /** (#7709) The console's methods. */
  readonly enumerable?: true;
}
/**
 * (#7354 G1) An ordinary object of a held family (a prototype object): its link, `object-prototype`, an earlier one or none;
 * (#7561) a wrapper prototype's primitive data.
 */
export interface NativeBuiltinObject {
  readonly id: string;
  readonly prototype: string | null;
  readonly primitiveData?: string | number | boolean;
  /** (#7352) %Array.prototype%, itself an array. */
  readonly array?: true;
  readonly properties: readonly NativeBuiltinProperty[];
  /** The source exposes this partial singleton’s ordinary properties; its initial shape comes from the realm catalog. */
  readonly ordinaryProperties?: true;
  /** (#7609) An object the catalog models only as an identity (`NativeRealmIntrinsic.identityOnly`). */
  readonly identityOnly?: true;
  /** (#7826) An object holding a property no program may change (`NativeRealmIntrinsic.fixed`). */
  readonly fixed?: true;
  /** (#8150) An object holding a property the realm's RegExp VM relies on (`NativeRealmIntrinsic.guarded`). */
  readonly guarded?: true;
  readonly scriptProperties?: readonly string[];
  /** (#7372 slice 3) Keys of the global object no realm property answers: a miss of one is an ordinary miss. */
  readonly createdProperties?: readonly string[];
  /** (#8045) With the global object, where a for-in can walk it: its own keys beyond those stored on it. */
  readonly globalEnumeration?: GlobalObjectEnumeration;
  /** (#8688) With the global object: the stored built-ins the program also reads without asking it. */
  readonly foldedKeys?: readonly string[];
}
export interface NativeBuiltinFunctionRequirement {
  readonly id: string;
  readonly behavior: NativeBuiltinFunctionBehavior;
  readonly signatureId: string;
  readonly metadataId: string;
  readonly initialName: string;
  readonly initialLength: number;
  readonly userFormalCount: number;
  /** `object-prototype`, `function-prototype`, or (#7354 G1) an earlier entry's id (a NativeError's %Error%). */
  readonly prototype: string;
  /** (#7354 G1) An Error constructor; its [[Construct]] is the call site's, never the kernel's. */
  readonly constructible: boolean;
  readonly aliases: readonly string[];
  /** (#7354 G1) A family member's own properties beyond `length` and `name`. */
  readonly properties?: readonly NativeBuiltinProperty[];
  /** (#7350 B3a) A family member the catalog models only as an identity (`NativeRealmIntrinsic.identityOnly`). */
  readonly identityOnly?: true;
  /** (#7580) A family member holding a property no program may change (`NativeRealmIntrinsic.fixed`). */
  readonly fixed?: true;
}
export interface NativeBuiltinFunctionRequirements {
  /** The program requests all own string names, including non-enumerable keys. */
  readonly completeOwnNames?: true;
  /**
   * The program walks all own keys, Symbols included, of any object, the realm root too: for Object integrity
   * (`freeze`, `seal`, `isFrozen`, `isSealed`) and (#8005) for Reflect.ownKeys.
   */
  readonly completeOwnKeys?: true;
  /** The program can make an object non-extensible (`Object.preventExtensions`, `freeze`, `seal`). */
  readonly nonExtensibleObjects?: true;
  /** (#8150) The program takes for-in key snapshots, which walk a partially materialized prototype too. */
  readonly forInKeys?: true;
  readonly key: string;
  readonly intrinsics: readonly NativeBuiltinFunctionRequirement[];
  /** (#7354 G1) The held families' ordinary objects, each after the object it links to. */
  readonly objects?: readonly NativeBuiltinObject[];
  /** (#7574) The realm root's properties whose value is a held family member (its `constructor`, held methods). */
  readonly root?: readonly NativeBuiltinProperty[];
}
export interface NativeBuiltinFunctionRequestDependencies {
  readonly arguments: NativeArgumentVectorReservations;
  readonly argumentPlan: NativeArgumentVectorDeclarationPlan;
  readonly strings: NativeStringLiteralReservations;
}
/** Symbolic extension of the sole closure issuer, not a parallel closure pack. */
export interface NativeBuiltinFunctionRequestIssuer {
  readonly requests: NativeClosureDeclarationRequirements["requests"];
  readonly referenceTypes: readonly TypeReservation[];
}
export interface NativeBuiltinFunctionRequests extends NativeBuiltinFunctionRequestIssuer {
  readonly requirements: NativeBuiltinFunctionRequirements;
  readonly partialOwnNames: readonly string[];
  readonly partialOwnKeys: readonly string[];
}
export interface NativePublicBuiltinFunctionRequest {
  readonly intrinsic: NativeRealmIntrinsic & { readonly callable: NonNullable<NativeRealmIntrinsic["callable"]> };
  readonly signatureId: string;
  readonly metadataId: string;
}
/**
 * Full catalog declarations, including unavailable algorithms: (#7354 G1) every row the realm holds
 * (`heldCatalogRows`). This is never a completion grant.
 */
export interface NativePublicBuiltinFunctionRequests extends NativeBuiltinFunctionRequestIssuer {
  readonly realm: NativeRealmRequirements;
  readonly key: string;
  readonly intrinsics: readonly NativePublicBuiltinFunctionRequest[];
}
export const NATIVE_BUILTIN_FUNCTION_LITERALS = Object.freeze([
  "",
  "length",
  "name",
  "TypeError: incompatible native builtin function",
  "TypeError: native builtin is not a constructor",
  "TypeError: restricted function property",
  "TypeError: native builtin initialization failed",
  "TypeError: read only native builtin property",
]);
interface Owner {
  readonly tx: PhysicalModuleReservations;
  readonly original: NativeBuiltinFunctionRequirements;
  readonly dependencies: NativeBuiltinFunctionRequestDependencies;
  readonly identities: NativeBuiltinFunctionRequestDependencies;
  readonly literals: readonly NativeStringLiteralBinding[];
}
const owners = new WeakMap<NativeBuiltinFunctionRequests, Owner>();
function fail(detail: string): never {
  throw new Error("native builtin function requests: " + detail);
}

/** Inspect descriptors before reading caller input: getters must never run during authentication. */
export function assertBuiltinFunctionDataRecord(value: object): void {
  if (!value || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null))
    fail("non-plain input record");
  for (const key of Reflect.ownKeys(value))
    if (
      typeof key !== "string" ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, "value") ||
      !Object.getOwnPropertyDescriptor(value, key)!.enumerable
    )
      fail("non-data input record");
}
function dataTree(value: unknown): void {
  if (typeof value === "function" || typeof value === "symbol") fail("non-data requirement value");
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1)
      fail("noncanonical input array");
    for (let index = 0; index < value.length; index++) {
      const field = Object.getOwnPropertyDescriptor(value, String(index));
      if (!field || !Object.hasOwn(field, "value")) fail("non-data input array");
      dataTree(field.value);
    }
  } else {
    assertBuiltinFunctionDataRecord(value);
    Object.values(value).forEach(dataTree);
  }
}
function validateRequirements(input: NativeBuiltinFunctionRequirements): void {
  dataTree(input);
  if (typeof input.key !== "string" || !input.key || !Array.isArray(input.intrinsics) || !input.intrinsics.length)
    fail("invalid key or empty intrinsic population");
  const flags = ["completeOwnNames", "completeOwnKeys", "nonExtensibleObjects", "forInKeys"] as const;
  if (Object.keys(input).some((key) => !["key", "intrinsics", "objects", "root", ...flags].includes(key)))
    fail("unknown requirement field");
  for (const flag of flags) if (input[flag] !== undefined && input[flag] !== true) fail("invalid " + flag + " request");
  const ids = new Set<string>(),
    aliases = new Set<string>(),
    behaviors = new Set<string>();
  for (const row of input.intrinsics) {
    if (
      Object.keys(row).some(
        (key) =>
          ![
            "id",
            "behavior",
            "signatureId",
            "metadataId",
            "initialName",
            "initialLength",
            "userFormalCount",
            "prototype",
            "constructible",
            "aliases",
            "properties",
            "identityOnly",
            "fixed",
          ].includes(key),
      )
    )
      fail("unsupported dynamic naming, async, or constructor requirement");
    const method = row.behavior === "object-prototype-method" || row.behavior === "native";
    if (!["function-prototype", "throw-type-error", "object-prototype-method", "native"].includes(row.behavior))
      fail("unavailable intrinsic behavior");
    if (!method && behaviors.has(row.behavior)) fail("duplicate bootstrap intrinsic behavior");
    behaviors.add(row.behavior);
    // A bootstrap function is anonymous with length 0; a method carries its catalog name and length.
    if (
      typeof row.initialName !== "string" ||
      (row.initialName === "") === method ||
      !Number.isSafeInteger(row.initialLength) ||
      row.initialLength < 0 ||
      (!method && row.initialLength !== 0) ||
      row.userFormalCount !== 0
    )
      fail("unsupported intrinsic name/length/formal metadata (dynamic and infinite lengths require another owner)");
    // (#7354 G1) A family member links to %Function.prototype% or to an earlier entry (a NativeError to %Error%).
    const linked =
      row.behavior === "function-prototype"
        ? row.prototype === "object-prototype"
        : row.prototype === "function-prototype" || (row.behavior === "native" && ids.has(row.prototype));
    if (!linked || (row.constructible && row.behavior !== "native"))
      fail("unsupported prototype role or construct capability");
    for (const id of [row.id, row.signatureId, row.metadataId]) {
      if (typeof id !== "string" || !id || ids.has(id)) fail("missing or duplicate request identity");
      ids.add(id);
    }
    if (!Array.isArray(row.aliases) || !row.aliases.length) fail("empty singleton alias population");
    for (const alias of row.aliases) {
      if (typeof alias !== "string" || !alias || aliases.has(alias)) fail("conflicting singleton alias");
      aliases.add(alias);
    }
  }
  for (const object of input.objects ?? []) {
    if (!validGlobalKeys(object, object.scriptProperties, [])) fail("invalid Script global property allocation");
    if (!validGlobalKeys(object, object.createdProperties, object.scriptProperties ?? []))
      fail("invalid created Script global property");
    if (object.globalEnumeration && !validGlobalEnumeration(object, object.globalEnumeration))
      fail("invalid Script global enumeration");
  }
  if (input.intrinsics[0]?.behavior !== "function-prototype")
    fail("Function.prototype must establish the realm anchor");
}
/**
 * (#7609, #7372 slice 3) A list of the global object's Script keys: absent, or distinct non-empty names on the
 * identity-only global object that none of its catalog properties and none of `disjointFrom` name.
 */
function validGlobalKeys(
  object: NativeBuiltinObject,
  names: readonly string[] | undefined,
  disjointFrom: readonly string[],
): boolean {
  return (
    names === undefined ||
    (object.id === GLOBAL_OBJECT_ID &&
      object.identityOnly === true &&
      Array.isArray(names) &&
      names.length > 0 &&
      new Set(names).size === names.length &&
      names.every(
        (name) =>
          typeof name === "string" &&
          name.length > 0 &&
          !disjointFrom.includes(name) &&
          !object.properties.some(({ key }) => name === key),
      ))
  );
}
/**
 * (#8045) The global object's enumeration: valid declared Script keys holding every stored Script key, and distinct
 * hidden names apart from them and the created keys. A hidden name may be a stored catalog key.
 */
function validGlobalEnumeration(object: NativeBuiltinObject, { declared, hidden }: GlobalObjectEnumeration) {
  const { scriptProperties = [], createdProperties = [] } = object;
  const names = [...declared, ...hidden];
  return (
    validGlobalKeys(object, declared, []) &&
    Array.isArray(hidden) &&
    new Set(names).size === names.length &&
    hidden.every((name) => typeof name === "string" && name.length > 0 && !createdProperties.includes(name)) &&
    scriptProperties.every((name) => declared.includes(name))
  );
}
function freezeData<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freezeData);
    Object.freeze(value);
  }
  return value;
}
/** Each list gets a fresh owner audit; ordered requests retain the original first-match bindings. */
function literalBindings(
  tx: PhysicalModuleReservations,
  strings: NativeStringLiteralReservations,
  texts: readonly string[],
): NativeStringLiteralBinding[] {
  const { requests } = nativeStringLiteralReservationInventory(tx, strings);
  return texts.map((text) => {
    const binding = requests.find((request) => request.binding.text === text)?.binding;
    if (!binding) throw new Error(`native strings: missing literal ${JSON.stringify(text)}`);
    return binding;
  });
}
function authenticate(tx: PhysicalModuleReservations, dependencies: NativeBuiltinFunctionRequestDependencies) {
  assertBuiltinFunctionDataRecord(dependencies);
  if (
    Object.keys(dependencies).length !== 3 ||
    Object.keys(dependencies).some((key) => !["arguments", "argumentPlan", "strings"].includes(key))
  )
    fail("missing or unexpected dependency role");
  nativeArgumentVectorReservationInventory(tx, dependencies.arguments, dependencies.argumentPlan);
  return literalBindings(tx, dependencies.strings, NATIVE_BUILTIN_FUNCTION_LITERALS);
}
export function declareNativeBuiltinFunctionRequests(
  tx: PhysicalModuleReservations,
  requirements: NativeBuiltinFunctionRequirements,
  dependencies: NativeBuiltinFunctionRequestDependencies,
): NativeBuiltinFunctionRequests {
  if (tx.state !== "reserving") fail("declaration requires reservation phase");
  validateRequirements(requirements);
  const literals = authenticate(tx, dependencies);
  const snapshot = freezeData(structuredClone(requirements));
  const requests: NativeClosureDeclarationRequirements["requests"] = freezeData(
    snapshot.intrinsics.flatMap((row) => [
      {
        kind: "signature" as const,
        id: row.signatureId,
        allocationMode: "support" as const,
        params: [{ kind: "externref" as const }, { kind: "ref" as const, typeKey: dependencies.arguments.carrier.key }],
        results: [{ kind: "externref" as const }],
      },
      {
        kind: "metadata" as const,
        id: row.metadataId,
        signatureId: row.signatureId,
        key: requirements.key + ":intrinsic:" + row.id,
        name: row.initialName,
        length: row.initialLength,
      },
    ]),
  );
  const pack = Object.freeze({
    requirements: snapshot,
    partialOwnNames: Object.freeze(snapshot.completeOwnNames ? partialOwnKeyRows(snapshot, { allKeys: false }) : []),
    partialOwnKeys: Object.freeze(snapshot.completeOwnKeys ? partialOwnKeyRows(snapshot, { allKeys: true }) : []),
    requests,
    referenceTypes: Object.freeze([dependencies.arguments.carrier]),
  });
  owners.set(pack, {
    tx,
    original: requirements,
    dependencies,
    identities: Object.freeze({ ...dependencies }),
    literals,
  });
  return pack;
}
export function requireNativeBuiltinFunctionRequests(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionRequests,
): NativeBuiltinFunctionRequests {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx) fail("foreign or copied request issuer");
  if (preparedValidationEnabled()) assertUnalteredRequestOwner(tx, pack, owner);
  return pack;
}
/** Self-check (#7380): no compiler module altered what this owner was issued with. */
function assertUnalteredRequestOwner(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionRequests,
  owner: Owner,
): void {
  validateRequirements(owner.original);
  assertBuiltinFunctionDataRecord(owner.dependencies);
  if (
    Object.keys(owner.dependencies).length !== Object.keys(owner.identities).length ||
    Object.keys(owner.identities).some(
      (key) =>
        owner.dependencies[key as keyof NativeBuiltinFunctionRequestDependencies] !==
        owner.identities[key as keyof NativeBuiltinFunctionRequestDependencies],
    )
  )
    fail("changed dependency identities");
  if (preparedIrDataMismatch(owner.original, pack.requirements)) fail("stale builtin requirements");
  const literals = authenticate(tx, owner.dependencies);
  if (
    literals.some((binding, index) => {
      const original = owner.literals[index]!;
      return (
        binding.kind !== original.kind ||
        (binding.kind === "global"
          ? original.kind !== "global" || binding.global !== original.global
          : original.kind !== "callable" || binding.function !== original.function)
      );
    })
  )
    fail("changed literal tokens");
}
export function nativeBuiltinFunctionRequestDependencies(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionRequests,
): NativeBuiltinFunctionRequestDependencies {
  requireNativeBuiltinFunctionRequests(tx, pack);
  return owners.get(pack)!.dependencies;
}

interface PublicOwner {
  readonly tx: PhysicalModuleReservations;
  readonly realm: NativeRealmRequirements;
  readonly dependencies: NativeBuiltinFunctionRequestDependencies;
  readonly identities: NativeBuiltinFunctionRequestDependencies;
  readonly literals: readonly NativeStringLiteralBinding[];
}
const publicOwners = new WeakMap<NativePublicBuiltinFunctionRequests, PublicOwner>();
function publicLiterals(tx: PhysicalModuleReservations, owner: PublicOwner) {
  return literalBindings(tx, owner.dependencies.strings, heldCatalogRowTexts(heldCatalogRows(owner.realm.description)));
}
export function declareNativePublicBuiltinFunctionRequests(
  tx: PhysicalModuleReservations,
  realm: NativeRealmRequirements,
  dependencies: NativeBuiltinFunctionRequestDependencies,
): NativePublicBuiltinFunctionRequests {
  if (tx.state !== "reserving") fail("public declaration requires reservation phase");
  assertNativeRealmRequirementsIssued(realm);
  authenticate(tx, dependencies);
  const key = realm.description.key + ":public-builtins";
  const intrinsics = Object.freeze(
    heldCatalogRows(realm.description).flatMap((intrinsic) => {
      if (!intrinsic.callable) return [];
      if (!Number.isSafeInteger(intrinsic.callable.length) || intrinsic.callable.length < 0)
        fail("dynamic or infinite public builtin length needs its actual algorithm owner");
      return [
        Object.freeze({
          intrinsic: intrinsic as NativePublicBuiltinFunctionRequest["intrinsic"],
          signatureId: key + ":signature:" + intrinsic.id,
          metadataId: key + ":metadata:" + intrinsic.id,
        }),
      ];
    }),
  );
  const requests: NativeClosureDeclarationRequirements["requests"] = freezeData(
    intrinsics.flatMap((row) => [
      {
        kind: "signature" as const,
        id: row.signatureId,
        allocationMode: "support" as const,
        params: [{ kind: "externref" as const }, { kind: "ref" as const, typeKey: dependencies.arguments.carrier.key }],
        results: [{ kind: "externref" as const }],
      },
      {
        kind: "metadata" as const,
        id: row.metadataId,
        signatureId: row.signatureId,
        key: key + ":intrinsic:" + row.intrinsic.id,
        name: row.intrinsic.callable.initialName,
        length: row.intrinsic.callable.length,
      },
    ]),
  );
  const pack = Object.freeze({
    realm,
    key,
    intrinsics,
    requests,
    referenceTypes: Object.freeze([dependencies.arguments.carrier]),
  });
  const pending = { tx, realm, dependencies, identities: Object.freeze({ ...dependencies }), literals: [] };
  publicOwners.set(pack, { ...pending, literals: publicLiterals(tx, pending) });
  return pack;
}
export function requireNativePublicBuiltinFunctionRequests(
  tx: PhysicalModuleReservations,
  pack: NativePublicBuiltinFunctionRequests,
  expectedRealm?: NativeRealmRequirements,
): NativePublicBuiltinFunctionRequests {
  const owner = publicOwners.get(pack);
  if (!owner || owner.tx !== tx || (expectedRealm !== undefined && owner.realm !== expectedRealm))
    fail("foreign or copied public request issuer");
  if (preparedValidationEnabled()) assertUnalteredPublicRequestOwner(tx, owner);
  return pack;
}
/** Self-check (#7380), as for the bootstrap requests above. */
function assertUnalteredPublicRequestOwner(tx: PhysicalModuleReservations, owner: PublicOwner): void {
  assertNativeRealmRequirementsIssued(owner.realm);
  authenticate(tx, owner.dependencies);
  for (const role of ["arguments", "argumentPlan", "strings"] as const)
    if (owner.dependencies[role] !== owner.identities[role]) fail("changed public dependency identities");
  const literals = publicLiterals(tx, owner);
  if (literals.length !== owner.literals.length || literals.some((binding, index) => binding !== owner.literals[index]))
    fail("changed public literal tokens");
}
/** The two private issuers share transport, never their implementation or completion authority. */
export function requireNativeBuiltinFunctionRequestIssuer(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionRequestIssuer,
): NativeBuiltinFunctionRequestIssuer {
  if (owners.has(pack as NativeBuiltinFunctionRequests))
    return requireNativeBuiltinFunctionRequests(tx, pack as NativeBuiltinFunctionRequests);
  if (publicOwners.has(pack as NativePublicBuiltinFunctionRequests))
    return requireNativePublicBuiltinFunctionRequests(tx, pack as NativePublicBuiltinFunctionRequests);
  return fail("foreign or copied request issuer family");
}
export function nativePublicBuiltinFunctionRequestDependencies(
  tx: PhysicalModuleReservations,
  pack: NativePublicBuiltinFunctionRequests,
): NativeBuiltinFunctionRequestDependencies {
  requireNativePublicBuiltinFunctionRequests(tx, pack);
  return publicOwners.get(pack)!.identities;
}

type HeldOwnKeys = Pick<NativeBuiltinObject, "id" | "identityOnly" | "fixed" | "globalEnumeration"> & {
  readonly properties?: readonly { readonly key: string | number }[];
};
/**
 * (#8547) Whether `held` stores every own property of the complete row of its catalog `row` (a function's `length` and
 * `name` are the kernel's). It stores only properties of that row, so their number decides.
 */
function holdsCompleteRow({ identityOnly, properties }: HeldOwnKeys, row: NativeRealmIntrinsic): boolean {
  const complete = identityOnly ? undefined : completeRow(row.id);
  return complete !== undefined && properties?.length === complete.properties.length - (row.callable ? 2 : 0);
}
/**
 * The held catalog rows a complete own-key query must refuse because the realm did not seed all of their keys: the
 * string keys for a full own-name query, or with `allKeys` (the Object integrity walk) every key, Symbols
 * included, of every row and of the realm root (Object.prototype, its held keys the root's properties and the
 * Object.prototype methods). That walk also reads or sets the attributes of every key, which an identity-only row's
 * catalog does not list completely and a fixed row's must keep: it refuses those rows whole. (#8547) A row that stores its
 * complete list is refused by neither: its fixed mark aborts a define.
 */
function partialOwnKeyRows(
  requests: NativeBuiltinFunctionRequirements,
  { allKeys }: { readonly allKeys: boolean },
): string[] {
  const root: HeldOwnKeys = {
    id: OBJECT_PROTOTYPE_ID,
    properties: [
      ...(requests.root ?? []),
      ...requests.intrinsics
        .filter(({ behavior }) => behavior === "object-prototype-method")
        .map(({ initialName }) => ({ key: initialName })),
    ],
  };
  const rows: readonly HeldOwnKeys[] = [
    ...requests.intrinsics,
    ...(requests.objects ?? []),
    ...(allKeys ? [root] : []),
  ];
  return rows.flatMap((held) => {
    const row = NATIVE_REALM_CATALOG.intrinsics.find(
      ({ id, callable }) =>
        id === held.id || (NATIVE_REALM_CATALOG.bootstrap.includes(id) && callable?.implementation === held.id),
    );
    if (!row) throw new Error("native realm: unknown own names receiver " + held.id);
    if (holdsCompleteRow(held, row)) return [];
    if (allKeys && (held.identityOnly || held.fixed)) return [held.id];
    // (#8688) Its enumeration names every string key it does not store.
    if (!allKeys && held.globalEnumeration) return [];
    // (#7816) A partially materialized ordinary singleton already rejects enumeration in the bag's ownKeys.
    // Its stored entries only suffice for individual keys; comparing the complete catalog again adds no protection.
    if (!row.callable && row.identityOnly && row.initialStringKeys) return [];
    const partial = row.properties.some(({ key }) =>
      key.kind === "string"
        ? !(row.callable && (key.value === "length" || key.value === "name")) &&
          !held.properties?.some((property) => property.key === key.value)
        : allKeys,
    );
    return partial ? [held.id] : [];
  });
}
