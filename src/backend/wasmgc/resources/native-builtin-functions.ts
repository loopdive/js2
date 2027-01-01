// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { preparedValidationEnabled } from "../../../shared/contracts/prepared-validation.js";
import { absentSymbolIds } from "../../../runtime/contracts/absent-symbols.js";
import { COLLECTION_SLOT } from "../../../runtime/wasmgc/values/realm-collection-bodies.js";
import { firstSlot } from "./native-slot-carriers.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  PhysicalModuleReservations,
  FunctionReservation,
  GlobalReservation,
  TypeReservation,
  TagReservation,
  TagImportReservation,
} from "../../../wasm/physical/module-reservations.js";
import { preparedIrDataMismatch } from "../../../ir/program/data.js";
import {
  buildArgumentVectorNewBody,
  buildArgumentVectorPushLocals,
  buildArgumentVectorPushBody,
} from "../../../runtime/wasmgc/values/argument-vector-bodies.js";
import {
  createBuiltinFunctionRealmType,
  createBuiltinFunctionType,
} from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  BUILTIN_BUCKETS,
  buildBuiltinFunctionAlgorithmDefinition,
  buildBuiltinFunctionInitializer,
  readBuiltinRealmGlobal,
  buildBuiltinFunctionMatchDefinition,
  buildBuiltinFunctionLiftedDefinition,
  buildBuiltinFunctionCallDefinition,
  buildBuiltinFunctionMethodDefinition,
  buildBuiltinFunctionSingletonDefinition,
  buildBuiltinFunctionSlotDefinition,
  builtinFailure,
  builtinUndefined,
} from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { buildProgramAccessorDefinition } from "../../../runtime/wasmgc/values/program-accessor-body.js";
import {
  buildBuiltinFunctionFindOwn,
  buildUnmodelledDispatch,
  buildBuiltinFunctionHasOwn,
  buildBuiltinFunctionDefine,
  buildBuiltinFunctionGetOwn,
  buildBuiltinFunctionOwnDescriptor,
  buildBuiltinFunctionDeleteOwn,
  buildBuiltinFunctionExtensibility,
  buildBuiltinFunctionWriteOwn,
  buildBuiltinFunctionWriteOwnStrict,
  buildBuiltinFunctionOwnKeys,
  type OwnMissKeys,
  type VirtualIndices,
} from "../../../runtime/wasmgc/values/builtin-function-property-bodies.js";
import { denseArrayField } from "../../../runtime/wasmgc/values/dense-array-bodies.js";
import {
  buildStringExoticIndexDefinition,
  buildStringVirtualOwnDescriptorDefinition,
} from "../../../runtime/wasmgc/values/string-exotic-bodies.js";
import { buildStringKeyOrderDefinition } from "../../../runtime/wasmgc/values/string-own-keys-body.js";
import {
  buildBuiltinFunctionLookup,
  buildBuiltinFunctionGet,
  buildBuiltinFunctionHas,
  buildBuiltinFunctionSetPrototype,
  type BuiltinFunctionPrototypeOperands,
} from "../../../runtime/wasmgc/values/builtin-function-prototype-bodies.js";
import {
  declareNativeBuiltinFunctionRequests,
  requireNativeBuiltinFunctionRequests,
  nativeBuiltinFunctionRequestDependencies,
  assertBuiltinFunctionDataRecord,
  NATIVE_BUILTIN_FUNCTION_LITERALS,
  type NativeBuiltinFunctionRequests,
  type NativeBuiltinFunctionRequirements,
  type NativeBuiltinFunctionRequirement,
  type NativeBuiltinObject,
} from "./native-builtin-function-requests.js";
import {
  nativeClosureBindings,
  nativeClosureReservationInventory,
  type NativeClosureReservations,
  type NativeClosureDeclarationPlan,
  type NativeClosureMetadataBinding,
} from "./native-closures.js";
import {
  nativeObjectDescriptorReservationInventory,
  requireCompletedNativeObjectDescriptors,
  type NativeObjectDescriptorReservations,
  type NativeObjectDescriptorDependencies,
} from "./native-object-descriptors.js";
import { nativeStringLiteralInstrs } from "./native-string-literals.js";
import {
  buildErrorCreateDefinition,
  type ErrorCreateOperands,
} from "../../../runtime/wasmgc/values/realm-family-bodies.js";
import { buildGlobalKeyStateDefinition, globalKeyTable } from "../../../runtime/wasmgc/values/global-key-bodies.js";
import {
  GENERATOR_FUNCTION_PROTOTYPE_ID,
  GLOBAL_OBJECT_ID,
  NATIVE_ERROR_CONSTRUCTORS,
  NATIVE_WRAPPER_CONSTRUCTORS,
  initialObjectStringKeys,
  listsEveryOwnKey,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { buildHeldInPartMiss, keyHashes } from "../../../runtime/wasmgc/values/held-in-part-miss.js";
import { lacksOwnKey, unstoredOwnKeys } from "../../../runtime/contracts/realm-own-misses.js";
import { PROGRAM_ACCESSOR_HALVES } from "../../../runtime/contracts/program-accessors.js";
import { realmMethodId } from "../../../runtime/contracts/native-realm-catalog.js";
import { wrapperOfConstant, wrapperThisValue } from "../../../runtime/wasmgc/values/primitive-wrapper-bodies.js";
import { withOwnElement } from "../../../runtime/wasmgc/values/realm-typed-array-access.js";
import { converting, realmWrapperOperands, type NativeRealmWrappers } from "./native-realm-wrappers.js";

export { declareNativeBuiltinFunctionRequests as declareNativeBuiltinFunctionResources };
/** (#9401) What stands for a proxy in the link of an ordinary object, and whether one does yet (`proxy-link-bodies.ts`). */
export interface ProxyLinkReservations {
  readonly type: TypeReservation;
  readonly linked: GlobalReservation;
}

export interface NativeBuiltinFunctionDependencies {
  /** (#7350 B3c) The realm's index-key formatter, where an own-key list or a String object's keys format indices. */
  readonly indexKey?: FunctionReservation;
  readonly requests: NativeBuiltinFunctionRequests;
  readonly closures: NativeClosureReservations;
  readonly closurePlan: NativeClosureDeclarationPlan;
  readonly descriptors: NativeObjectDescriptorReservations;
  readonly descriptorDependencies: NativeObjectDescriptorDependencies;
  /** The program's one exception tag: a kernel failure is a source-catchable throw. */
  readonly exception: TagReservation | TagImportReservation;
  /** (#7354 G1) Where the realm holds the Error family: its error creation, reserved by the realm, filled here. */
  readonly errorCreate?: FunctionReservation;
  /** (#7354 O2) The program's dispatchers a source getter / setter is called through (`nativeInvocationAccessorCalls`). */
  readonly accessorCalls?: { readonly get: FunctionReservation; readonly set: FunctionReservation };
  /**
   * (#7561) Where the realm holds a wrapper prototype: #3518's wrappers, subtypes of the ordinary object.
   * A String object's length is stored. The lookup also reads its virtual indices.
   */
  readonly wrappers?: NativeRealmWrappers;
  readonly date?: TypeReservation;
  /** (#7933) The keyed collections' carrier. */
  readonly collection?: TypeReservation;
  readonly regexp?: TypeReservation;
  /** (#7932) Where the realm holds the buffer family: the carrier of an ArrayBuffer and a DataView. */
  readonly buffer?: TypeReservation;
  /** (#8902) Where the realm holds the TypedArrays: the answers for their elements (`realm-typed-array-access.ts`). */
  readonly ownElements?: {
    readonly descriptor: FunctionReservation;
    readonly count: FunctionReservation;
    /** (#9725) Whether a view is on an immutable buffer, where one can be. */
    readonly isImmutable?: FunctionReservation;
  };
  /** (#8038) Where the realm holds generator objects: their carrier. */
  readonly generator?: TypeReservation;
  /** (#8167) Where the program defines derived classes: the bag that links a constructor to its heritage. */
  readonly sourceBag?: TypeReservation;
  readonly derivedConstructor?: TypeReservation;
  /** (#9317) Where the program links an ordinary object to %Function.prototype%. */
  readonly functionHeirs?: true;
  /** (#9401) Where the program links an ordinary object to a proxy. */
  readonly proxyLink?: ProxyLinkReservations;
  /** (#8114) Where the realm holds iterator objects: their carrier. */
  readonly iterator?: TypeReservation;
  /** (#8071) Where the realm holds promises: their carrier. */
  readonly promise?: TypeReservation;
  /** (#8602) Where the realm holds proxies: their carrier, which an accessor half can be. */
  readonly proxies?: TypeReservation;
  /** (#8565) Where the realm holds DisposableStacks: their carrier. */
  readonly disposable?: TypeReservation;
  /** (#7739) The algorithms `(this) -> value` a held family's resource supplies, by catalog id (a getter's). */
  readonly algorithms?: Readonly<Record<string, FunctionReservation>>;
}
const functionRoles = [
  "initialize",
  "match",
  "callVector",
  "construct",
  "bag",
  "getPrototypeOf",
  "initialName",
  "arity",
  "objectPrototype",
  "realmIdentity",
  "findOwn",
  "hasOwn",
  "getOwn",
  "ownDescriptor",
  "defineData",
  "defineAccessor",
  "defineAttributes",
  "deleteOwn",
  "isExtensible",
  "preventExtensions",
  "writeOwn",
  "writeOwnStrict",
  "arrayIndex",
  "keyBefore",
  "ownKeys",
  "method0",
  "method1",
  "method2",
  "method3",
  "lookup",
  "get",
  "has",
  "setPrototypeOf",
] as const;
type FunctionRole = (typeof functionRoles)[number];
interface Entry {
  readonly id: string;
  readonly metadata: NativeClosureMetadataBinding;
  readonly type: TypeReservation;
  readonly singleton: GlobalReservation;
  readonly algorithm: FunctionReservation;
  readonly lifted: FunctionReservation;
  readonly getter: FunctionReservation;
}
export interface NativeBuiltinFunctionReservations {
  readonly requests: NativeBuiltinFunctionRequests;
  readonly entries: readonly Entry[];
  readonly functions: Readonly<Record<FunctionRole, FunctionReservation>>;
  readonly stringVirtualOwn?: FunctionReservation;
  /**
   * (#8045) Where a for-in can walk the global object or (#8150) a partially materialized prototype: `ownKeys` without
   * the identity-only refusal.
   */
  readonly storedOwnKeys?: FunctionReservation;
  /** (#10206) `buildHeldInPartMiss`. */
  readonly heldInPartMiss?: FunctionReservation;
  /** (#8718) Where the realm holds the global object (`GlobalObjectOperands`): the table of its keys and the function that walks it. */
  readonly globalKeys?: { readonly state: FunctionReservation; readonly table: GlobalReservation };
  readonly indexKey?: FunctionReservation;
  readonly globals: {
    readonly realm: GlobalReservation;
    readonly objectPrototype: GlobalReservation;
    readonly state: GlobalReservation;
    readonly realmReady: GlobalReservation;
    readonly ordinalTable?: GlobalReservation;
  };
  /** (#7354 G1) The held families' ordinary objects, by catalog id. */
  readonly objects: readonly { readonly id: string; readonly global: GlobalReservation }[];
  /**
   * (#7739) Where the realm holds an identity-only or fixed row, or a row a complete own-name or own-key query
   * refuses (the realm root too): the named abort of each, by catalog id, and the dispatch to them
   * (`buildUnmodelledDispatch`).
   */
  readonly unmodelled?: {
    readonly dispatch: FunctionReservation;
    readonly rows: readonly { readonly id: string; readonly abort: FunctionReservation }[];
  };
  readonly errorCreate?: FunctionReservation;
  readonly realmType: TypeReservation;
  readonly exception: TagReservation | TagImportReservation;
  readonly completionScope: "synchronous-builtin-object-kernel";
}
interface Owner {
  readonly tx: PhysicalModuleReservations;
  readonly dependencies: NativeBuiltinFunctionDependencies;
  readonly identities: NativeBuiltinFunctionDependencies;
  readonly keys: readonly string[];
  readonly functions: readonly FunctionReservation[];
  readonly globals: readonly GlobalReservation[];
  readonly descriptorInventory: ReturnType<typeof nativeObjectDescriptorReservationInventory>;
  filled: boolean;
  /** Its operand record, once a body has asked for it: the coordinates it holds are final by then. */
  operands?: BuiltinFunctionPrototypeOperands;
}
const owners = new WeakMap<NativeBuiltinFunctionReservations, Owner>();
const ext = { kind: "externref" } as const,
  i32 = { kind: "i32" } as const,
  f64 = { kind: "f64" } as const;
function fail(detail: string): never {
  throw new Error("native builtin functions: " + detail);
}
function same(a: unknown, b: unknown, detail: string): void {
  if (preparedIrDataMismatch(a, b)) fail(detail);
}
function dependencies(tx: PhysicalModuleReservations, d: NativeBuiltinFunctionDependencies) {
  assertBuiltinFunctionDataRecord(d);
  const required = ["requests", "closures", "closurePlan", "descriptors", "descriptorDependencies", "exception"];
  if (
    required.some((key) => !Object.hasOwn(d, key)) ||
    Object.keys(d).some(
      (key) =>
        ![
          ...required,
          "errorCreate",
          "accessorCalls",
          "proxies",
          "wrappers",
          "date",
          "regexp",
          "collection",
          "buffer",
          "ownElements",
          "generator",
          "sourceBag",
          "derivedConstructor",
          "functionHeirs",
          "proxyLink",
          "iterator",
          "promise",
          "disposable",
          "algorithms",
          "indexKey",
        ].includes(key),
    )
  )
    fail("unexpected dependency input");
  if (d.exception.kind !== "tag" && d.exception.kind !== "tag-import") fail("exception is not a tag");
  requireNativeBuiltinFunctionRequests(tx, d.requests);
  for (const id of Object.keys(d.algorithms ?? {}))
    if (d.requests.requirements.intrinsics.find((row) => row.id === id)?.behavior !== "native")
      fail("supplied algorithm without its native entry");
  const input = nativeBuiltinFunctionRequestDependencies(tx, d.requests),
    dd = d.descriptorDependencies;
  assertBuiltinFunctionDataRecord(dd);
  assertBuiltinFunctionDataRecord(dd.storageDependencies);
  assertBuiltinFunctionDataRecord(dd.storageDependencies.lookupDependencies);
  assertBuiltinFunctionDataRecord(dd.sameValueDependencies);
  assertBuiltinFunctionDataRecord(dd.errorDependencies);
  assertBuiltinFunctionDataRecord(dd.errorRequirements);
  assertBuiltinFunctionDataRecord(dd.sameValueDependencies.valueDependencies);
  nativeClosureReservationInventory(tx, d.closures, d.closurePlan);
  const inventory = nativeObjectDescriptorReservationInventory(tx, d.descriptors, dd);
  const { layouts, arrays } = dd.storageDependencies.lookupDependencies;
  const objects = layouts.object;
  const ordinary = objects.object;
  const slot = firstSlot(objects);
  // ref.test includes subtypes. Plain storage lookup cannot stand in for an
  // exotic carrier's own-property method (String's virtual indices, for example).
  // Parentless structs are implicitly final in the emitted Wasm representation.
  // (#7561) An extensible carrier is admitted for the realm's wrappers alone, #3518's subtypes of it.
  const wrapperSubtypes =
    d.wrappers !== undefined &&
    Object.values(d.wrappers.layouts.types).every(
      (type) => type.object.kind === "struct" && type.object.superTypeIdx === objects.typeIndex,
    );
  if (d.date) {
    const shape = d.date.object;
    if (
      shape.kind !== "struct" ||
      shape.superTypeIdx !== objects.typeIndex ||
      shape.fields.length !== slot + 1 ||
      shape.fields[slot]?.type.kind !== "i64"
    )
      fail("Date is not an ordinary carrier with a private time slot");
  }
  if (d.regexp) {
    const shape = d.regexp.object;
    if (shape.kind !== "struct" || shape.superTypeIdx !== objects.typeIndex || shape.fields[slot]?.type.kind !== "ref")
      fail("RegExp is not an ordinary carrier with a private matcher slot");
  }
  if (d.collection) {
    const shape = d.collection.object;
    if (
      shape.kind !== "struct" ||
      shape.superTypeIdx !== objects.typeIndex ||
      shape.fields.length !== slot + Object.keys(COLLECTION_SLOT).length
    )
      fail("a keyed collection is not an ordinary carrier with its private entry slots");
  }
  for (const [name, carrier] of [
    ["buffer", d.buffer],
    ["generator", d.generator],
    ["source function bag", d.sourceBag],
    ["derived constructor bag", d.derivedConstructor],
    ["iterator", d.iterator],
    ["promise", d.promise],
    ["array", arrays?.type],
    ["disposable stack", d.disposable],
  ] as const) {
    const shape = carrier?.object;
    if (shape && (shape.kind !== "struct" || shape.superTypeIdx !== objects.typeIndex || shape.final !== true))
      fail(`the ${name} carrier is not a final subtype of the ordinary carrier`);
  }
  const subtyped =
    wrapperSubtypes ||
    d.date !== undefined ||
    d.regexp !== undefined ||
    d.collection !== undefined ||
    d.buffer !== undefined ||
    d.generator !== undefined ||
    d.sourceBag !== undefined ||
    d.derivedConstructor !== undefined ||
    d.iterator !== undefined ||
    d.promise !== undefined ||
    d.disposable !== undefined ||
    arrays !== undefined;
  if (ordinary.kind !== "struct" || (ordinary.superTypeIdx !== undefined && ordinary.final !== true && !subtyped))
    fail("extensible ordinary carrier requires heterogeneous prototype dispatch");
  if (
    dd.closures !== d.closures ||
    dd.storageDependencies.lookupDependencies.strings !== input.strings ||
    dd.sameValueDependencies.strings !== input.strings
  )
    fail("different closure root or string owner");
  const suffix = d.closurePlan.requirements.requests.slice(-d.requests.requests.length);
  same(suffix, d.requests.requests, "builtin requests are not the exact suffix of the shared closure pack");
  const bindings = nativeClosureBindings(d.closures);
  for (const row of d.requests.requirements.intrinsics) {
    const signature = bindings.signatures.get(row.signatureId);
    const metadata = bindings.metadata.get(row.metadataId);
    if (
      !signature ||
      !metadata ||
      metadata.signature !== signature ||
      signature.liftedSelfTypeIndex !== d.closures.root.typeIndex
    )
      fail("missing exact signature/metadata binding");
    same(
      signature.info.paramTypes,
      [ext, { kind: "ref", typeIdx: input.arguments.carrier.typeIndex }],
      "wrong builtin transport signature",
    );
    same(signature.info.returnType, ext, "wrong builtin result");
    same(
      metadata.metadata,
      {
        key: d.requests.requirements.key + ":intrinsic:" + row.id,
        name: row.initialName,
        length: row.initialLength,
      },
      "wrong metadata identity",
    );
  }
  const declaration = inventory.plan.declarations[0];
  if (declaration?.space !== "function") fail("missing internal descriptor body");
  same(declaration.role, ["ordinary-descriptor", "data-body"], "wrong descriptor behavior");
  same(declaration.signature, { params: [ext, ext, ext, f64], results: [ext] }, "wrong descriptor return-target ABI");
  return inventory;
}
/** The held rows whose own keys the realm knows by name alone or must keep as they are. */
export const rowsWithoutAttributes = ({ intrinsics, objects }: NativeBuiltinFunctionRequests["requirements"]) =>
  [...intrinsics, ...(objects ?? [])].filter((row) => row.identityOnly || row.fixed);
/** Named refusals for incomplete rows reached by kernel operations or a complete own-name or own-key query. */
const unmodelledIds = ({ requirements, partialOwnNames, partialOwnKeys }: NativeBuiltinFunctionRequests): string[] => [
  ...new Set([...rowsWithoutAttributes(requirements).map((row) => row.id), ...partialOwnNames, ...partialOwnKeys]),
];
/**
 * What tells an own miss of the constructor `row`, held in part, each key as `literal` writes it. The bag's lookup has
 * already missed, so a seeded key was deleted.
 */
function ownMissKeys<Key>(
  row: NativeBuiltinFunctionRequirement,
  held: readonly NativeBuiltinFunctionRequirement[],
  literal: (key: string) => Key,
): OwnMissKeys<Key> {
  const seeded = row.properties ?? [];
  const leftOut = unstoredOwnKeys(row.id, (name) => seeded.some(({ key }) => key === name));
  if (leftOut) return { leftOut: leftOut.map(literal), hashes: keyHashes(leftOut) };
  const deletable = seeded.flatMap(({ key, configurable }) => (configurable && typeof key === "string" ? [key] : []));
  const inherited = held.flatMap(({ id, behavior, initialName }) =>
    (behavior === "object-prototype-method" || id === realmMethodId("Function.prototype", initialName)) &&
    lacksOwnKey(row.id, initialName)
      ? [initialName]
      : [],
  );
  return { lacked: Array.from(new Set(["length", "name", ...deletable, ...inherited]), literal) };
}
/**
 * The known initial shape of a held object the realm materializes partially (`partialObjectShapes`): the initial string
 * keys it does not store, and (#8138) whether it is `whole` (its row lists every own key and it stores each). (#8045) The
 * global object's prototype is known too; (#8718) `keyState` answers for its keys.
 */
function partialShape(
  row: NativeBuiltinObject,
): { readonly hidden: readonly string[]; readonly whole: boolean } | undefined {
  if (row.id === GLOBAL_OBJECT_ID) return { hidden: [], whole: false };
  const initialKeys = row.identityOnly && row.ordinaryProperties && initialObjectStringKeys(row.id);
  if (!initialKeys) return undefined;
  const hidden = initialKeys.filter((name) => !row.properties.some(({ key }) => key === name));
  return { hidden, whole: listsEveryOwnKey(row.id) && !hidden.length };
}
/**
 * (#9787) The objects held in part whose names are all known (`completeRow`), each with those the realm does not store,
 * where the program lists the names of an object.
 */
export const unstoredNames = ({
  requirements: { completeOwnNames, objects = [] },
}: NativeBuiltinFunctionRequests): readonly { readonly id: string; readonly names: readonly string[] }[] =>
  (completeOwnNames ? objects : []).flatMap(({ id, identityOnly, properties }) => {
    if (id === GLOBAL_OBJECT_ID) return [];
    const names = unstoredOwnKeys(id, (name) => properties.some(({ key }) => key === name));
    return names && (identityOnly || names.length > 0) ? [{ id, names }] : [];
  });
/**
 * Whether a walk reads the keys an object stores: a for-in's (#8045) the global object's or (#8150) a shape's not seeded
 * whole, (#9011) a list of string keys or (#9787) an integrity level the global object's, one of names an object's held
 * in part.
 */
const enumeratesStoredKeys = (requests: NativeBuiltinFunctionRequests): boolean =>
  unstoredNames(requests).length > 0 ||
  requests.requirements.objects?.some(
    (row) =>
      (requests.requirements.forInKeys === true && partialShape(row)?.whole === false) ||
      ((requests.requirements.listsStringKeys || requests.requirements.setsIntegrity) && row.id === GLOBAL_OBJECT_ID),
  ) === true;
/** Whether the realm holds an object or a constructor in part whose left-out keys are listed (`buildHeldInPartMiss`). */
const listsLeftOutKeys = ({ requirements: { intrinsics, objects = [] } }: NativeBuiltinFunctionRequests): boolean =>
  objects.some((row) => row.id !== GLOBAL_OBJECT_ID && partialShape(row) !== undefined) ||
  intrinsics.some((row) => row.identityOnly && unstoredOwnKeys(row.id) !== undefined);
function resourceKeys(
  requests: NativeBuiltinFunctionRequests,
  holdsString: boolean,
  indexed: boolean,
): readonly string[] {
  const key = requests.requirements.key;
  return [
    ...(indexed ? [key + ":global:ordinals"] : []),
    key + ":realm-type",
    ...["realm", "object-prototype", "state", "realm-ready"].map((role) => key + ":global:" + role),
    ...functionRoles.map((role) => key + ":function:" + role),
    ...(holdsString ? [key + ":function:stringVirtualOwn"] : []),
    ...(enumeratesStoredKeys(requests) ? [key + ":function:storedOwnKeys"] : []),
    ...(listsLeftOutKeys(requests) ? [key + ":function:heldInPartMiss"] : []),
    ...(requests.requirements.globalKeys ? [key + ":function:globalKeyState", key + ":global:global-keys"] : []),
    ...requests.requirements.intrinsics.flatMap((row) =>
      ["type", "singleton", "algorithm", "lifted", "getter"].map((role) => key + ":" + row.id + ":" + role),
    ),
    ...(requests.requirements.objects ?? []).map((row) => key + ":object:" + row.id),
    ...unmodelledIds(requests).map((id) => key + ":unmodelled:" + id),
    ...(unmodelledIds(requests).length ? [key + ":unmodelled"] : []),
  ];
}
export function reserveNativeBuiltinFunctionResources(
  tx: PhysicalModuleReservations,
  d: NativeBuiltinFunctionDependencies,
): NativeBuiltinFunctionReservations {
  if (tx.state !== "reserving") fail("invalid reservation phase");
  if (d.date) tx.assertTypeReservation(d.date);
  if (d.collection) tx.assertTypeReservation(d.collection);
  if (d.regexp) tx.assertTypeReservation(d.regexp);
  if (d.buffer) tx.assertTypeReservation(d.buffer);
  if (d.generator) tx.assertTypeReservation(d.generator);
  if (d.sourceBag) tx.assertTypeReservation(d.sourceBag);
  if (d.derivedConstructor) tx.assertTypeReservation(d.derivedConstructor);
  if (d.iterator) tx.assertTypeReservation(d.iterator);
  if (d.promise) tx.assertTypeReservation(d.promise);
  if (d.disposable) tx.assertTypeReservation(d.disposable);
  const inventory = dependencies(tx, d),
    input = nativeBuiltinFunctionRequestDependencies(tx, d.requests);
  const holdsString = d.wrappers?.selectors.includes(NATIVE_WRAPPER_CONSTRUCTORS.indexOf("String")) === true;
  const bindings = nativeClosureBindings(d.closures).metadata;
  const rows = d.requests.requirements.intrinsics;
  // The bucket search only starts sharing buckets beyond BUILTIN_BUCKETS. Cap the extra
  // realm storage and the number of operands pushed by the fixed array initializer.
  // Sparse ids and shared metadata still need the singleton comparisons in each bucket.
  const indexed =
    rows.length > BUILTIN_BUCKETS &&
    rows.length <= 1024 &&
    rows.every((row, i) => bindings.get(row.metadataId)!.metadataOrdinal === i);
  const keys = Object.freeze(resourceKeys(d.requests, holdsString, indexed));
  tx.assertReservationKeysAvailable(keys);
  const key = d.requests.requirements.key,
    realmType = tx.reserveType(key + ":realm-type", createBuiltinFunctionRealmType(key + ":realm"));
  const global = (role: string, type: ValType, mutable = true) =>
    tx.reserveGlobal(key + ":global:" + role, key + ":" + role, type, mutable);
  const realm = global("realm", { kind: "ref_null", typeIdx: realmType.typeIndex });
  const objectPrototype = global("object-prototype", ext);
  const state = global("state", i32);
  // Intentionally never raised by kernel completion. The actual standard realm graph is still missing.
  const realmReady = global("realm-ready", i32, false);
  const ref = ({ typeIndex }: TypeReservation): ValType => ({ kind: "ref", typeIdx: typeIndex });
  const args = ref(input.arguments.carrier);
  const entries = rows.map((row) => {
    const metadata = bindings.get(row.metadataId)!;
    const prefix = key + ":" + row.id;
    const type = tx.reserveType(
      prefix + ":type",
      createBuiltinFunctionType(
        prefix,
        metadata.type.typeIndex,
        realmType.typeIndex,
        input.strings.layout.anyStrTypeIdx,
      ),
    );
    const singleton = tx.reserveGlobal(
      prefix + ":singleton",
      prefix,
      { kind: "ref_null", typeIdx: type.typeIndex },
      true,
    );
    const algorithm = tx.reserveFunction(prefix + ":algorithm", prefix + ":algorithm", {
      params: [ext, args],
      results: [ext],
    });
    const lifted = tx.reserveFunction(prefix + ":lifted", prefix + ":lifted", {
      params: [ref(d.closures.root), ext, args],
      results: [ext],
    });
    if (lifted.object.typeIdx !== metadata.signature.liftedFuncTypeIndex)
      fail("issued lifted signature did not intern exactly");
    const getter = tx.reserveFunction(prefix + ":getter", prefix + ":getter", { params: [], results: [ext] });
    return Object.freeze({ id: row.id, metadata, type, singleton, algorithm, lifted, getter });
  });
  const { layouts } = d.descriptorDependencies.storageDependencies.lookupDependencies;
  const entryRef = ref(layouts.propEntry);
  const optionalEntry: ValType = { kind: "ref_null", typeIdx: layouts.propEntry.typeIndex };
  const signature = (role: FunctionRole): { params: ValType[]; results: ValType[] } => {
    if (role === "initialize") return { params: [], results: [] };
    if (role === "objectPrototype" || role === "realmIdentity") return { params: [], results: [ext] };
    if (role.startsWith("method"))
      return { params: Array.from({ length: Number(role.slice(6)) + 2 }, () => ext), results: [ext] };
    if (role === "callVector" || role === "construct") return { params: [ext, ext, args], results: [ext] };
    if (role === "findOwn") return { params: [ext, ext], results: [optionalEntry] };
    if (role === "lookup") return { params: [ext, ext], results: [i32, optionalEntry] };
    if (role === "ownDescriptor") return { params: [ext, ext], results: [i32, i32, ext, ext, ext] };
    if (role === "getOwn" || role === "get") return { params: [ext, ext, ext], results: [i32, ext] };
    if (role === "defineData") return { params: [ext, ext, ext, f64], results: [ext] };
    if (role === "defineAccessor") return { params: [ext, ext, ext, ext, f64], results: [ext] };
    if (role === "defineAttributes") return { params: [ext, ext, f64], results: [ext] };
    if (role === "writeOwn" || role === "writeOwnStrict") return { params: [ext, ext, ext], results: [i32] };
    if (role === "hasOwn" || role === "deleteOwn" || role === "has" || role === "setPrototypeOf")
      return { params: [ext, ext], results: [i32] };
    if (role === "keyBefore") return { params: [entryRef, entryRef], results: [i32] };
    if (role === "arrayIndex") return { params: [ext], results: [{ kind: "i64" }] };
    return {
      params: [ext],
      results: [["match", "arity", "isExtensible", "preventExtensions"].includes(role) ? i32 : ext],
    };
  };
  const reserve = (role: string, type: ReturnType<typeof signature>) =>
    tx.reserveFunction(key + ":function:" + role, key + ":" + role, type);
  const functions = Object.freeze(
    Object.fromEntries(functionRoles.map((role) => [role, reserve(role, signature(role))])),
  ) as Readonly<Record<FunctionRole, FunctionReservation>>;
  const stringVirtualOwn = holdsString
    ? reserve("stringVirtualOwn", { params: [ref(layouts.object), ext], results: [optionalEntry] })
    : undefined;
  const storedOwnKeys = enumeratesStoredKeys(d.requests) ? reserve("storedOwnKeys", signature("ownKeys")) : undefined;
  const heldInPartMiss = listsLeftOutKeys(d.requests)
    ? reserve("heldInPartMiss", { params: [ext, ext], results: [i32] })
    : undefined;
  const globalKeys =
    d.requests.requirements.globalKeys &&
    Object.freeze({
      state: reserve("globalKeyState", { params: [ext], results: [i32] }),
      // Mutable: a program on a compiled library stores its own table before the realm is initialized.
      table: global("global-keys", ext),
    });
  const ordinalTable = indexed && global("ordinals", { kind: "ref_null", typeIdx: input.arguments.array.typeIndex });
  const globals = Object.freeze({ realm, objectPrototype, state, realmReady, ...(ordinalTable && { ordinalTable }) });
  const objects = Object.freeze(
    (d.requests.requirements.objects ?? []).map(({ id }) =>
      Object.freeze({ id, global: tx.reserveGlobal(key + ":object:" + id, key + ":" + id, ext, true) }),
    ),
  );
  const unmodelledRows = unmodelledIds(d.requests).map((id) =>
    Object.freeze({
      id,
      abort: tx.reserveFunction(key + ":unmodelled:" + id, key + ":unmodelled:" + id, { params: [], results: [] }),
    }),
  );
  const unmodelled = unmodelledRows.length
    ? Object.freeze({
        dispatch: tx.reserveFunction(key + ":unmodelled", key + ":unmodelled", { params: [ext], results: [] }),
        rows: Object.freeze(unmodelledRows),
      })
    : undefined;
  const pack = Object.freeze({
    requests: d.requests,
    entries: Object.freeze(entries),
    functions,
    ...(stringVirtualOwn && { stringVirtualOwn }),
    ...(storedOwnKeys && { storedOwnKeys }),
    ...(heldInPartMiss && { heldInPartMiss }),
    ...(globalKeys && { globalKeys }),
    ...(d.indexKey && { indexKey: d.indexKey }),
    globals,
    objects,
    ...(unmodelled ? { unmodelled } : {}),
    ...(d.errorCreate ? { errorCreate: d.errorCreate } : {}),
    realmType,
    exception: d.exception,
    completionScope: "synchronous-builtin-object-kernel" as const,
  });
  owners.set(pack, {
    tx,
    dependencies: d,
    identities: Object.freeze({ ...d }),
    keys,
    functions: Object.freeze([
      ...Object.values(functions),
      ...(stringVirtualOwn ? [stringVirtualOwn] : []),
      ...(storedOwnKeys ? [storedOwnKeys] : []),
      ...(heldInPartMiss ? [heldInPartMiss] : []),
      ...(globalKeys ? [globalKeys.state] : []),
      ...entries.flatMap((row) => [row.algorithm, row.lifted, row.getter]),
      ...(unmodelled ? [unmodelled.dispatch, ...unmodelled.rows.map((row) => row.abort)] : []),
      ...(d.errorCreate ? [d.errorCreate] : []),
    ]),
    globals: Object.freeze([
      ...Object.values(globals),
      ...(globalKeys ? [globalKeys.table] : []),
      ...entries.map((row) => row.singleton),
      ...objects.map((row) => row.global),
    ]),
    descriptorInventory: inventory,
    filled: false,
  });
  return pack;
}
function current(tx: PhysicalModuleReservations, pack: NativeBuiltinFunctionReservations): Owner {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx) fail("foreign or copied builtin owner");
  // Every body of the realm asks here. What follows re-proves what the reservation has checked.
  if (!preparedValidationEnabled()) return owner;
  assertBuiltinFunctionDataRecord(owner.dependencies);
  for (const key of Object.keys(owner.identities) as (keyof NativeBuiltinFunctionDependencies)[])
    if (owner.dependencies[key] !== owner.identities[key]) fail("substituted dependency identity");
  const inventory = dependencies(tx, owner.dependencies);
  if (inventory.functions !== owner.descriptorInventory.functions || inventory.plan !== owner.descriptorInventory.plan)
    fail("changed descriptor inventory");
  if (tx.state === "reserving")
    [pack.realmType, ...pack.entries.map((row) => row.type)].forEach((token) => tx.assertTypeReservation(token));
  else
    [
      pack.realmType,
      pack.exception,
      ...pack.entries.map((row) => row.type),
      ...owner.functions,
      ...owner.globals,
    ].forEach((token) => tx.physicalIndex(token));
  return owner;
}
export function requireNativeBuiltinFunctionReservations(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionReservations,
  expectedDependencies: NativeBuiltinFunctionDependencies,
): NativeBuiltinFunctionReservations {
  if (current(tx, pack).dependencies !== expectedDependencies) fail("foreign expected dependency record");
  return pack;
}
function completedDependencies(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionReservations,
  owner: Owner,
): void {
  requireCompletedNativeObjectDescriptors(
    tx,
    owner.dependencies.descriptors,
    owner.dependencies.descriptorDependencies,
  );
  const input = nativeBuiltinFunctionRequestDependencies(tx, pack.requests);
  tx.assertCompletedReservation(input.arguments.newVector);
  tx.assertCompletedReservation(input.arguments.push);
  // A filled token alone is not an attestation of argument transport. This
  // dependency currently has no private canonical-completion API, so compare
  // both definitions with fresh recipes over the reauthenticated issued layout.
  const vector = input.arguments;
  same(
    { locals: vector.newVector.object.locals, body: vector.newVector.object.body },
    { locals: [], body: tx.storedBody(buildArgumentVectorNewBody(vector.layout)) },
    "noncanonical argument-vector new definition",
  );
  same(
    { locals: vector.push.object.locals, body: vector.push.object.body },
    {
      locals: buildArgumentVectorPushLocals(vector.layout),
      body: tx.storedBody(buildArgumentVectorPushBody(vector.layout)),
    },
    "noncanonical argument-vector push definition",
  );
  const tag = tx.physicalIndex(pack.exception);
  // The descriptor owner retains its tag privately. Check authenticated canonical bodies
  // against the shared tag instead of treating another tag as an equivalent dependency.
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if ("op" in value && value.op === "throw" && "tagIdx" in value && value.tagIdx !== tag)
      fail("descriptor owner uses another exception tag");
    Object.values(value).forEach(visit);
  };
  owner.descriptorInventory.functions.forEach((token) => visit(token.object.body));
}
function operands(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionReservations,
  owner: Owner,
): BuiltinFunctionPrototypeOperands {
  const input = nativeBuiltinFunctionRequestDependencies(tx, pack.requests),
    dd = owner.dependencies.descriptorDependencies,
    calls = owner.dependencies.accessorCalls,
    wrappers = owner.dependencies.wrappers,
    algorithms = owner.dependencies.algorithms,
    requirementObjects = pack.requests.requirements.objects ?? [];
  const unmodelledAbort = (id: string) => {
    const row = pack.unmodelled?.rows.find((candidate) => candidate.id === id);
    return row && { unmodelledAbort: row.abort.handle };
  };
  const lookup = dd.storageDependencies.lookupDependencies,
    values = dd.sameValueDependencies.values;
  // Builtins declare their metadata types separately, but most are one type at run time: name each by the first
  // entry's metadata type it equals, so `match` tests each run-time type once.
  const metadataTypes = new Map<string, number>();
  const metadataTypeOf = ({ metadata: { type } }: (typeof pack.entries)[number]): number => {
    const key = tx.runtimeTypeKey(type);
    if (!metadataTypes.has(key)) metadataTypes.set(key, type.typeIndex);
    return metadataTypes.get(key)!;
  };
  const literal = (text: string, external = true): NeutralInstr[] => [
    ...nativeStringLiteralInstrs(tx, input.strings, text),
    ...(external ? [{ op: "value.from_object" } as NeutralInstr] : []),
  ];
  return {
    rootTypeIdx: owner.dependencies.closures.root.typeIndex,
    realmTypeIdx: pack.realmType.typeIndex,
    objectTypeIdx: lookup.layouts.object.typeIndex,
    vectorTypeIdx: input.arguments.carrier.typeIndex,
    vectorArrayTypeIdx: input.arguments.array.typeIndex,
    realm: tx.physicalIndex(pack.globals.realm),
    objectPrototype: tx.physicalIndex(pack.globals.objectPrototype),
    ...(pack.globalKeys && {
      globalObject: {
        object: tx.physicalIndex(pack.objects.find(({ id }) => id === GLOBAL_OBJECT_ID)!.global),
        keys: tx.physicalIndex(pack.globalKeys.table),
        keyState: pack.globalKeys.state.handle,
        holdsNames: heldGlobalNames(pack.requests.requirements).length > 0,
        seeded: globalObjectProperties(pack.requests.requirements).length,
      },
    }),
    ...(pack.storedOwnKeys && { storedOwnKeys: pack.storedOwnKeys.handle }),
    ...(pack.heldInPartMiss && { heldInPartMiss: pack.heldInPartMiss.handle }),
    ...(pack.globals.ordinalTable && { ordinalTable: tx.physicalIndex(pack.globals.ordinalTable) }),
    state: tx.physicalIndex(pack.globals.state),
    undefinedGlobal: tx.physicalIndex(values.globals.undefined),
    initializer: pack.functions.initialize.handle,
    match: pack.functions.match.handle,
    callVector: pack.functions.callVector.handle,
    bag: pack.functions.bag.handle,
    newVector: input.arguments.newVector.handle,
    push: input.arguments.push.handle,
    createNull: dd.storage.createNull.handle,
    boxNumber: values.functions.boxNumber.handle,
    boxedBooleanTypeIdx: values.types.boxedBoolean.typeIndex,
    boxFamilySymbol: lookup.symbols.functions.box.handle,
    defineDataBody: owner.descriptorInventory.functions[0]!.handle,
    defineAccessorBody: owner.descriptorInventory.functions[1]!.handle,
    defineAttributes: owner.dependencies.descriptors.defineAttributes.handle,
    typeError: dd.errors.newTypeError.handle,
    errorTypeIdx: dd.errors.type.typeIndex,
    createWithPrototype: dd.storage.createWithPrototype.handle,
    text: (text) => literal(text),
    rootProperties: pack.requests.requirements.root ?? [],
    objects: requirementObjects.map((row, index) => ({
      ...row,
      global: tx.physicalIndex(pack.objects[index]!.global),
      ...unmodelledAbort(row.id),
    })),
    exceptionTag: tx.physicalIndex(pack.exception),
    lengthKey: literal("length"),
    nameKey: literal("name"),
    errors: NATIVE_BUILTIN_FUNCTION_LITERALS.slice(3).map((text) => literal(text)),
    entries: pack.entries.map((entry, index) => ({
      ...pack.requests.requirements.intrinsics[index]!,
      properties: pack.requests.requirements.intrinsics[index]!.properties ?? [],
      typeIdx: entry.type.typeIndex,
      metadataTypeIdx: metadataTypeOf(entry),
      metadataId: entry.metadata.metadataOrdinal,
      ...(pack.requests.requirements.makesRealms && { homeCallType: entry.metadata.signature.liftedFuncTypeIndex }),
      singleton: tx.physicalIndex(entry.singleton),
      lifted: entry.lifted.handle,
      algorithm: entry.algorithm.handle,
      ...(algorithms?.[entry.id] && { supplied: algorithms[entry.id]!.handle }),
      ...unmodelledAbort(entry.id),
      initialName: literal(pack.requests.requirements.intrinsics[index]!.initialName, false),
    })),
    partialObjectShapes: requirementObjects.flatMap((row, index) => {
      const shape = partialShape(row);
      if (!shape) return [];
      return [
        {
          singleton: tx.physicalIndex(pack.objects[index]!.global),
          hiddenKeys: shape.hidden.map((name) => literal(name)),
          hiddenHashes: keyHashes(shape.hidden),
          // (#9537) A Symbol key the realm stored and does not find is one the program deleted.
          absentSymbolIds: [
            ...absentSymbolIds(row.id),
            ...row.properties.flatMap(({ key }) => (typeof key === "number" ? [key] : [])),
          ],
          ...(shape.whole ? { whole: true as const } : {}),
        },
      ];
    }),
    propertyStringType: input.strings.layout.anyStrTypeIdx,
    propertySymbolType: lookup.symbols.types.symbol.typeIndex,
    partialConstructors: pack.requests.requirements.intrinsics.flatMap((row, index) => {
      if (!row.identityOnly) return [];
      const singleton = tx.physicalIndex(pack.entries[index]!.singleton);
      return [{ singleton, ...ownMissKeys(row, pack.requests.requirements.intrinsics, (key) => literal(key)) }];
    }),
    firstSlot: firstSlot(lookup.layouts.object),
    entryTypeIdx: lookup.layouts.propEntry.typeIndex,
    mapTypeIdx: lookup.layouts.propMap.typeIndex,
    ...(lookup.arrays && { arrays: { ...lookup.arrays.types, expose: lookup.arrays.expose.handle } }),
    hashedStringType: lookup.strings.layout.hashedStrTypeIdx,
    flatStringType: lookup.strings.layout.nativeStrTypeIdx,
    stringWrapperType:
      owner.dependencies.wrappers && tx.physicalIndex(owner.dependencies.wrappers.layouts.types.String),
    findOrdinary: dd.storageDependencies.lookup.findOwn.handle,
    hashKey: dd.storageDependencies.lookup.hash.handle,
    objInsertIdx: dd.storage.insert.handle,
    objGrowIdx: dd.storage.grow.handle,
    findOwn: pack.functions.findOwn.handle,
    defineData: owner.dependencies.descriptors.defineData.handle,
    defineAccessor: owner.dependencies.descriptors.defineAccessor.handle,
    keyBefore: pack.functions.keyBefore.handle,
    writeOwn: pack.functions.writeOwn.handle,
    getPrototypeOf: pack.functions.getPrototypeOf.handle,
    lookup: pack.functions.lookup.handle,
    arrayIndex: pack.functions.arrayIndex.handle,
    ...(pack.stringVirtualOwn && { stringVirtualOwn: pack.stringVirtualOwn.handle }),
    ...(pack.requests.requirements.makesRealms && { makesRealms: true as const }),
    isExtensible: pack.functions.isExtensible.handle,
    ...(pack.requests.requirements.nonExtensibleObjects && { nonExtensibleObjects: true as const }),
    ...(pack.requests.requirements.brandsBuiltIns && { brandsBuiltIns: true as const }),
    ...(pack.requests.requirements.freezesBuiltIns && { freezesBuiltIns: true as const }),
    sameValue: dd.sameValue.sameValue.handle,
    ...(pack.unmodelled && { unmodelled: pack.unmodelled.dispatch.handle }),
    ...(wrappers && {
      wrapperAllocation: (id, primitiveData, prototype) => {
        const operands = realmWrapperOperands(
          tx,
          { values, symbols: lookup.symbols, wrappers },
          input.strings.layout.anyStrTypeIdx,
        );
        const kind = operands.kinds.find((row) => id === `%${row.kind}.prototype%`)!;
        return wrapperOfConstant(operands, kind, primitiveData, prototype, (text) => literal(text));
      },
    }),
    ...(calls && { accessorCalls: [calls.get.handle, calls.set.handle] as const }),
    ...(owner.dependencies.proxies && { proxyTypeIdx: tx.physicalIndex(owner.dependencies.proxies) }),
    ...(pack.requests.requirements.moduleBindings && { moduleBindings: true }),
    ...(owner.dependencies.derivedConstructor && {
      derivedConstructorBag: tx.physicalIndex(owner.dependencies.derivedConstructor),
    }),
    ...(owner.dependencies.functionHeirs && { functionHeirs: true as const }),
    ...(owner.dependencies.proxyLink && {
      proxyLink: {
        proxyTypeIdx: tx.physicalIndex(owner.dependencies.proxies!),
        ...(owner.dependencies.derivedConstructor && {
          functions: {
            rootTypeIdx: owner.dependencies.closures.root.typeIndex,
            bagTypeIdx: tx.physicalIndex(owner.dependencies.derivedConstructor),
            slot: firstSlot(lookup.layouts.object),
          },
        }),
        objectTypeIdx: lookup.layouts.object.typeIndex,
        linkTypeIdx: tx.physicalIndex(owner.dependencies.proxyLink.type),
        linked: tx.physicalIndex(owner.dependencies.proxyLink.linked),
        slot: firstSlot(lookup.layouts.object),
      },
    }),
    ...(owner.dependencies.generator && {
      generatorFunctionPrototype: tx.physicalIndex(
        pack.objects[generatorFunctionPrototypeIndex(requirementObjects)]!.global,
      ),
    }),
  };
}
/** (#8130) The requirement row of %GeneratorFunction.prototype%, held wherever the realm holds generator functions. */
function generatorFunctionPrototypeIndex(objects: readonly { readonly id: string }[]): number {
  const index = objects.findIndex(({ id }) => id === GENERATOR_FUNCTION_PROTOTYPE_ID);
  return index < 0 ? fail("generator functions are held without %GeneratorFunction.prototype%") : index;
}
/**
 * (#7354 C) The kernel's own operand record, for a body that a realm owner builds over the kernel (the source-callable
 * adapters), so it calls the kernel's functions and types instead of deriving its own. Physical, so fill phase only.
 */
