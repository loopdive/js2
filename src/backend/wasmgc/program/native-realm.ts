// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
export { reserveExceptionReader } from "./native-exception-kind.js";
import { preparedValidationEnabled } from "../../../shared/contracts/prepared-validation.js";
import { reserveSharedRegExpLiterals } from "../resources/native-regexp-shared-literals.js";
import { DISTINCT_RECORD_INITIALIZER } from "../../../shared/contracts/ordinary-record-layout.js";
import { takesIndex } from "../../../shared/contracts/index-operations.js";
import type { GlobalVariableSlots } from "./global-variable-cells.js";
import { globalVariableSlots } from "./global-variable-slots.js";
import { MIN_PROTOTYPE_SIZE, type NativeReceiverSlots } from "./receiver-layout-bodies.js";
import type { NativeNumberSlots } from "./number-projection.js";
import {
  ARRAY_BUFFER_PROTOTYPE_ID,
  DATE_PROTOTYPE_ID,
  GENERATOR_PROTOTYPE_ID,
  NATIVE_WRAPPER_CONSTRUCTORS,
  REGEXP_PROTOTYPE_ID,
  TYPED_ARRAY_PROTOTYPE_ID,
  type RaisedErrorName,
} from "../../../runtime/contracts/native-realm-catalog.js";
import type { BuiltinSingletonReadSlots } from "./builtin-singleton-reads.js";
import {
  arrayMethodFeatures,
  cursorFeatures,
  functionInitializers,
  hintedLookupFeatures,
  recordInitializers,
  sourceTextFeatures,
  stringCursorFeatures,
} from "./realm-feature-groups.js";
import {
  fillNativeRealmBuffers,
  nativeRealmBufferInventory,
  reserveNativeRealmBuffers,
} from "../resources/native-realm-buffers.js";
import { firstSlot, reserveOrdinarySlotSubtype, SOURCE_TEXT_SLOT } from "../resources/native-slot-carriers.js";
import { reserveNativeRealmRegExpMatch, reserveNativeRealmRegExpResources } from "../resources/native-realm-regexp.js";
import { heldRegExpAccessors, reserveNativeRealmRegExpAccessors } from "../resources/native-realm-regexp-accessors.js";
import {
  heldCollectionSizes,
  reserveNativeRealmCollections,
  usesCollectionStorage,
} from "../resources/native-realm-collections.js";
import { reserveNativeRealmGenerators } from "../resources/native-realm-generators.js";
import { holdsDisposableStacks, reserveNativeRealmDisposables } from "../resources/native-realm-disposables.js";
import { ITERATOR_PROTOTYPE_IDS, reserveNativeRealmIterators } from "../resources/native-realm-iterators.js";
import { usesPrivateElements } from "../resources/native-realm-private-elements.js";
import {
  proxyOperand,
  realmCallableTest,
  reserveNativeRealmProxies,
  usesProxies,
} from "../resources/native-realm-proxies.js";
import { reserveNativeRealmPromises, usesPromises } from "../resources/native-realm-promises.js";
import { nativeBuiltinFunctionRequestDependencies } from "../resources/native-builtin-function-requests.js";
import { reserveNativeRegExpPatternCompiler } from "../resources/native-regexp-pattern-compiler.js";
import {
  builtinThrow,
  builtinUndefined,
  sourceClosureOrdinal,
} from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  PreparedIrProgram,
  PreparedIrProgramRuntimeProjection,
  PreparedIrProgramFailure,
} from "../../../ir/program/prepared-contracts.js";
import {
  assertNativeRealmRequirementsIssued,
  heldCatalogRows,
  heldValueIds,
  raisedErrors,
  seedsAccessors,
  unheldKeysOf,
  type NativeRealmRequirements,
  OWN_KEY_WALKS,
} from "../../../ir/program/native-realm-requirements.js";
import { collectNativeStringValueDemands } from "../../../ir/program/native-string-value-demands.js";
import {
  deriveNativeValueResourcePlan,
  type NativeValueResourcePlan,
} from "../../../ir/program/native-value-resources.js";
import {
  planNativeInvocationRequirements,
  assertNativeInvocationRequirementsIssued,
  type NativeInvocationRequirements,
} from "../../../ir/program/native-invocation-requirements.js";
import {
  deriveNativeVectorResourcePlan,
  type NativeVectorResourcePlan,
} from "../../../ir/program/native-vector-resources.js";
import { preparedIrDataMismatch } from "../../../ir/program/data.js";
import type {
  PhysicalModuleReservations,
  FunctionReservation,
  TypeReservation,
  GlobalReservation,
  TagReservation,
  TagImportReservation,
} from "../../../wasm/physical/module-reservations.js";
import {
  assertNativeStringValueReservationInput,
  planNativeStringValuePhysical,
  reserveNativeStringValueResources,
  requireCompletedNativeStringValues,
  type NativeStringValueReservationInput,
  type NativeStringValueReservations,
} from "./native-string-values.js";
import { buildsMatchIndices, readNativeRealmLiteralInput } from "./native-realm-literals.js";
import {
  familyObjects,
  familyProperties,
  holdsMarkedProperty,
  isRootMethod,
  realmEntryOf,
} from "./native-realm-families.js";
import {
  fillNativeIndexKeys,
  fillNativeRealmArrays,
  nativeIndexKeyInventory,
  nativeRealmArrayInventory,
  reserveNativeIndexKeys,
  reserveNativeRealmArrays,
} from "../resources/native-realm-arrays.js";
import {
  fillNativeRealmWrappers,
  heldWrapperKinds,
  realmWrapperKinds,
  nativeRealmWrapperInventory,
  reserveNativeRealmWrappers,
} from "../resources/native-realm-wrappers.js";
import {
  reserveNativeVectorTypes,
  requireNativeVectorTypeReservations,
  type NativeVectorTypeReservations,
} from "../resources/native-vectors.js";
import {
  reserveNativeStringLiteralTypes,
  nativeStringTypeKeys,
  nativeStringLiteralReservationInventory,
  nativeStringLiteralInstrs,
  type NativeStringLiteralRequirements,
} from "../resources/native-string-literals.js";
import {
  declareNativeInvocationSubstrateResources,
  reserveNativeInvocationSubstrateResources,
  nativeInvocationSubstrateReservationInventory,
  fillNativeInvocationSubstrateResources,
  requireCompletedNativeInvocationSubstrate,
  type NativeInvocationSubstrateReservations,
} from "../resources/native-invocation-substrate.js";
import {
  declareNativeBuiltinFunctionRequests,
  requireNativeBuiltinFunctionRequests,
  type NativeBuiltinFunctionBehavior,
  type NativeBuiltinFunctionRequests,
} from "../resources/native-builtin-function-requests.js";
import {
  declareNativeClosureResources,
  instantiateNativeClosureRequirements,
  reserveNativeClosureResources,
  nativeClosureReservationInventory,
  type NativeClosureReservations,
  type NativeClosureDeclarationPlan,
} from "../resources/native-closures.js";
import {
  nativeSourceRefCellTypes,
  requireNativeSourceClosureTypes,
  type NativeSourceClosureTypes,
} from "../resources/native-source-closures.js";
import {
  nativeInvocationAccessorCalls,
  nativeInvocationFunctions,
  nativeInvocationTypes,
  requireCompletedNativeInvocation,
  type NativeInvocationReservations,
} from "../resources/native-invocation.js";
import {
  reserveNativeStringEqualityResources,
  fillNativeStringEqualityResources,
  nativeStringEqualityReservationInventory,
} from "../resources/native-string-equality.js";
import {
  reserveNativeBooleanResources,
  fillNativeBooleanResources,
  requireNativeBooleanReservations,
} from "../resources/native-booleans.js";
import {
  declareNativeBigIntResources,
  reserveNativeBigIntResources,
  fillNativeBigIntResources,
  nativeBigIntReservationInventory,
} from "../resources/native-bigint.js";
import {
  reserveNativeSymbolCarrierResources,
  fillNativeSymbolCarrierResources,
  nativeSymbolCarrierReservationInventory,
} from "../resources/native-symbol-carrier.js";
import { reserveNativeRealmSymbols } from "../resources/native-realm-symbols.js";
import { reserveNativeRealmIteratorAccessors } from "../resources/native-realm-iterator-accessors.js";
import { reserveNativeRealmSpecies } from "../resources/native-realm-species.js";
import { reserveNativeRealmSumPrecise } from "../resources/native-realm-sum-precise.js";
import { reserveNativeRealmJoinStack } from "../resources/native-realm-join-stack.js";
import {
  declareNativeObjectLayouts,
  reserveNativeObjectLayouts,
  nativeObjectLayoutReservationInventory,
} from "../resources/native-object-layouts.js";
import { declareNativeObjectLookupResources } from "../resources/native-object-access-declarations.js";
import {
  reserveNativeObjectLookupResources,
  fillNativeObjectLookupResources,
  nativeObjectLookupReservationInventory,
} from "../resources/native-object-access.js";
import {
  declareNativeObjectStorageResources,
  reserveNativeObjectStorageResources,
  fillNativeObjectStorageResources,
  nativeObjectStorageReservationInventory,
} from "../resources/native-object-storage.js";
import {
  declareNativeObjectSameValueResources,
  reserveNativeObjectSameValueResources,
  fillNativeObjectSameValueResources,
  nativeObjectSameValueReservationInventory,
} from "../resources/native-object-same-value.js";
import {
  declareNativeObjectDescriptorResources,
  reserveNativeObjectDescriptorResources,
  fillNativeObjectDescriptorResources,
  nativeObjectDescriptorReservationInventory,
} from "../resources/native-object-descriptors.js";
import {
  reserveNativeBuiltinFunctionResources,
  nativeBuiltinFunctionOperands,
  fillNativeBuiltinFunctionResources,
  requireCompletedNativeBuiltinFunctionKernel,
  nativeBuiltinFunctionReservationInventory,
  type NativeBuiltinFunctionDependencies,
} from "../resources/native-builtin-functions.js";

import {
  reserveNativeSourceObjectResources,
  fillNativeSourceObjectResources,
  nativeSourceObjectReservationInventory,
  nativeSourceObjectTypes,
  nativeSourceObjectGlobals,
  requireCompletedNativeSourceObjects,
  type NativeSourceObjectFeature,
} from "../resources/native-source-objects.js";
import type { LowerLibraryFunction } from "../resources/native-library-rows.js";

function fail(detail: string): never {
  throw Error("native realm composition: " + detail);
}
/** Existing source string selection plus its optional authenticated realm supplement. */
export function prepareNativeProgramStringInput(
  program: PreparedIrProgram,
  projection: PreparedIrProgramRuntimeProjection,
  options: { readonly utf8Storage?: boolean; readonly stringConcatEmptyIdentity?: boolean },
  invocationRequirements?: NativeInvocationRequirements,
  realmRequirements?: NativeRealmRequirements,
): NativeStringValueReservationInput | PreparedIrProgramFailure | undefined {
  const demands = collectNativeStringValueDemands(program, projection);
  if (invocationRequirements !== undefined) assertNativeInvocationRequirementsIssued(invocationRequirements);
  const invocation =
    invocationRequirements ??
    (realmRequirements?.source
      ? planNativeInvocationRequirements(realmRequirements.source, { utf8Storage: options.utf8Storage === true })
      : undefined);
  const native = planNativeStringValuePhysical(
    demands,
    {
      representation: "native-string",
      utf8Storage: options.utf8Storage === true,
      stringConcatEmptyIdentity: options.stringConcatEmptyIdentity ?? true,
    },
    invocation,
    realmRequirements,
  );
  if (native.kind === "none") return undefined;
  if (native.kind !== "planned") return native;
  return Object.freeze({
    demands,
    plan: native.plan,
    ...(native.invocationRequirements ? { invocationRequirements: native.invocationRequirements } : {}),
    ...(realmRequirements ? { realmRequirements, realmLiterals: native.realmLiterals! } : {}),
    ...(native.outputRequirements ? { outputRequirements: native.outputRequirements } : {}),
    ...(native.plan.mode !== "literals"
      ? { valueRequirements: deriveNativeValueResourcePlan(program, projection, "native-string") }
      : {}),
  });
}
export interface NativeRealmReservations {
  readonly requirements: NativeRealmRequirements;
  readonly strings: NativeStringValueReservations;
  readonly substrate: NativeInvocationSubstrateReservations;
  readonly requests: NativeBuiltinFunctionRequests;
  /** (#7354 G1) The kernel's error creation, where the realm holds the Error family. */
  readonly errorCreate?: FunctionReservation;
  readonly completionScope: "native-realm-bootstrap";
}
interface Population {
  readonly closures: NativeClosureReservations;
  readonly closurePlan: NativeClosureDeclarationPlan;
  readonly sourceTypes?: NativeSourceClosureTypes;
}
interface Owner {
  readonly tx: PhysicalModuleReservations;
  readonly input: NativeStringValueReservationInput;
  readonly vectors: NativeVectorTypeReservations;
  readonly vectorPlan: NativeVectorResourcePlan;
  readonly requirements: NativeRealmRequirements;
  readonly strings: NativeStringValueReservations;
  population?: Population;
  kernel?: ReturnType<typeof reserveKernelResources>;
  /** The reserved realm's enumeration, which its completed slots report. */
  inventory?: ReturnType<typeof nativeRealmReservationInventory>;
  phase: "foundation" | "reserving-kernel" | "reserved" | "filling" | "complete" | "failed";
}
const owners = new WeakMap<NativeRealmReservations, Owner>();
/** A vector description is data; its association comes from the authenticated selected program. */
function assertFoundationVectors(input: NativeStringValueReservationInput, plan: NativeVectorResourcePlan): void {
  const { program, projection } = input.demands;
  const expected = deriveNativeVectorResourcePlan({
    wholeRuntime: program.wholeRuntime === true,
    functions: program.ir.functions,
    abiEntries: program.abi.entries,
    policy: projection.prepared.manifest.policy,
    providers: projection.prepared.manifest.providers,
    backend: projection.backend,
    target: projection.target,
  });
  if (preparedIrDataMismatch(plan, expected) !== undefined)
    fail("vector plan differs from selected program/projection");
}
function sharedCarriers(owner: Owner) {
  const types = nativeStringLiteralReservationInventory(owner.tx, owner.strings.strings).typePack;
  return {
    vectors: owner.vectors,
    vectorPlan: owner.vectorPlan,
    strings: { types, key: types.key, utf8Storage: types.utf8Storage },
  };
}
function current(tx: PhysicalModuleReservations, pack: NativeRealmReservations): Owner {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx || owner.requirements !== pack.requirements || owner.strings !== pack.strings)
    fail("foreign or copied realm owner");
  if (owner.phase === "failed") fail("failed composition has no completion authority");
  assertNativeRealmRequirementsIssued(pack.requirements);
  assertNativeStringValueReservationInput(owner.input);
  if (owner.input.realmRequirements !== pack.requirements) fail("substituted realm input identity");
  // The rest asks again about the parts that this compile reserved itself (#7380).
  if (!preparedValidationEnabled()) return owner;
  assertFoundationVectors(owner.input, owner.vectorPlan);
  requireNativeVectorTypeReservations(tx, owner.vectors, owner.vectorPlan);
  nativeInvocationSubstrateReservationInventory(tx, pack.substrate);
  requireNativeBuiltinFunctionRequests(tx, pack.requests);
  if (owner.population) {
    if (owner.population.sourceTypes)
      requireNativeSourceClosureTypes(
        tx,
        owner.population.sourceTypes,
        pack.requirements.source!,
        pack.requests,
        sharedCarriers(owner),
      );
    nativeClosureReservationInventory(tx, owner.population.closures, owner.population.closurePlan);
  }
  return owner;
}
function beginRealm(
  tx: PhysicalModuleReservations,
  input: NativeStringValueReservationInput,
  strings: NativeStringValueReservations,
  vectors: NativeVectorTypeReservations,
  vectorPlan: NativeVectorResourcePlan,
): NativeRealmReservations {
  const requirements = readNativeRealmLiteralInput(
    input,
    input.plan.literalRequirements.utf8Storage,
  )!.realmRequirements;
  const key = requirements.description.key,
    raises = raisedErrors(requirements.description.features),
    shared = {
      key: key + ":invocation-substrate",
      // (#7350 B3e, #7699) A RangeError or SyntaxError constructor only where the program raises one.
      ...(raises.length ? { raises } : {}),
    };
  // (#7354 G1) Reserved before the substrate, whose TypeError delegates to it; the kernel fills it.
  const errorCreate = requirements.description.intrinsics.includes("%Error%")
    ? tx.reserveFunction(key + ":error-create", key + ":error-create", {
        params: [{ kind: "externref" }, { kind: "i32" }],
        results: [{ kind: "externref" }],
      })
    : undefined;
  const substrate = reserveNativeInvocationSubstrateResources(
    tx,
    shared,
    { vectors, vectorPlan, strings: strings.strings, ...(errorCreate ? { errorCreate } : {}) },
    declareNativeInvocationSubstrateResources(shared, vectors.base ? { vectorBaseKey: vectors.base.key } : {}),
  );
  const catalog = requirements.description.catalog,
    held = heldCatalogRows(requirements.description),
    entryOf = realmEntryOf(requirements.description, heldValueIds(requirements.description));
  // The bootstrap's two functions, then (#7354 P1, G1) the function values the program can reach: one entry each
  // ((#7561) a held prototype and (#7609) the global object are objects, `familyObjects`). A family member's call
  // through the dispatcher is the run-time abort, whatever its catalog implementation
  // (`NativeBuiltinFunctionBehavior`).
  const functions = requirements.description.intrinsics.filter((id) => held.find((row) => row.id === id)?.callable);
  const intrinsics = [...catalog.bootstrap, ...functions].map((id, index) => {
    const row = held.find((row) => row.id === id),
      call = row?.callable;
    const behavior =
      index < catalog.bootstrap.length
        ? call?.implementation
        : row !== undefined && isRootMethod(held, row)
          ? "object-prototype-method"
          : "native";
    const supported =
      index >= catalog.bootstrap.length || behavior === "function-prototype" || behavior === "throw-type-error";
    if (!row || !call || !supported) fail("catalog row lacks its supported canonical behavior");
    const entry = behavior as NativeBuiltinFunctionBehavior;
    const properties = familyProperties(row, entryOf, seedsAccessors(row, requirements.description));
    return {
      id: index < catalog.bootstrap.length ? entry : id,
      behavior: entry,
      signatureId: "realm:signature:" + index,
      metadataId: "realm:metadata:" + index,
      initialName: call.initialName,
      initialLength: call.length,
      userFormalCount: 0,
      prototype:
        entry === "function-prototype"
          ? "object-prototype"
          : row.prototype === catalog.bootstrap[0]
            ? "function-prototype"
            : row.prototype!,
      constructible: row.constructible,
      aliases: row.aliases,
      ...(properties.length > 0 ? { properties } : {}),
      ...(row.identityOnly ? { identityOnly: true as const } : {}),
      ...(holdsMarkedProperty(row, "fixed") ? { fixed: true as const } : {}),
    };
  });
  const builtinRows = {
    key: key + ":builtins",
    intrinsics,
    ...familyObjects(
      held,
      entryOf,
      requirements.description.features.some((feature) => stringCursorFeatures.has(feature)),
    ),
    ...(requirements.description.globalKeys && { globalKeys: requirements.description.globalKeys }),
  };
  const uses = (...features: readonly string[]) =>
    requirements.description.features.some((feature) => features.includes(feature));
  const requests = declareNativeBuiltinFunctionRequests(
    tx,
    {
      ...builtinRows,
      ...(uses("js.object.own-names") ? { completeOwnNames: true as const } : {}),
      ...(uses("js.object.set-integrity", "js.object.test-integrity", "js.object.own-symbols", "js.object.own-keys")
        ? { completeOwnKeys: true as const }
        : {}),
      ...(uses("js.object.prevent-extensions", "js.object.set-integrity", "js.object.create-raw-json")
        ? { nonExtensibleObjects: true as const }
        : {}),
      ...(uses("js.object.for-in-keys") ? { forInKeys: true as const } : {}),
      ...(uses("js.object.bind-export") ? { moduleBindings: true as const } : {}),
    },
    {
      arguments: substrate.arguments,
      argumentPlan: substrate.argumentPlan,
      strings: strings.strings,
    },
  );
  let population: Population | undefined;
  if (!requirements.source) {
    const closurePlan = declareNativeClosureResources({
      startingClosureCounter: 0,
      requests: requests.requests,
      referenceTypeKeys: requests.referenceTypes.map((row) => row.key),
    });
    const closureRequirements = instantiateNativeClosureRequirements(
      tx,
      closurePlan,
      new Map(requests.referenceTypes.map((row) => [row.key, row])),
    );
    population = Object.freeze({
      closurePlan,
      closures: reserveNativeClosureResources(tx, closureRequirements, closurePlan),
    });
  }
  const pack = Object.freeze({
    requirements,
    strings,
    substrate,
    requests,
    ...(errorCreate ? { errorCreate } : {}),
    completionScope: "native-realm-bootstrap" as const,
  });
  owners.set(pack, { tx, input, vectors, vectorPlan, requirements, strings, population, phase: "foundation" });
  return pack;
}
/** Preserve unselected reservation order; selected realms authenticate before the first write. */
export function reserveNativeProgramFoundation(
  tx: PhysicalModuleReservations,
  vectorPlan: NativeVectorResourcePlan,
  literals: NativeStringLiteralRequirements | undefined,
  input: NativeStringValueReservationInput | undefined,
) {
  if (input) {
    assertNativeStringValueReservationInput(input);
    assertFoundationVectors(input, vectorPlan);
    if (!literals || preparedIrDataMismatch(literals, input.plan.literalRequirements) !== undefined)
      fail("string declaration differs from the retained input");
  }
  const vectorTypes = reserveNativeVectorTypes(tx, vectorPlan);
  const stringTypes = literals ? reserveNativeStringLiteralTypes(tx, literals.key, literals.utf8Storage) : undefined;
  const earlyStrings =
    input?.realmRequirements && stringTypes ? reserveNativeStringValueResources(tx, input, stringTypes) : undefined;
  const realm = earlyStrings && input ? beginRealm(tx, input, earlyStrings, vectorTypes, vectorPlan) : undefined;
  return { vectorTypes, stringTypes, earlyStrings, realm };
}