export function nativeBuiltinFunctionOperands(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionReservations,
): BuiltinFunctionPrototypeOperands {
  const owner = current(tx, pack);
  return (owner.operands ??= operands(tx, pack, owner));
}
/** The global of the prototype `id`, which a realm that creates objects over it holds. */
export function heldPrototype(objects: BuiltinFunctionPrototypeOperands["objects"], id: string): number {
  return objects.find((object) => object.id === id)?.global ?? fail(`${id} is not held`);
}
/** (#7354 G1) Error creation's operands: each held constructor's prototype object, by its selector. */
function errorCreateOperands(d: BuiltinFunctionPrototypeOperands): ErrorCreateOperands {
  return {
    ...d,
    prototypes: d.objects.flatMap(({ id, global }) => {
      const selector = NATIVE_ERROR_CONSTRUCTORS.findIndex((name) => id === `%${name}.prototype%`);
      return selector < 0 ? [] : [{ selector, global }];
    }),
  };
}
const globalObjectProperties = ({ objects = [] }: NativeBuiltinFunctionRequirements) =>
  objects.find(({ id }) => id === GLOBAL_OBJECT_ID)!.properties;
/** The built-ins on the global object the front end reads by their bare name without asking it: all but the live ones (#8679). */
const heldGlobalNames = (requirements: NativeBuiltinFunctionRequirements): readonly string[] =>
  globalObjectProperties(requirements).flatMap(({ key, writable }) =>
    writable && typeof key === "string" && !requirements.globalKeys!.live.includes(key) ? [key] : [],
  );