/** What the realm holds and the features it uses, which decide the resources the kernel reserves. */
function heldFamilies({ requirements: { description }, strings }: NativeRealmReservations) {
  const { features } = description,
    heldRows = heldCatalogRows(description),
    heldIds: ReadonlySet<string> = new Set(heldRows.map(({ id }) => id));
  const holds = (...ids: readonly string[]) => ids.some((id) => heldIds.has(id));
  const wrapperKinds = heldWrapperKinds(heldRows, features.includes("js.object.create-wrapper"));
  // (#7933) A realm stores keyed collections where it uses their storage or holds a `size` getter, which reads it.
  const collectionSizes = heldCollectionSizes(description.intrinsics);
  const subtypes = {
    // The descriptor pack delegates array definitions, including length changes, to this resource.
    holdsArrays: heldRows.some((row) => row.array),
    holdsWrappers: wrapperKinds.length > 0,
    holdsRegExp: strings.regexp !== undefined,
    holdsDate: holds(DATE_PROTOTYPE_ID),
    holdsBuffers: holds(ARRAY_BUFFER_PROTOTYPE_ID),
    holdsSourceBag: features.some((feature) => sourceTextFeatures.has(feature)),
    holdsAsciiMethodBag: features.includes("js.object.init-ascii-method"),
    holdsDerivedConstructors: features.includes("js.object.link-constructor-heritage"),
    holdsCollections: collectionSizes.length > 0 || usesCollectionStorage(features),
    holdsGenerators: holds(GENERATOR_PROTOTYPE_ID),
    holdsIterators: holds(...ITERATOR_PROTOTYPE_IDS),
    holdsPromises: usesPromises(features),
    holdsDisposables: holdsDisposableStacks(description.intrinsics),
  };
  return {
    heldIds,
    features,
    wrapperKinds,
    collectionSizes,
    ...subtypes,
    // Keep ordinary storage extensible only when the realm reserves an object subtype.
    extendsObject: Object.values(subtypes).includes(true),
    holdsProxies: usesProxies(features),
    holdsPrivateElements: usesPrivateElements(features),
  };
}
type HeldFamilies = ReturnType<typeof heldFamilies>;

/** What the kernel is built on: the value resources with their plan, and the closure population. */
interface KernelInputs {
  readonly number: NonNullable<NativeStringValueReservations["number"]>;
  readonly valuePlan: NativeValueResourcePlan;
  readonly population: Population;
}

/** The carriers and equality of the primitive values the object model stores and compares. */
function reserveKernelValues(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  { number, valuePlan }: KernelInputs,
) {
  const { key } = pack.requirements.description;
  const equality = reserveNativeStringEqualityResources(tx, key + ":equality", number.flatten, true);
  const booleans =
    number.booleans ??
    reserveNativeBooleanResources(tx, key + ":booleans", number.values, valuePlan, number.dependencies);
  const bigintPlan = declareNativeBigIntResources(key + ":bigints"),
    bigints = reserveNativeBigIntResources(tx, key + ":bigints", bigintPlan);
  const symbols = reserveNativeSymbolCarrierResources(tx, key + ":symbols", pack.strings.strings);
  return { equality, booleans, ownsBooleans: !number.booleans, bigintPlan, bigints, symbols };
}
type KernelValues = ReturnType<typeof reserveKernelValues>;

/** The index keys and arrays, the ordinary object, and its wrapper, Date and buffer subtypes. */
function reserveKernelLayouts(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  held: HeldFamilies,
  { symbols, bigints }: KernelValues,
) {
  const { heldIds, features, wrapperKinds, extendsObject, holdsArrays, holdsWrappers, holdsDate, holdsBuffers } = held;
  const { holdsCollections, holdsPrivateElements } = held;
  const { key } = pack.requirements.description,
    strings = pack.strings.strings;
  const takesIndices = features.some(takesIndex);
  // (#7350 B3c) Arrays format their index keys, and so does a for-in over a String object's virtual indices, (#8902)
  // every walk over a TypedArray's own keys, and (#8552) every operation that takes an index.
  const indexKeys =
    holdsArrays ||
    takesIndices ||
    (heldIds.has(TYPED_ARRAY_PROTOTYPE_ID) && features.some((feature) => OWN_KEY_WALKS.has(feature))) ||
    (features.includes("js.object.for-in-keys") && wrapperKinds.includes(NATIVE_WRAPPER_CONSTRUCTORS.indexOf("String")))
      ? reserveNativeIndexKeys(tx, key, strings.layout.nativeStrTypeIdx, takesIndices)
      : undefined;
  const layoutRequirements = {
      key: key + ":objects",
      ...(extendsObject ? { extensible: true as const } : {}),
      ...(holdsPrivateElements ? { privateElements: true as const } : {}),
      ...(holdsCollections ? { identityHash: true as const } : {}),
    },
    layoutPlan = declareNativeObjectLayouts(layoutRequirements);
  const layouts = reserveNativeObjectLayouts(tx, layoutRequirements, layoutPlan);
  const vectors = nativeBuiltinFunctionRequestDependencies(tx, pack.requests).arguments;
  const arrays =
    holdsArrays && indexKeys ? reserveNativeRealmArrays(tx, key, indexKeys, layouts, vectors.array) : undefined;
  const wrappers = holdsWrappers
    ? reserveNativeRealmWrappers(tx, key, wrapperKinds, { objects: layouts, objectPlan: layoutPlan, strings, symbols })
    : undefined;
  const date = holdsDate ? reserveOrdinarySlotSubtype(tx, key, layouts.object, "date") : undefined;
  const buffers = holdsBuffers
    ? reserveNativeRealmBuffers(tx, key, layouts.object, heldIds, features, bigints)
    : undefined;
  return { indexKeys, arrays, layoutPlan, layouts, wrappers, date, buffers };
}
type KernelLayouts = ReturnType<typeof reserveKernelLayouts>;
type KernelFamilies = ReturnType<typeof reserveKernelFamilies>;

/** The RegExp object, its matcher and its pattern compiler, each where the program needs it. */
function reserveKernelRegExp(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  { number: { flatten } }: KernelInputs,
  { features }: HeldFamilies,
  { layouts }: KernelLayouts,
) {
  const { key, intrinsics } = pack.requirements.description;
  const { literals: regexpLiterals, words } = pack.strings.regexp ?? {};
  const regexpUses = {
    test: features.includes("js.object.regexp-match") || features.includes("js.object.try-regexp-test"),
    exec: features.includes("js.object.regexp-exec"),
    split: features.includes("js.object.regexp-split"),
    replace: features.includes("js.object.regexp-replace"),
    global: features.includes("js.object.regexp-global"),
  };
  // (#7699) A RegExp constructed from strings compiles its pattern at run time.
  const regexpCompiler =
    regexpLiterals && words && features.includes("js.object.construct-regexp")
      ? reserveNativeRegExpPatternCompiler(tx, key + ":regexp-compiler", {
          words,
          carrier: regexpLiterals.carrier,
          flatten,
          texts: pack.strings.strings.literals.map(({ text }) => text),
        })
      : undefined;
  const regexp = regexpLiterals
    ? reserveNativeRealmRegExpResources(tx, key + ":regexp", {
        object: layouts.object,
        propMap: layouts.propMap,
        propEntry: layouts.propEntry,
        literals: regexpLiterals,
        recompiles: features.includes("js.object.regexp-adopt-matcher"),
        ...(regexpCompiler ? { compiler: regexpCompiler } : {}),
      })
    : undefined;
  const regexpMatch =
    regexp && regexpLiterals && words && Object.values(regexpUses).includes(true)
      ? reserveNativeRealmRegExpMatch(tx, key + ":regexp-vm", regexp, regexpLiterals, words, flatten, regexpUses)
      : undefined;
  // (#7739) The getters of %RegExp.prototype% the realm holds, which the kernel's entries call.
  const heldAccessors = heldRegExpAccessors(intrinsics);
  const regexpAccessors = heldAccessors.length
    ? reserveNativeRealmRegExpAccessors(tx, key + ":regexp-accessors", heldAccessors)
    : undefined;
  // (#9231) The RegExp of a literal that js2 asks by itself.
  const regexpShared =
    regexp && regexpLiterals && features.includes("js.object.shared-regexp")
      ? reserveSharedRegExpLiterals(tx, key + ":regexp-shared", regexp, regexpLiterals.programs.length)
      : undefined;
  return { regexp, regexpMatch, regexpCompiler, regexpAccessors, regexpShared };
}

/**
 * Collections, generators, iterators, proxies and promises, the functions of Symbol, species, the accessors of
 * Iterator.prototype and `Math.sumPrecise`, and the bags of methods and constructors: what stands between the RegExp
 * resources and the lookup in the module's order.
 */
function reserveKernelFamilies(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  {
    features,
    collectionSizes,
    holdsCollections,
    holdsGenerators,
    holdsIterators,
    holdsProxies,
    holdsPromises,
    holdsDisposables,
    holdsSourceBag,
    holdsAsciiMethodBag,
    holdsDerivedConstructors,
  }: HeldFamilies,
  { equality, symbols }: KernelValues,
  { layouts }: KernelLayouts,
) {
  const { key, intrinsics } = pack.requirements.description;
  const collections = holdsCollections
    ? reserveNativeRealmCollections(
        tx,
        key + ":collections",
        {
          object: layouts.object,
          vector: nativeBuiltinFunctionRequestDependencies(tx, pack.requests).arguments.carrier,
        },
        collectionSizes,
      )
    : undefined;
  const generators = holdsGenerators
    ? reserveNativeRealmGenerators(tx, key + ":generators", layouts.object)
    : undefined;
  const iterators = holdsIterators ? reserveNativeRealmIterators(tx, key + ":iterators", layouts.object) : undefined;
  const proxies = holdsProxies ? reserveNativeRealmProxies(tx, key + ":proxies", layouts) : undefined;
  const promises = holdsPromises
    ? reserveNativeRealmPromises(tx, key + ":promises", layouts.object, features)
    : undefined;
  const disposables = holdsDisposables
    ? reserveNativeRealmDisposables(tx, key + ":disposables", layouts.object, intrinsics)
    : undefined;
  const realmSymbols = reserveNativeRealmSymbols(tx, key + ":symbols", features, intrinsics, symbols, equality.equals);
  const species = reserveNativeRealmSpecies(tx, key, intrinsics);
  const iteratorAccessors = reserveNativeRealmIteratorAccessors(tx, key, intrinsics);
  const sumPrecise = reserveNativeRealmSumPrecise(tx, key + ":sum-precise", features);
  const joinStack = reserveNativeRealmJoinStack(tx, key + ":join-stack", features);
  const sourceBag = holdsSourceBag
    ? reserveOrdinarySlotSubtype(tx, key, layouts.object, "source-function-bag")
    : undefined;
  const asciiMethodBag = holdsAsciiMethodBag
    ? reserveOrdinarySlotSubtype(tx, key, layouts.object, "ascii-method-bag")
    : undefined;
  const derivedConstructorBag = holdsDerivedConstructors
    ? // (#8368) The link replaces a function's bag, so it takes over the text the bag keeps.
      reserveOrdinarySlotSubtype(tx, key, layouts.object, "derived-constructor-bag", sourceBag && [SOURCE_TEXT_SLOT])
    : undefined;
  return {
    collections,
    generators,
    iterators,
    proxies,
    promises,
    disposables,
    realmSymbols,
    species,
    iteratorAccessors,
    sumPrecise,
    joinStack,
    sourceBag,
    asciiMethodBag,
    derivedConstructorBag,
  };
}