/** The global object's key table; `scripts`: whether it lists the keys the program's Scripts declare. */
function globalKeysInit(
  tx: PhysicalModuleReservations,
  requests: NativeBuiltinFunctionRequests,
  text: (name: string) => NeutralInstr[],
  scripts: boolean,
): NeutralInstr[] {
  const { layout } = nativeBuiltinFunctionRequestDependencies(tx, requests).arguments;
  const globalKeys = requests.requirements.globalKeys!;
  const stored = new Set(globalObjectProperties(requests.requirements).map(({ key }) => key));
  const realm = globalKeys.realm?.filter((name) => !stored.has(name));
  const declared = scripts ? globalKeys.declared : [];
  return globalKeyTable(layout, { ...globalKeys, declared, realm }, heldGlobalNames(requests.requirements), text);
}
function fillGlobalKeys(
  tx: PhysicalModuleReservations,
  { requests }: NativeBuiltinFunctionReservations,
  { state, table }: NonNullable<NativeBuiltinFunctionReservations["globalKeys"]>,
  d: BuiltinFunctionPrototypeOperands,
): void {
  tx.fillProgramGlobal(table, globalKeysInit(tx, requests, d.text, true));
  tx.fillFunction(state, buildGlobalKeyStateDefinition(d));
}
/**
 * (#8781) The key table of a copy of the realm (`program/realm-copies.ts`), with the global holding the realm's own:
 * the Scripts run in the program's realm, so no copy's global object has a key they declare.
 */