/** The operations of the ordinary object: key lookup, storage, SameValue and property descriptors. */
function reserveKernelObjectModel(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  { number, valuePlan, population }: KernelInputs,
  { features }: HeldFamilies,
  { equality, booleans, bigints, bigintPlan, symbols }: KernelValues,
  { arrays, layouts, layoutPlan, buffers }: KernelLayouts,
  { proxies }: KernelFamilies,
) {
  const { key } = pack.requirements.description,
    strings = pack.strings.strings,
    flatten = number.flatten;
  const lookupDependencies = {
    layouts,
    layoutPlan,
    strings,
    flatten,
    equality,
    symbols,
    ...(arrays ? { arrays: arrays.dense } : {}),
  };
  const lookup = reserveNativeObjectLookupResources(
    tx,
    key + ":lookup",
    lookupDependencies,
    declareNativeObjectLookupResources(key + ":lookup", {
      object: layouts.object.key,
      propEntry: layouts.propEntry.key,
      nativeString: nativeStringTypeKeys(nativeStringLiteralReservationInventory(tx, strings).typePack.key).flat,
    }),
  );
  const storageDependencies = { lookup, lookupDependencies };
  const storage = reserveNativeObjectStorageResources(
    tx,
    key + ":storage",
    storageDependencies,
    declareNativeObjectStorageResources(key + ":storage", layouts.object.key),
  );
  const sameValueDependencies = {
    values: number.values,
    valuePlan,
    valueDependencies: number.dependencies,
    booleans,
    bigints,
    bigintPlan,
    strings,
    flatten,
    equality,
  };
  const sameValue = reserveNativeObjectSameValueResources(
    tx,
    key + ":same-value",
    sameValueDependencies,
    declareNativeObjectSameValueResources(key + ":same-value"),
  );
  const descriptorDependencies = {
    access: pack.requirements.access,
    mappedArguments: features.includes("js.object.bind-argument"),
    storage,
    storageDependencies,
    sameValue,
    sameValueDependencies,
    errors: pack.substrate.errors,
    errorRequirements: pack.substrate.errorRequirements,
    errorDependencies: pack.substrate.errorDependencies,
    closures: population.closures,
    ...(arrays ? { arrayDefine: arrays.define } : {}),
    ...(buffers?.typedArrays
      ? { elementDefine: { carrier: buffers.carrier, define: buffers.typedArrays.define } }
      : {}),
    ...(proxies ? { proxies } : {}),
  };
  const descriptors = reserveNativeObjectDescriptorResources(
    tx,
    key + ":descriptors",
    descriptorDependencies,
    declareNativeObjectDescriptorResources(key + ":descriptors"),
  );
  return { lookup, storage, sameValue, sameValueDependencies, descriptors, descriptorDependencies };
}

/** Reserve the kernel's resources. The order of the steps is the order of the module's functions, types and globals. */
function reserveKernelResources(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  owner: Owner,
  exception: TagReservation | TagImportReservation,
  accessorCalls: NativeBuiltinFunctionDependencies["accessorCalls"],
) {
  const number = pack.strings.number,
    valuePlan = owner.input.valueRequirements,
    population = owner.population;
  if (!number || !valuePlan || !population) fail("missing actual values or joined closure population");
  const { key } = pack.requirements.description,
    held = heldFamilies(pack),
    { features } = held,
    inputs = { number, valuePlan, population };
  const values = reserveKernelValues(tx, pack, inputs);
  const objects = reserveKernelLayouts(tx, pack, held, values);
  const regexps = reserveKernelRegExp(tx, pack, inputs, held, objects);
  const families = reserveKernelFamilies(tx, pack, held, values, objects);
  const model = reserveKernelObjectModel(tx, pack, inputs, held, values, objects, families);
  const { layouts, wrappers, arrays, indexKeys, date, buffers } = objects;
  const { regexp, regexpMatch, regexpAccessors, regexpShared } = regexps;
  const { collections, generators, iterators, proxies, promises, disposables, realmSymbols, species } = families;
  const { iteratorAccessors, sumPrecise, joinStack, sourceBag, asciiMethodBag, derivedConstructorBag } = families;
  const { storage, descriptors, descriptorDependencies } = model;
  const kernelDependencies = {
    requests: pack.requests,
    ...(indexKeys ? { indexKey: indexKeys.indexKey } : {}),
    closures: population.closures,
    closurePlan: population.closurePlan,
    descriptors,
    descriptorDependencies,
    exception,
    ...(pack.errorCreate ? { errorCreate: pack.errorCreate } : {}),
    ...(accessorCalls ? { accessorCalls } : {}),
    ...(wrappers ? { wrappers } : {}),
    ...(date ? { date } : {}),
    ...(regexp ? { regexp: regexp.carrier } : {}),
    ...(collections ? { collection: collections.carrier } : {}),
    ...(buffers ? { buffer: buffers.carrier } : {}),
    ...(buffers?.typedArrays ? { ownElements: buffers.typedArrays.ownElements } : {}),
    ...(generators ? { generator: generators.carrier } : {}),
    ...(sourceBag ? { sourceBag } : {}),
    ...(derivedConstructorBag ? { derivedConstructor: derivedConstructorBag } : {}),
    ...(held.features.includes("js.object.link-function-prototype") ? { functionHeirs: true as const } : {}),
    ...(iterators ? { iterator: iterators } : {}),
    ...(promises ? { promise: promises.carrier } : {}),
    ...(proxies ? { proxies } : {}),
    ...(disposables ? { disposable: disposables.carrier } : {}),
    algorithms: {
      ...regexpAccessors?.algorithms,
      ...collections?.algorithms,
      ...disposables?.algorithms,
      ...buffers?.algorithms,
      ...realmSymbols.algorithms,
      ...species?.algorithms,
      ...iteratorAccessors?.algorithms,
    },
  };
  const kernel = reserveNativeBuiltinFunctionResources(tx, kernelDependencies);
  const unheld = unheldKeysOf(pack.requirements.description);
  const falseBoolean = number.booleanBoxes?.mode === "interned" ? number.booleanBoxes.globals[1] : undefined;
  const sourceObjects = reserveNativeSourceObjectResources(tx, key, features, {
    intrinsicSelectors: new Set(pack.requirements.description.intrinsicSelectors),
    symbols: values.symbols,
    realmSymbols,
    values: number.values,
    layouts,
    storage,
    descriptors,
    kernel,
    flatten: number.flatten,
    scanner: number.scanner,
    errors: pack.substrate.errors,
    bigints: values.bigints,
    ...(wrappers ? { wrappers } : {}),
    ...(arrays ? { arrays } : {}),
    ...(indexKeys ? { indexKeys } : {}),
    ...(date ? { date } : {}),
    ...(buffers ? { buffers } : {}),
    ...(unheld ? { unheld } : {}),
    ...(regexp ? { regexp } : {}),
    ...(regexpMatch ? { regexpMatch } : {}),
    ...(regexpShared ? { regexpShared } : {}),
    ...(number.dynamicValues?.toBoolean ? { toBoolean: number.dynamicValues.toBoolean } : {}),
    ...(falseBoolean ? { falseBoolean } : {}),
    ...(number.booleanBoxes ? { boxBoolean: number.booleanBoxes.boxBoolean } : {}),
    ...(sourceBag ? { sourceBag } : {}),
    ...(asciiMethodBag ? { asciiMethodBag } : {}),
    ...(collections ? { collections } : {}),
    ...(generators ? { generators } : {}),
    ...(iterators ? { iterators } : {}),
    ...(proxies ? { proxies } : {}),
    ...(promises ? { promises } : {}),
    ...(disposables ? { disposables } : {}),
    ...(sumPrecise ? { sumPrecise } : {}),
    ...(joinStack ? { joinStack } : {}),
  });
  return { ...values, ...objects, ...regexps, ...families, ...model, kernel, kernelDependencies, sourceObjects };
}
/**
 * Consumer retains genuine source binding/lowering authority; no callback can attest its completion. The kernel
 * throws under `exception`, the program's one tag, so a source `catch` catches a realm error.
 */
export function reserveNativeRealmKernel(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  exception: TagReservation | TagImportReservation | undefined,
  sourceTypes?: NativeSourceClosureTypes,
  invocation?: NativeInvocationReservations,
) {
  const owner = current(tx, pack);
  if (tx.state !== "reserving" || owner.phase !== "foundation") fail("invalid or duplicate kernel reservation phase");
  if (!exception) fail("kernel requires the program's exception tag");
  if (pack.requirements.source) {
    if (!sourceTypes) fail("missing actual source type issuer");
    requireNativeSourceClosureTypes(tx, sourceTypes, pack.requirements.source, pack.requests, sharedCarriers(owner));
    if (!sourceTypes.closures || !sourceTypes.closurePlan) fail("realm needs its source wrapper population");
    owner.population = Object.freeze({
      sourceTypes,
      closures: sourceTypes.closures,
      closurePlan: sourceTypes.closurePlan,
    });
  } else if (sourceTypes !== undefined) fail("unexpected source owner for no-source realm");
  owner.phase = "reserving-kernel";
  try {
    const accessorCalls = invocation && nativeInvocationAccessorCalls(tx, invocation);
    owner.kernel = reserveKernelResources(tx, pack, owner, exception, accessorCalls);
    owner.phase = "reserved";
    return owner.kernel.kernel;
  } catch (error) {
    owner.phase = "failed";
    throw error;
  }
}
/** Enumerate real owners once. Borrowed strings, booleans and source bodies stay with their producers. */
export function nativeRealmReservationInventory(tx: PhysicalModuleReservations, pack: NativeRealmReservations) {
  const owner = current(tx, pack),
    k = owner.kernel,
    population = owner.population;
  if (!k || !population) fail("incomplete realm reservation phase");
  const substrate = nativeInvocationSubstrateReservationInventory(tx, pack.substrate);
  const bigints = nativeBigIntReservationInventory(tx, k.bigints, k.bigintPlan);
  const symbols = nativeSymbolCarrierReservationInventory(tx, k.symbols);
  const kernel = nativeBuiltinFunctionReservationInventory(tx, k.kernel);
  const indexKeys = k.indexKeys && nativeIndexKeyInventory(k.indexKeys);
  const buffers = k.buffers && nativeRealmBufferInventory(k.buffers);
  const functions: FunctionReservation[] = [
    ...substrate.functions,
    nativeStringEqualityReservationInventory(tx, k.equality).equals,
    ...(k.ownsBooleans ? [k.booleans.isBoolean, k.booleans.unboxBoolean] : []),
    ...bigints.functions,
    ...symbols.resources.flatMap((row) => (row.reservation.kind === "function" ? [row.reservation] : [])),
    ...nativeObjectLookupReservationInventory(tx, k.lookup).functions,
    ...nativeObjectStorageReservationInventory(tx, k.storage).functions,
    ...nativeObjectSameValueReservationInventory(tx, k.sameValue, k.sameValueDependencies).functions,
    ...nativeObjectDescriptorReservationInventory(tx, k.descriptors, k.descriptorDependencies).functions,
    ...kernel.functions,
    ...nativeSourceObjectReservationInventory(tx, k.sourceObjects),
    ...(k.wrappers ? nativeRealmWrapperInventory(tx, k.wrappers).functions : []),
    ...(k.arrays ? nativeRealmArrayInventory(k.arrays) : []),
    ...(indexKeys?.functions ?? []),
    ...(k.regexp ? [k.regexp.wrap, k.regexp.create, k.regexp.isRegExp] : []),
    ...(k.regexp?.construct ? [k.regexp.construct] : []),
    ...(k.regexpMatch?.functions ?? []),
    ...(k.regexpShared ? [k.regexpShared.shared] : []),
    ...(k.regexpCompiler?.functions ?? []),
    ...(k.regexpAccessors?.functions ?? []),
    ...(k.collections?.functions ?? []),
    ...(k.generators?.functions ?? []),
    ...(k.disposables?.functions ?? []),
    ...(buffers?.functions ?? []),
    ...k.realmSymbols.functions,
    ...(k.species?.functions ?? []),
    ...(k.iteratorAccessors?.functions ?? []),
    ...(k.sumPrecise?.functions ?? []),
    ...(k.joinStack?.functions ?? []),
  ];
  const types: TypeReservation[] = [
    ...substrate.types,
    ...bigints.types,
    ...(!population.sourceTypes
      ? nativeClosureReservationInventory(tx, population.closures, population.closurePlan).filter(
          (row): row is TypeReservation => row.kind === "type",
        )
      : []),
    ...symbols.resources.flatMap((row) => (row.reservation.kind === "type" ? [row.reservation] : [])),
    ...nativeObjectLayoutReservationInventory(tx, k.layouts, k.layoutPlan),
    ...(k.wrappers ? nativeRealmWrapperInventory(tx, k.wrappers).types : []),
    ...kernel.types,
    ...nativeSourceObjectTypes(tx, k.sourceObjects),
    ...(k.arrays ? [k.arrays.dense.type] : []),
    ...(k.date ? [k.date] : []),
    ...(k.collections?.types ?? []),
    ...(k.generators ? [k.generators.carrier] : []),
    ...(k.iterators ? [k.iterators] : []),
    ...(k.proxies ? [k.proxies] : []),
    ...(k.promises ? [k.promises.carrier] : []),
    ...(k.disposables ? [k.disposables.carrier, k.disposables.capability] : []),
    ...(k.regexp ? [k.regexp.carrier] : []),
    ...(indexKeys?.types ?? []),
    ...(k.regexpMatch?.types ?? []),
    ...(k.regexpShared ? [k.regexpShared.array] : []),
    ...(k.regexpCompiler?.types ?? []),
    ...(k.sourceBag ? [k.sourceBag] : []),
    ...(k.sumPrecise?.types ?? []),
    ...(k.joinStack?.types ?? []),
    ...(k.asciiMethodBag ? [k.asciiMethodBag] : []),
    ...(k.derivedConstructorBag ? [k.derivedConstructorBag] : []),
    ...(buffers?.types ?? []),
  ];
  const globals: GlobalReservation[] = [
    ...symbols.resources.flatMap((row) => (row.reservation.kind === "global" ? [row.reservation] : [])),
    ...k.realmSymbols.globals,
    ...kernel.globals,
    ...nativeSourceObjectGlobals(tx, k.sourceObjects),
    ...(indexKeys?.globals ?? []),
    ...(k.arrays ? [k.arrays.dense.checkedKeys] : []),
    ...(k.regexpMatch?.globals ?? []),
    ...(k.regexpShared ? [k.regexpShared.made] : []),
    ...(k.promises?.globals ?? []),
    ...(k.collections?.globals ?? []),
    ...(k.joinStack?.globals ?? []),
    ...(buffers?.globals ?? []),
  ];
  requireNativeBooleanReservations(
    tx,
    k.booleans,
    pack.strings.number!.values,
    owner.input.valueRequirements!,
    pack.strings.number!.dependencies,
  );
  if (new Set(functions).size !== functions.length) fail("duplicate native function ownership");
  const inventory = Object.freeze({
    functions: Object.freeze(functions),
    types: Object.freeze(types),
    globals: Object.freeze(globals),
    ...population,
    arrayCheckedKeys: k.arrays?.dense.checkedKeys,
    generators: k.generators,
    proxies: k.proxies,
    kernel: k.kernel,
    ordinaryObject: k.layouts.object,
    bigints: k.bigints,
    sourceObjects: k.sourceObjects.served,
    completionScope: pack.completionScope,
    unavailable: pack.requirements.description.unavailable,
  });
  if (owner.phase === "reserved") owner.inventory = inventory;
  return inventory;
}
/**
 * The realm's RegExp resources: (#7699) the run-time pattern compiler where the program constructs a RegExp, the
 * object and its construction, then the VM's `test` / `exec`. Each throws the realm error it raises through one helper.
 */