export function nativeRealmCopyGlobalKeys(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionReservations,
): { readonly global: number; readonly init: NeutralInstr[] } | undefined {
  current(tx, pack);
  if (!pack.globalKeys) return undefined;
  const { strings } = nativeBuiltinFunctionRequestDependencies(tx, pack.requests);
  const text = (name: string): NeutralInstr[] => [
    ...nativeStringLiteralInstrs(tx, strings, name),
    { op: "value.from_object" },
  ];
  return { global: tx.physicalIndex(pack.globalKeys.table), init: globalKeysInit(tx, pack.requests, text, false) };
}
export function fillNativeBuiltinFunctionResources(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionReservations,
): void {
  const owner = current(tx, pack);
  if (tx.state !== "filling" || owner.filled) fail("invalid phase or duplicate canonical fill");
  completedDependencies(tx, pack, owner);
  const d = nativeBuiltinFunctionOperands(tx, pack),
    lookup = owner.dependencies.descriptorDependencies.storageDependencies.lookupDependencies;
  if (pack.globals.ordinalTable)
    tx.fillGlobal(pack.globals.ordinalTable, [{ op: "object.null", type: d.vectorArrayTypeIdx }]);
  tx.fillGlobal(pack.globals.realm, [{ op: "object.null", type: pack.realmType.typeIndex }]);
  tx.fillGlobal(pack.globals.objectPrototype, [{ op: "value.null" }]);
  tx.fillGlobal(pack.globals.state, [{ op: "i32.const", value: 0 }]);
  tx.fillGlobal(pack.globals.realmReady, [{ op: "i32.const", value: 0 }]);
  if (owner.dependencies.proxyLink) tx.fillGlobal(owner.dependencies.proxyLink.linked, [{ op: "i32.const", value: 0 }]);
  for (const { global } of pack.objects) tx.fillGlobal(global, [{ op: "value.null" }]);
  for (const { abort } of pack.unmodelled?.rows ?? [])
    tx.fillFunction(abort, { locals: [], body: [{ op: "unreachable" }] });
  if (pack.globalKeys) fillGlobalKeys(tx, pack, pack.globalKeys, d);
  if (pack.errorCreate) tx.fillFunction(pack.errorCreate, buildErrorCreateDefinition(errorCreateOperands(d)));
  // Select by intrinsic identity only. Calling an overridden method still
  // goes through the normal lookup and source closure dispatcher.
  const { values } = owner.dependencies.descriptorDependencies.sameValueDependencies;
  const wrappers = realmWrapperOperands(
    tx,
    { values, symbols: lookup.symbols, wrappers: owner.dependencies.wrappers },
    nativeBuiltinFunctionRequestDependencies(tx, pack.requests).strings.layout.anyStrTypeIdx,
  );
  const kinds = converting(wrappers.kinds);
  const { accessorCalls } = owner.dependencies;
  // (#9155) A program that reaches an accessor only by a listed or a computed key has no dispatchers: a call traps.
  const programHalf = (id: string) => {
    const half = PROGRAM_ACCESSOR_HALVES[id];
    return half && accessorCalls && { half, method: accessorCalls[half].handle };
  };
  pack.entries.forEach((entry, index) => {
    tx.fillGlobal(entry.singleton, [{ op: "object.null", type: entry.type.typeIndex }]);
    const program = programHalf(entry.id);
    const wrapper = kinds.find((row) => entry.id === realmMethodId(row.kind + ".prototype", "valueOf"));
    tx.fillFunction(
      entry.algorithm,
      wrapper
        ? { locals: [], body: wrapperThisValue(wrappers, wrapper, builtinFailure(d)) }
        : program
          ? buildProgramAccessorDefinition(d, {
              ...program,
              singleton: d.entries[index]!.singleton,
            })
          : buildBuiltinFunctionAlgorithmDefinition(d, d.entries[index]!),
    );
    tx.fillFunction(entry.lifted, buildBuiltinFunctionLiftedDefinition(d, d.entries[index]!, index));
    tx.fillFunction(entry.getter, buildBuiltinFunctionSingletonDefinition(d, d.entries[index]!));
    tx.declareFunctionReference(entry.lifted);
  });
  const fill = (role: FunctionRole, body: ReturnType<typeof buildBuiltinFunctionInitializer>) =>
    tx.fillFunction(pack.functions[role], body);
  fill("initialize", buildBuiltinFunctionInitializer(d));
  fill("match", buildBuiltinFunctionMatchDefinition(d));
  fill("callVector", buildBuiltinFunctionCallDefinition(d));
  fill("construct", { locals: [], body: builtinFailure(d, 1) });
  for (const [role, slot] of [
    ["bag", "bag"],
    ["arity", "arity"],
    ["getPrototypeOf", "prototype"],
    ["initialName", "initialName"],
  ] as const)
    fill(role, buildBuiltinFunctionSlotDefinition(d, slot));
  fill("objectPrototype", {
    locals: [],
    body: readBuiltinRealmGlobal(d, d.objectPrototype),
  });
  fill("realmIdentity", {
    locals: [],
    body: [...readBuiltinRealmGlobal(d, d.realm), { op: "object.non_null" }, { op: "value.from_object" }],
  });
  if (pack.unmodelled) tx.fillFunction(pack.unmodelled.dispatch, buildUnmodelledDispatch(d));
  const { ownElements, buffer } = owner.dependencies;
  fill("findOwn", buildBuiltinFunctionFindOwn(d));
  if (pack.heldInPartMiss) tx.fillFunction(pack.heldInPartMiss, buildHeldInPartMiss(d));
  fill("hasOwn", buildBuiltinFunctionHasOwn(d));
  fill("getOwn", buildBuiltinFunctionGetOwn(d));
  fill(
    "ownDescriptor",
    withOwnElement(
      buildBuiltinFunctionOwnDescriptor(d),
      ownElements && { answer: ownElements.descriptor.handle, isImmutable: ownElements.isImmutable?.handle },
      builtinUndefined(d),
    ),
  );
  fill("defineData", buildBuiltinFunctionDefine(d, "data"));
  fill("defineAccessor", buildBuiltinFunctionDefine(d, "accessor"));
  fill("defineAttributes", buildBuiltinFunctionDefine(d, "attributes"));
  fill(
    "deleteOwn",
    buildBuiltinFunctionDeleteOwn({
      ...d,
      mappedArguments: owner.dependencies.descriptorDependencies.mappedArguments,
    }),
  );
  fill("isExtensible", buildBuiltinFunctionExtensibility(d, false));
  fill("preventExtensions", buildBuiltinFunctionExtensibility(d, true));
  fill("writeOwn", buildBuiltinFunctionWriteOwn(d));
  fill("writeOwnStrict", buildBuiltinFunctionWriteOwnStrict(d));
  const stringLayout = {
    anyStrTypeIdx: lookup.strings.layout.anyStrTypeIdx,
    nativeStrTypeIdx: lookup.strings.layout.nativeStrTypeIdx,
    nativeStrDataTypeIdx: lookup.strings.layout.nativeStrDataTypeIdx,
    flattenIdx: lookup.flatten.flatten.handle,
  };
  fill("arrayIndex", buildStringExoticIndexDefinition(stringLayout));
  if (pack.stringVirtualOwn) {
    tx.fillFunction(
      pack.stringVirtualOwn,
      buildStringVirtualOwnDescriptorDefinition({
        ...stringLayout,
        objectTypeIdx: d.objectTypeIdx,
        stringObjectTypeIdx: tx.physicalIndex(owner.dependencies.wrappers!.layouts.types.String),
        firstSlot: d.firstSlot,
        propEntryTypeIdx: d.entryTypeIdx,
        indexIdx: pack.functions.arrayIndex.handle,
      }),
    );
  }
  fill(
    "keyBefore",
    buildStringKeyOrderDefinition({
      propEntryType: d.entryTypeIdx,
      symbolType: lookup.symbols.types.symbol.typeIndex,
      arrayIndex: pack.functions.arrayIndex.handle,
    }),
  );
  const receivers: VirtualIndices["receivers"] = [
    ...(pack.stringVirtualOwn && d.stringWrapperType !== undefined
      ? [
          {
            typeIdx: d.stringWrapperType,
            count: [
              { op: "record.get", type: d.stringWrapperType, field: d.firstSlot } as const,
              { op: "record.get", type: stringLayout.anyStrTypeIdx, field: 0 } as const,
            ],
          },
        ]
      : []),
    ...(d.arrays ? [{ typeIdx: d.arrays.arrayTypeIdx, count: [denseArrayField(d.arrays, "size")] }] : []),
    ...(ownElements && buffer
      ? [
          {
            typeIdx: buffer.typeIndex,
            count: [{ op: "value.from_object" } as const, { op: "call", funcIdx: ownElements.count.handle } as const],
          },
        ]
      : []),
  ];
  const virtual = pack.indexKey && receivers.length ? { indexKey: pack.indexKey.handle, receivers } : undefined;
  fill("ownKeys", buildBuiltinFunctionOwnKeys(d, virtual));
  if (pack.storedOwnKeys) tx.fillFunction(pack.storedOwnKeys, buildBuiltinFunctionOwnKeys(d, virtual, "stored"));
  fill("lookup", buildBuiltinFunctionLookup(d));
  fill("get", buildBuiltinFunctionGet(d));
  fill("has", buildBuiltinFunctionHas(d));
  fill("setPrototypeOf", buildBuiltinFunctionSetPrototype(d));
  for (const arity of [0, 1, 2, 3] as const)
    fill(("method" + arity) as FunctionRole, buildBuiltinFunctionMethodDefinition(d, arity));
  owner.filled = true;
}
/** Kernel completion deliberately grants no standard realm/provider acceptance. */
export function requireCompletedNativeBuiltinFunctionKernel(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionReservations,
  expectedDependencies: NativeBuiltinFunctionDependencies,
): NativeBuiltinFunctionReservations {
  requireNativeBuiltinFunctionReservations(tx, pack, expectedDependencies);
  const owner = owners.get(pack)!;
  if (!owner.filled) fail("missing canonical builtin fill");
  completedDependencies(tx, pack, owner);
  [...owner.functions, ...owner.globals].forEach((token) => tx.assertCompletedReservation(token));
  return pack;
}
export function nativeBuiltinFunctionReservationInventory(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionReservations,
) {
  const owner = current(tx, pack);
  return Object.freeze({
    keys: owner.keys,
    functions: owner.functions,
    globals: owner.globals,
    types: Object.freeze([pack.realmType, ...pack.entries.map((row) => row.type)]),
    completionScope: pack.completionScope,
    gaps: Object.freeze([
      "complete Object/Function realm",
      "heterogeneous Get/SetPrototypeOf",
      "source/builtin getter invocation",
      "canonical intrinsic descriptor demand issuer",
    ] as const),
  });
}
/** Resolve aliases from the same authenticated reservation pack while building a physical body. */
export function nativeBuiltinFunctionSingletonBindings(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionReservations,
): (alias: string) => Entry {
  current(tx, pack);
  const bindings = new Map<string, Entry>();
  for (const [index, row] of pack.requests.requirements.intrinsics.entries())
    for (const alias of row.aliases) bindings.set(alias, pack.entries[index]!);
  return (alias) => bindings.get(alias) ?? fail("unknown intrinsic alias");
}

export function nativeBuiltinFunctionSingletonBinding(
  tx: PhysicalModuleReservations,
  pack: NativeBuiltinFunctionReservations,
  alias: string,
): Entry {
  return nativeBuiltinFunctionSingletonBindings(tx, pack)(alias);
}