function fillRealmRegExp(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  k: NonNullable<Owner["kernel"]>,
  regexp: NonNullable<NonNullable<Owner["kernel"]>["regexp"]>,
): void {
  const prototype = k.kernel.objects.find(({ id }) => id === REGEXP_PROTOTYPE_ID);
  if (!prototype) fail("missing RegExp prototype");
  const kernel = nativeBuiltinFunctionOperands(tx, k.kernel);
  const realmThrow = (name: RaisedErrorName, message: string): NeutralInstr[] => {
    const error = pack.substrate.errors.raised[name];
    if (!error) fail(`missing RegExp ${name}`);
    return builtinThrow(kernel, error.handle, kernel.text(message));
  };
  const throwSyntax = () => realmThrow("SyntaxError", "Invalid regular expression");
  k.regexpCompiler?.fill({ exceptionTag: kernel.exceptionTag, throwSyntax });
  regexp.fill({
    construction: { throwSyntax },
    prototype: prototype.global,
    initialize: k.kernel.functions.initialize,
    lastIndexKey: [...nativeStringLiteralInstrs(tx, pack.strings.strings, "lastIndex"), { op: "value.from_object" }],
    boxNumber: pack.strings.number!.values.functions.boxNumber,
  });
  k.regexpShared?.fill();
  k.regexpMatch?.fill({
    kernel,
    ...(k.arrays ? { arrays: k.arrays } : {}),
    stepCapThrow: realmThrow("RangeError", "RegExp exceeded the native step budget"),
    indices: buildsMatchIndices(pack.requirements),
  });
}
export function fillNativeRealmResources(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  lowerLibrary: LowerLibraryFunction,
  numberToString?: FunctionReservation,
): ReadonlyMap<number, readonly NeutralInstr[]> {
  const owner = current(tx, pack),
    k = owner.kernel;
  if (tx.state !== "filling" || owner.phase !== "reserved" || !k) fail("invalid or duplicate canonical realm fill");
  requireCompletedNativeStringValues(tx, pack.strings);
  owner.phase = "filling";
  try {
    fillNativeInvocationSubstrateResources(tx, pack.substrate);
    fillNativeStringEqualityResources(tx, k.equality);
    if (k.ownsBooleans) fillNativeBooleanResources(tx, k.booleans);
    fillNativeBigIntResources(tx, k.bigints);
    fillNativeSymbolCarrierResources(tx, k.symbols);
    fillNativeObjectLookupResources(tx, k.lookup);
    fillNativeObjectStorageResources(tx, k.storage);
    if (k.wrappers) fillNativeRealmWrappers(tx, k.wrappers);
    fillNativeObjectSameValueResources(tx, k.sameValue, {
      ordinary: k.layouts.object,
      closure: k.descriptorDependencies.closures.root,
    });
    fillNativeObjectDescriptorResources(tx, k.descriptors, k.kernel.exception);
    fillNativeBuiltinFunctionResources(tx, k.kernel);
    if (k.arrays)
      fillNativeRealmArrays(tx, k.arrays, {
        isCallable: realmCallableTest(k.sourceObjects.served, k.kernel),
        kernel: k.kernel,
        values: pack.strings.number!.values,
        defineAccessorBody: nativeObjectDescriptorReservationInventory(tx, k.descriptors, k.descriptorDependencies)
          .functions[1]!,
      });
    if (k.indexKeys) fillNativeIndexKeys(tx, k.indexKeys, k.kernel);
    if (k.buffers)
      fillNativeRealmBuffers(tx, k.buffers, k.kernel, {
        arrays: k.arrays,
        bigints: k.bigints,
        flatten: pack.strings.number!.flatten,
        storage: k.storage,
        values: pack.strings.number!.values,
      });
    if (k.regexp) fillRealmRegExp(tx, pack, k, k.regexp);
    const toBoolean = pack.strings.number?.dynamicValues?.toBoolean;
    k.regexpAccessors?.fill(nativeBuiltinFunctionOperands(tx, k.kernel), {
      get: k.kernel.functions.get.handle,
      ...(toBoolean ? { toBoolean: toBoolean.handle } : {}),
      boxedBoolean: pack.strings.number!.values.types.boxedBoolean,
      layout: pack.strings.number!.flatten.stringPack.layout,
      ...(k.regexp ? { regexp: k.regexp } : {}),
      ...(k.proxies ? { proxies: k.proxies } : {}),
    });
    const kernelOperands = nativeBuiltinFunctionOperands(tx, k.kernel);
    k.collections?.fill(kernelOperands, {
      objectTypeIdx: kernelOperands.objectTypeIdx,
      closureRootTypeIdx: kernelOperands.rootTypeIdx,
      ...proxyOperand(tx, k),
      ...pack.strings.number!.flatten.stringPack.layout,
      flatten: pack.strings.number!.flatten.flatten.handle,
      symbolTypeIdx: k.symbols.types.symbol.typeIndex,
      bigintTypeIdx: k.bigints.type.typeIndex,
      isNumber: pack.strings.number!.values.functions.isNumber.handle,
      unboxNumber: pack.strings.number!.values.functions.unboxNumber.handle,
    });
    k.generators?.fill(k.kernel, k.layouts, k);
    k.promises?.fill();
    k.disposables?.fill(nativeBuiltinFunctionOperands(tx, k.kernel), pack.strings.number!.values.types.boxedBoolean);
    k.realmSymbols.fill(nativeBuiltinFunctionOperands(tx, k.kernel), {
      anyStringTypeIdx: pack.strings.number!.flatten.stringPack.layout.anyStrTypeIdx,
      wrapper: k.wrappers && realmWrapperKinds(tx, k.wrappers).find(({ kind }) => kind === "Symbol"),
    });
    k.species?.fill();
    k.iteratorAccessors?.fill(k.kernel);
    k.sumPrecise?.fill();
    k.joinStack?.fill();
    const realmValues = fillNativeSourceObjectResources(tx, k.sourceObjects, lowerLibrary, numberToString);
    owner.phase = "complete";
    return realmValues;
  } catch (error) {
    owner.phase = "failed";
    throw error;
  }
}
/** This certifies bootstrap resources only. The consumer separately authenticates its real source bodies. */
export function requireCompletedNativeRealmBootstrap(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
): NativeRealmReservations {
  const owner = current(tx, pack);
  if (owner.phase !== "complete" || !owner.kernel) fail("incomplete realm bootstrap");
  requireCompletedNativeStringValues(tx, pack.strings);
  requireCompletedNativeInvocationSubstrate(tx, pack.substrate, {
    vectors: owner.vectors,
    vectorPlan: owner.vectorPlan,
    strings: pack.strings.strings,
  });
  requireCompletedNativeBuiltinFunctionKernel(tx, owner.kernel.kernel, owner.kernel.kernelDependencies);
  requireCompletedNativeSourceObjects(tx, owner.kernel.sourceObjects);
  return pack;
}
// Counting lowered Set instructions overstates the opportunity because each source
// write can have several dispatch arms. Use distinct keys from the existing IR analysis.
// A large prototype populated with computed keys alone deliberately stays generic.
function hasLayoutOpportunity(realm: NativeRealmRequirements): boolean {
  const keys = new Set<string>();
  for (const { feature, constantKey } of realm.access.uses) {
    if (feature === "js.object.set" && constantKey !== undefined && keys.add(constantKey).size >= MIN_PROTOTYPE_SIZE)
      return true;
  }
  return false;
}

/** (#7354 O1) The completed slots of the realm's resources, as the presentation's census joins them. */
export interface EmittedNativeRealmSlots {
  readonly inspection?: readonly { readonly name: string; readonly index: number }[];
  readonly numericCarriers?: NativeNumberSlots;
  readonly receiverLayout?: NativeReceiverSlots;
  readonly builtinSingletons?: BuiltinSingletonReadSlots;
  readonly globalVariables?: GlobalVariableSlots;
  /** Each realm function's slot index and reservation key: the support receipt it must have. */
  readonly functions: readonly { readonly index: number; readonly key: string }[];
  readonly types: ReadonlySet<number>;
  readonly globals: ReadonlySet<number>;
  /** The function serving each `js.object.*` contract the program calls: its slot and the key its call rows bind. */
  readonly sourceObjects: readonly {
    readonly feature: NativeSourceObjectFeature;
    readonly key: string;
    readonly index: number;
  }[];
}
/**
 * Certify the bootstrap, then answer the slots of the tokens the reserved realm enumerated in one index batch
 * (a second enumeration would re-run every pack's ownership checks the certification just ran). (#7354 Fa) With
 * source closures, the slots also hold the closure types the realm borrows and the closure invocation population,
 * and (#7354 L0c) the cell types of mutable captures. Direct argument counters may own invocation slots alone.
 */
export function requireCompletedNativeRuntimeSlots(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations | undefined,
  invocation: NativeInvocationReservations | undefined,
): EmittedNativeRealmSlots | undefined {
  if (!pack && !invocation) return undefined;
  if (invocation) requireCompletedNativeInvocation(tx, invocation);
  if (pack) requireCompletedNativeRealmBootstrap(tx, pack);
  const inventory = pack && owners.get(pack)!.inventory;
  if (pack && !inventory) fail("realm inventory was never enumerated");
  const sourceObjects = inventory?.sourceObjects ?? [];
  const sourceTypes = inventory?.sourceTypes;
  const functions = [...(inventory?.functions ?? []), ...(invocation ? nativeInvocationFunctions(tx, invocation) : [])];
  const types = [
    ...(inventory?.types ?? (invocation ? nativeInvocationTypes(tx, invocation) : [])),
    ...(sourceTypes
      ? [
          ...sourceTypes.shapes.map((shape) => shape.type),
          ...nativeSourceRefCellTypes(tx, sourceTypes),
          ...(sourceTypes.closures && sourceTypes.closurePlan
            ? nativeClosureReservationInventory(tx, sourceTypes.closures, sourceTypes.closurePlan).filter(
                (row): row is TypeReservation => row.kind === "type",
              )
            : []),
        ]
      : []),
  ];
  const globals = [...(inventory?.globals ?? []), ...(invocation ? Object.values(invocation.globals) : [])];
  const indices = tx.physicalIndices([...functions, ...types, ...globals, ...sourceObjects.map((row) => row.token)]);
  let next = 0;
  const take = (count: number) => indices.slice(next, (next += count));
  const functionIndices = take(functions.length);
  const k = pack && owners.get(pack)?.kernel;
  const descriptorBodies =
    k && nativeObjectDescriptorReservationInventory(tx, k.descriptors, k.descriptorDependencies).functions;
  const number = pack?.strings.number;
  const values = number?.values;
  const intrinsicIndices = (names: ReadonlySet<string>) =>
    sourceObjects.filter(({ feature }) => names.has(feature)).map(({ token }) => tx.physicalIndex(token));
  const intrinsicIndex = (name: NativeSourceObjectFeature): number | undefined => intrinsicIndices(new Set([name]))[0];
  const create = intrinsicIndex("js.object.create-with-prototype");
  const fresh = intrinsicIndex(DISTINCT_RECORD_INITIALIZER);
  const set = intrinsicIndex("js.object.set");
  const constructible = intrinsicIndex("js.object.is-constructor");
  const dynamic = number?.dynamicValues;
  const construction =
    k && values && constructible !== undefined && dynamic?.isFunction && dynamic.isString && dynamic.isUndefined
      ? {
          constructible,
          closureLayout: intrinsicIndex("js.object.has-source-closure-layout"),
          isOrdinary: intrinsicIndex("js.object.is-ordinary-carrier"),
          isFunction: tx.physicalIndex(dynamic.isFunction),
          isUndefined: tx.physicalIndex(dynamic.isUndefined),
          primitive: new Set(
            tx.physicalIndices([dynamic.isString, values.functions.isNumber, k.booleans.isBoolean, k.bigints.isBigInt]),
          ),
        }
      : undefined;
  const initFunctions = intrinsicIndices(functionInitializers);
  const prototypeKey = pack?.strings.strings.literals.find((literal) => literal.text === "prototype");
  const records =
    create !== undefined && set !== undefined && values && initFunctions.length > 0 && prototypeKey?.kind === "global"
      ? {
          create,
          fresh,
          initFunctions,
          construction,
          closure: k &&
            sourceTypes?.closures && {
              root: sourceTypes.closures.root.typeIndex,
              match: tx.physicalIndex(k.kernel.functions.match),
              source: sourceClosureOrdinal(k.kernel),
            },
          prototypeKey: tx.physicalIndex(prototypeKey.global),
          copy: intrinsicIndex("js.object.try-copy-own-data"),
          copyFour: intrinsicIndex("js.object.try-copy-four-own-data"),
          replace: intrinsicIndex("js.object.try-replace-data-pair"),
          fieldRead: intrinsicIndex("js.object.try-element-field-read"),
          set,
          define: intrinsicIndex("js.object.define-element-data"),
          undefinedGlobal: tx.physicalIndex(values.globals.undefined),
        }
      : undefined;
  const methods = pack && hasLayoutOpportunity(pack.requirements);
  const cursors = intrinsicIndices(cursorFeatures);
  const hintedLookups = intrinsicIndices(hintedLookupFeatures);
  const receiver = invocation?.receiver;
  const usesLayout =
    (receiver && (methods || records || cursors.length > 0)) ||
    hintedLookups.length > 0 ||
    intrinsicIndices(arrayMethodFeatures).length > 0;
  const sourceCallProbe = intrinsicIndex("js.object.try-read-function-prototype-data");
  // (#8327) A program calls the functions with a text, where it has any.
  const sourceTextInit = intrinsicIndex("js.object.init-source-function");
  const sourceInitFunction = sourceTextInit ?? intrinsicIndex("js.object.init-function");
  const callKey =
    pack &&
    sourceCallProbe !== undefined &&
    sourceInitFunction !== undefined &&
    pack.requirements.description.intrinsics.includes("%Function.prototype.call%")
      ? nativeStringLiteralInstrs(tx, pack.strings.strings, "call")[0]
      : undefined;
  const arrayPrototype = k?.arrays && k.kernel.objects.find(({ id }) => id === "%Array.prototype%");
  const accessor = methods && invocation && nativeInvocationAccessorCalls(tx, invocation);
  const predicates = [
    number?.dynamicValues?.isUndefined,
    number?.dynamicValues?.isString,
    k?.booleans.isBoolean,
  ].filter((p): p is FunctionReservation => p !== undefined);
  return Object.freeze({
    ...(k && {
      builtinSingletons: {
        state: tx.physicalIndex(k.kernel.globals.state),
        initialize: tx.physicalIndex(k.kernel.functions.initialize),
        getters: new Map(
          k.kernel.entries.map(({ getter, singleton }) => [tx.physicalIndex(getter), tx.physicalIndex(singleton)]),
        ),
      },
    }),
    ...(pack &&
      k &&
      usesLayout && {
        receiverLayout: {
          records: receiver ? records : undefined,
          recordsOnly: !receiver || !methods,
          ...(hintedLookups.length > 0 && { hintedLookups }),
          ...(receiver &&
            cursors.length > 0 && {
              cursor: {
                functions: cursors,
                wordDispatch: intrinsicIndex("js.object.try-ascii-token-region"),
                arrayScan: intrinsicIndex("js.object.try-array-backward-mask-scan"),
                scopeGuard: intrinsicIndex("js.object.try-scope-scan-guard"),
                scopeField: intrinsicIndex("js.object.try-element-field-read"),
                scopeNameEqual: number?.dynamicValues?.strictEq && tx.physicalIndex(number.dynamicValues.strictEq),
                sliceAdvance: intrinsicIndex("js.object.try-cursor-slice-advance"),
                wordEntry: intrinsicIndex("js.object.try-ascii-word-entry"),
                methodBag: k.asciiMethodBag?.typeIndex,
                firstSlot: firstSlot(k.layouts.object),
                initAscii: intrinsicIndex("js.object.init-ascii-method"),
                initFunctions,
                sameValue: tx.physicalIndex(k.sameValue.sameValue),
              },
            }),
          ...(values &&
            number?.dynamicValues?.toBoolean && {
              fieldTest: {
                truth: tx.physicalIndex(number.dynamicValues.toBoolean),
                boolean: values.types.boxedBoolean.typeIndex,
                undefinedTest: number.dynamicValues.isUndefined && tx.physicalIndex(number.dynamicValues.isUndefined),
                isNumber: tx.physicalIndex(values.functions.isNumber),
                ...(number.booleanBoxes?.mode === "interned" && {
                  falseGlobal: tx.physicalIndex(number.booleanBoxes.globals[1]),
                }),
              },
            }),
          ...(accessor && {
            getter: {
              call: tx.physicalIndex(accessor.get),
              match: tx.physicalIndex(k.kernel.functions.match),
              source: sourceClosureOrdinal(k.kernel),
            },
          }),
          receiver: receiver && tx.physicalIndex(receiver),
          createWithPrototype: tx.physicalIndex(k.storage.createWithPrototype),
          findOwn: tx.physicalIndex(k.lookup.findOwn),
          state: tx.physicalIndex(k.kernel.globals.state),
          initialize: tx.physicalIndex(k.kernel.functions.initialize),
          object: k.layouts.object.typeIndex,
          propMap: k.layouts.propMap.typeIndex,
          propEntry: k.layouts.propEntry.typeIndex,
          hashedString: pack.strings.strings.layout.hashedStrTypeIdx,
          stringWrapper: k.wrappers?.layouts.types.String.typeIndex,
          insert: tx.physicalIndex(k.storage.insert),
          grow: tx.physicalIndex(k.storage.grow),
          ...(arrayPrototype && { arrayPrototype: tx.physicalIndex(arrayPrototype.global) }),
          ...(sourceCallProbe !== undefined &&
            sourceInitFunction !== undefined &&
            callKey?.op === "global.get" && {
              sourceCallProbe: {
                probe: sourceCallProbe,
                initFunction: sourceInitFunction,
                ...(sourceTextInit !== undefined && { sourceBag: k.sourceBag!.typeIndex }),
                createNull: tx.physicalIndex(k.storage.createNull),
                callKey: callKey.index,
              },
            }),
          ...(descriptorBodies?.[0] &&
            descriptorBodies[1] && {
              descriptorWriters: {
                data: tx.physicalIndex(descriptorBodies[0]),
                accessor: tx.physicalIndex(descriptorBodies[1]),
                delete: tx.physicalIndex(k.kernel.functions.deleteOwn),
              },
            }),
          initializers: intrinsicIndices(recordInitializers),
        },
      }),
    globalVariables: k && globalVariableSlots(tx, pack, k, intrinsicIndex),
    ...(values && {
      numericCarriers: {
        ...(k &&
          number?.dynamicValues?.strictEq && {
            methodIdentity: {
              strictEq: tx.physicalIndex(number.dynamicValues.strictEq),
              getters: new Set(tx.physicalIndices(k.kernel.entries.map(({ getter }) => getter))),
            },
          }),
        i31Difference: number?.dynamicValues?.i31Difference && tx.physicalIndex(number.dynamicValues.i31Difference),
        isNumber: tx.physicalIndex(values.functions.isNumber),
        boxNumber: tx.physicalIndex(values.functions.boxNumber),
        unboxNumber: tx.physicalIndex(values.functions.unboxNumber),
        boxedNumber: values.types.boxedNumber.typeIndex,
        primitiveTests: tx.physicalIndices(predicates),
      },
    }),
    functions: Object.freeze(
      functions.map((token, i) => Object.freeze({ index: functionIndices[i]!, key: token.key })),
    ),
    types: new Set(take(types.length)),
    globals: new Set(take(globals.length)),
    sourceObjects: Object.freeze(
      take(sourceObjects.length).map((index, i) =>
        Object.freeze({ feature: sourceObjects[i]!.feature, key: sourceObjects[i]!.key, index }),
      ),
    ),
  });
}
