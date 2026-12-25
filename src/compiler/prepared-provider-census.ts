// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The runtime side of the Prepared presentation: the one place its runtime policy is chosen, and the census that
 * authenticates the completed runtime population against the selected providers and the accepted physical plan
 * (the presentation's `checkResourceDemand` asks it). Every support function, and every native-setup slot, must
 * join an authenticated row; anything that joins nothing refuses.
 */

import { isProjected } from "../backend/wasmgc/program/native-value-selection.js";
import { rowsByKey } from "../shared/contracts/rows-by-key.js";
import type {
  EmittedPreparedIrProgram,
  PreparedIrBackendOptions,
  PreparedIrProgram,
} from "../ir/prepared-program/program.js";
import {
  emittedNativeRealmSlots,
  emittedPhysicalSetupPlan,
  emittedProgramBindingIndex,
  emittedSupportFunctionReceipts,
} from "../ir/prepared-program/program-consumer.js";
import type { EmittedNativeRealmSlots } from "../backend/wasmgc/program/native-realm.js";
import {
  nativeRole,
  type NativeStringValueAbiBinding,
  type PhysicalNativeNumberFormatSetup,
  type PhysicalNativeStringSetup,
} from "../ir/prepared-program/program-physical-plan.js";
import {
  formatterSetupJoins,
  formatterJoins,
  formatterKernelScratch,
  formatterScratchBinding,
  isFormatterScratch,
} from "./prepared-formatter-census.js";
import { preparedIrRuntimeAbiAnchor } from "../ir/program-runtime-abi.js";
import { createIrBindingId } from "../shared/contracts/identity-values.js";
import { canonicalProvider, isDeeplyFrozenPreparedIrValue, preparedIrDataMismatch } from "../ir/program/data.js";
import type { PreparedIrProgramRuntimeProjection } from "../ir/program/prepared-contracts.js";
import { collectNativeStringValueDemands, ownsNativeStrings } from "../ir/program/native-string-value-demands.js";
import { irNativeStringDemands, irStringConcatManyDemand } from "../ir/program/runtime-demands.js";
import type { IrFunction } from "../ir/core/nodes.js";
import type { IrType } from "../ir/core/types.js";
import type { RuntimeFeature } from "../ir/runtime/contracts/manifest.js";
import {
  NATIVE_STDOUT_APPEND_FEATURE,
  STRING_CONCAT_MANY_RUNTIME_FEATURES,
  STRING_CONCAT_RUNTIME_FEATURES,
  STRING_CONST_RUNTIME_FEATURES,
  STRING_EQ_RUNTIME_FEATURES,
  STRING_LEN_RUNTIME_FEATURES,
  type RuntimeProviderDefinition,
} from "../ir/runtime/contracts/manifest.js";
import { RUNTIME_PROVIDERS } from "../ir/runtime/manifest.js";
import { selectNativeLiteralDemand } from "../backend/wasmgc/program/native-string-values.js";
import type { NativeStringLiteralSelection } from "../runtime/wasmgc/values/string-literal-bodies.js";
import { irCallableBindingKey } from "../ir/core/callable-bindings.js";
import { irVectorCallableDeclaration } from "../ir/runtime/vector-callables.js";
import { f64LeafClosure, f64LeafSymbol } from "../ir/prepared-program/f64-leaf-callables.js";
import { preparedIrRuntimeCallableBindingId } from "../ir/program-runtime-abi.js";
import type { ValType } from "../ir/types.js";
import type { StructTypeDef } from "../wasm/model/module-records.js";
import type { RuntimeManifestPolicy } from "../runtime/contracts/provider-policy.js";
import type {
  NativeDeclaredValType,
  NativeStringValueDeclaration,
} from "../runtime/wasmgc/values/native-resource-declaration-types.js";
import type { IrBindingId } from "../shared/contracts/ir-identity.js";
import { completedFunctionSlot } from "./prepared-physical-signature.js";
import { generatorFrameCensus } from "./prepared-generator-frame-census.js";
import { vectorCensus } from "./prepared-vector-census.js";
import { numberToStringIntegerBeforeScratch } from "../runtime/wasmgc/values/number-format-bodies.js";

/**
 * (#7354) The runtime policy a Prepared presentation selects. On standalone the number boundary is the
 * native value runtime (`__box_number` / `__unbox_number`), which the census below authenticates; every other
 * family and target keeps its default (unsupported). Each further native family the presentation admits is
 * chosen here, beside the census that authenticates it: (#7354 D1) the dynamic value also boxes booleans
 * (`__box_boolean`) and probes `undefined` (`__extern_is_undefined`) natively; its own `js.value.*` operations
 * have only a native arm and need no policy.
 */
export function preparedPresentationPolicy(
  backend: PreparedIrBackendOptions["backend"],
  target: PreparedIrBackendOptions["target"],
): RuntimeManifestPolicy {
  return target === "standalone"
    ? {
        backend,
        target,
        numberBoundary: { box: "native", unbox: "native" },
        booleanBoundary: { box: "native" },
        externIsUndefined: { probe: "native" },
        stringConst: { storage: "native" },
        stringEq: { eq: "native" },
        stringLen: { len: "native" },
        stringConcat: { concat: "native" },
        stringConcatMany: { batch: "native" },
      }
    : { backend, target };
}

/**
 * (#7354 Str2) The number formatter's physical policy, which the backend requires once the program formats a
 * number (the support batch exists only on standalone): the ordinary pipeline's reading, so both pipelines
 * fill the same `number_toString` body.
 */
export function preparedNumberFormatOptions(
  target: PreparedIrBackendOptions["target"],
): Pick<PreparedIrBackendOptions, "numberFormat"> {
  return target === "standalone"
    ? { numberFormat: { integerBeforeScratch: numberToStringIntegerBeforeScratch() } }
    : {};
}

/** A completed support function: the row's key and its slot's index name exactly one receipt, and the slot
 * carries the row's signature. */
interface SupportCallableRow {
  readonly bindingId: IrBindingId;
  readonly key: string;
  readonly params: readonly CompletedValType[];
  readonly results: readonly CompletedValType[];
}
/** A declared value type after resolution; a type key that names no native type slot stays unresolved, so it can
 * never equal a completed slot's type. */
type CompletedValType = ValType | NativeDeclaredValType;
/** Order-free equality of two populations of plain data. */
function samePopulation(left: readonly unknown[], right: readonly unknown[]): boolean {
  const sorted = (rows: readonly unknown[]) =>
    rows
      // A one-element array always serializes to a string, whatever the row is.
      .map((row) => [JSON.stringify([row]), row] as const)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, row]) => row);
  return preparedIrDataMismatch(sorted(left), sorted(right)) === undefined;
}
const runtimeCallable = (symbol: string) => ({ kind: "runtime-callable" as const, symbol });
/**
 * The one join of the support population, for f64 leaves, natives and (#7354 O1) the realm alike: every row's
 * completed slot carries its signature, and the rows' (slot index, key) pairs, with the realm's completed functions,
 * are exactly the receipts' — no receipt joins nothing, none joins twice, and no row lacks its receipt.
 */
function supportPopulationJoins(
  emission: EmittedPreparedIrProgram,
  rows: readonly SupportCallableRow[],
  realm: EmittedNativeRealmSlots | undefined,
): boolean {
  const joined: (readonly [number, string])[] = (realm?.functions ?? []).map((row) => [row.index, row.key]);
  for (const row of rows) {
    const slot = completedFunctionSlot(emission, row.bindingId);
    // A binding without a completed function slot has no signature, so it fails this comparison too.
    const signature = slot && [slot.params, slot.results];
    if (preparedIrDataMismatch([row.params, row.results], signature) !== undefined) return false;
    joined.push([slot!.index, row.key]);
  }
  const receipts = emittedSupportFunctionReceipts(emission).map((row) => [row.index, row.key] as const);
  return samePopulation(joined, receipts);
}
/**
 * (#7354 O1) The callables the program's `js.object.*` call rows answer: each row's completed slot and bound key are
 * exactly one realm function serving a contract (none twice, none missing), which answers that contract's callable.
 * (#8635) A realm that holds the whole runtime also serves contracts the program does not call.
 */
function sourceObjectCallables(
  program: PreparedIrProgram,
  emission: EmittedPreparedIrProgram,
  realm: EmittedNativeRealmSlots | undefined,
): ReturnType<typeof runtimeCallable>[] | undefined {
  const bound = (emittedPhysicalSetupPlan(emission).nativeSourceObjects?.bindings ?? []).map((row) => [
    completedFunctionSlot(emission, row.entry.id)?.index ?? null,
    row.resourceKey,
  ]);
  const called = new Set(bound.map(([, key]) => key));
  const served = (realm?.sourceObjects ?? []).filter(({ key }) => !program.wholeRuntime || called.has(key));
  if (
    !samePopulation(
      bound,
      served.map((row) => [row.index, row.key]),
    )
  )
    return undefined;
  return served.map((row) => runtimeCallable(row.feature));
}
const F64 = Object.freeze({ kind: "f64" as const });
/**
 * The selected leaf providers join the completed f64 leaves: each provider is its catalogue row, selects its own
 * leaf, and depends only on selected leaf providers; the completed leaves are exactly the ones those providers
 * select, with their callees, each under its leaf's binding. Answers the leaves' support rows, each with the
 * signature its leaf declares.
 */
function f64LeafRows(
  program: PreparedIrProgram,
  emission: EmittedPreparedIrProgram,
  providers: readonly RuntimeProviderDefinition[],
): readonly SupportCallableRow[] | undefined {
  const symbols = new Set(providers.map(f64LeafSymbol));
  const canonical = providers.every((provider) => canonicalProvider(RUNTIME_PROVIDERS, provider));
  const leaves = f64LeafClosure(symbols);
  const expected = leaves.map(({ ref }) => [
    preparedIrRuntimeCallableBindingId(program.inventory, ref),
    irCallableBindingKey(ref.binding),
  ]);
  const resources = emittedPhysicalSetupPlan(emission).f64Leaves.map(({ entry }) => [
    entry.id,
    entry.structuralReferenceKey,
  ]);
  if (!canonical || symbols.size !== providers.length || preparedIrDataMismatch(expected, resources) !== undefined)
    return undefined;
  return leaves.map(({ ref, arity }) => {
    const bindingId = preparedIrRuntimeCallableBindingId(program.inventory, ref);
    return {
      bindingId,
      key: irCallableBindingKey(ref.binding),
      params: Array.from({ length: arity }, () => F64),
      results: [F64],
    };
  });
}

/** A native-setup declaration, the binding the setup published for it, and the completed slot of its space. */
interface NativeSlot {
  readonly declaration: NativeStringValueDeclaration;
  readonly binding: NativeStringValueAbiBinding;
  readonly index: number;
}
/** The completed type and global slots of an authenticated native setup: the reference values it owns. */
export interface NativeSetupSlots {
  readonly types: ReadonlySet<number>;
  readonly globals: ReadonlySet<number>;
}
/** The binding domain each setup space is reserved in (`irSupportFuncRef`, `irSupportGlobalRef`, `irSourceTypeRef`). */
const SETUP_BINDING_DOMAINS = { function: "support", global: "global", type: "type" } as const;
/** An accepted native setup plan: the string setup, or (#7354 Str2-c) the formatter setup beside it. */
type NativeSetup = Pick<PhysicalNativeStringSetup, "bindings" | "formatterScratch"> & {
  readonly resources: { readonly declarations: readonly NativeStringValueDeclaration[] };
};
/**
 * Declarations and published bindings of the accepted native setup plan join one to one by key, and the completed
 * emission resolves each binding to a slot of its declaration's space. (#7354 Str) A binding the setup derives
 * itself (not a runtime or intrinsic callable's) is the one its declaration's space and role derive under the
 * runtime ABI anchor, so every role the census reads is the one the completed slot was reserved under. (#7354
 * Str2) A `canonical` setup (the formatter's) had every binding joined to its canonical declaration already
 * (`formatterSetupJoins`), which also covers its callables bound under canonical ids. A setup that carries the
 * formatter scratch binds the string data type twice (`formatterScratchBinding`).
 */
function nativeSlots(
  program: PreparedIrProgram,
  emission: EmittedPreparedIrProgram,
  setup: NativeSetup,
  canonical: boolean,
): NativeSlot[] | undefined {
  const { declarations } = setup.resources;
  const declared = rowsByKey(declarations, (row) => row.key);
  if (!setup.bindings.every((binding) => declared.get(binding.resourceKey)?.length === 1)) return undefined;
  const bound = rowsByKey(setup.bindings, (row) => row.resourceKey);
  const anchor = preparedIrRuntimeAbiAnchor(program.inventory).id;
  const slots: NativeSlot[] = [];
  for (const declaration of declarations) {
    const bindings = bound.get(declaration.key) ?? [];
    const owned = createIrBindingId({
      ownerId: anchor,
      domain: SETUP_BINDING_DOMAINS[declaration.space],
      role: nativeRole(declaration),
    });
    const scratch = setup.formatterScratch !== undefined && isFormatterScratch(program, declaration);
    const binding = scratch
      ? formatterScratchBinding(program, setup.formatterScratch, owned, bindings)
      : bindings.length === 1
        ? bindings[0]
        : undefined;
    const slot = binding && emittedProgramBindingIndex(emission, binding.entry.id);
    if (!binding || slot?.space !== declaration.space) return undefined;
    const callable = binding.reference.binding.kind === "runtime" || binding.reference.binding.kind === "intrinsic";
    if (!canonical && !scratch && !callable && binding.entry.id !== owned) return undefined;
    slots.push({ declaration, binding, index: slot.index });
  }
  return slots;
}
/** A declared value type, its resource type key resolved to the completed native type slot it names. */
function completedValType(slots: readonly NativeSlot[], value: NativeDeclaredValType): CompletedValType {
  if (!("typeKey" in value)) return value;
  const type = slots.find((row) => row.declaration.space === "type" && row.declaration.key === value.typeKey);
  if (!type) return value;
  return value.kind === "ref" ? { kind: "ref", typeIdx: type.index } : { kind: "ref_null", typeIdx: type.index };
}
/** A native global slot carries its declared type and mutability. */
function nativeGlobalMatches(emission: EmittedPreparedIrProgram, slots: readonly NativeSlot[], slot: NativeSlot) {
  const { declaration, index } = slot;
  if (declaration.space !== "global") return true;
  const global = emission.module.globals[index]!;
  const type = completedValType(slots, declaration.valueType);
  return global.mutable === declaration.mutable && preparedIrDataMismatch(type, global.type) === undefined;
}
/**
 * The features the native string setup implements: (#7354 Str) the string feature families a Prepared presentation
 * selects (`preparedPresentationPolicy`) and (#7709) its output, the stdout sink.
 */
const STRING_SETUP_FEATURES: ReadonlySet<string> = new Set([
  ...STRING_CONST_RUNTIME_FEATURES,
  ...STRING_EQ_RUNTIME_FEATURES,
  ...STRING_LEN_RUNTIME_FEATURES,
  ...STRING_CONCAT_RUNTIME_FEATURES,
  ...STRING_CONCAT_MANY_RUNTIME_FEATURES,
  NATIVE_STDOUT_APPEND_FEATURE,
]);
/**
 * The string and (#7709) stdout features the executable projection demands, by the manifest's own demand readers. (The
 * scan-to-feature table `demandFeatures` is private to `src/ir/program/runtime-manifest.ts`, whose bytes the #3518
 * validator relocation receipts pin; these rows copy its string rows, written with the family constants.)
 */
function demandedStringFeatures(functions: readonly IrFunction[]): RuntimeFeature[] {
  const { constant, eq, len, concat, concatMany, stdoutAppend } = irNativeStringDemands(functions);
  const demanded: [boolean, RuntimeFeature][] = [
    [constant.literal, STRING_CONST_RUNTIME_FEATURES[0]],
    [constant.utf16, STRING_CONST_RUNTIME_FEATURES[1]],
    [eq, STRING_EQ_RUNTIME_FEATURES[0]],
    [len, STRING_LEN_RUNTIME_FEATURES[0]],
    [concat.immutable, STRING_CONCAT_RUNTIME_FEATURES[0]],
    [concat.owned, STRING_CONCAT_RUNTIME_FEATURES[1]],
    [concatMany.arities.length > 0, STRING_CONCAT_MANY_RUNTIME_FEATURES[0]],
    [stdoutAppend, NATIVE_STDOUT_APPEND_FEATURE],
  ];
  return demanded.flatMap(([present, feature]) => (present ? [feature] : []));
}
/** The setup function that implements a string provider the IR reaches through its own instruction, by role. */
const STRING_PROVIDER_ROLES: Readonly<Record<string, readonly string[]>> = {
  "js.string.eq": ["string-equality", "equals"],
  "js.string.concat": ["output", "concat"],
  [NATIVE_STDOUT_APPEND_FEATURE]: ["output", "stdout-append"],
};

function ownDataValue(value: object, key: PropertyKey): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
}

/** Index only plain dense arrays of own strings. A length prefix keeps arbitrary literal keys distinct. */
function denseStringRoleKey(role: unknown): string | undefined {
  if (!Array.isArray(role) || Object.getPrototypeOf(role) !== Array.prototype) return undefined;
  const keys = Reflect.ownKeys(role);
  const length = ownDataValue(role, "length");
  if (length !== keys.length - 1 || keys[length] !== "length") return undefined;
  let encoded = "";
  for (let index = 0; index < length; index++) {
    const key = String(index);
    if (keys[index] !== key) return undefined;
    const part = ownDataValue(role, key);
    if (typeof part !== "string") return undefined;
    encoded += `${part.length}:${part}`;
  }
  return encoded;
}

function stringRoleLookup(slots: readonly NativeSlot[]): (role: readonly string[]) => readonly NativeSlot[] {
  const compareRole = (rows: readonly NativeSlot[], role: readonly string[]) =>
    rows.filter((slot) => preparedIrDataMismatch(slot.declaration.role, role) === undefined);
  const byRole = new Map<string, NativeSlot[]>();
  for (const slot of slots) {
    const declaration = slot.declaration;
    // Only data frozen bottom-up by its producer can be indexed across lookups; otherwise every lookup compares all
    // slots, which selects the same rows in the same order.
    if (!isDeeplyFrozenPreparedIrValue(declaration)) return (role) => compareRole(slots, role);
    const key = denseStringRoleKey(ownDataValue(declaration, "role"));
    if (key === undefined) return (role) => compareRole(slots, role);
    const matches = byRole.get(key);
    if (matches) matches.push(slot);
    else byRole.set(key, [slot]);
  }
  return (role) => {
    const key = denseStringRoleKey(role);
    return compareRole(key === undefined ? slots : (byRole.get(key) ?? []), role);
  };
}
/**
 * The literal storage joins the executable `string.const` occurrences one to one: each literal use is one of them
 * (none twice, none missing), its cache key is the one that occurrence's own value and encoding select, and that key
 * names exactly one literal global or materializer of the selected kind.
 */
function literalUsesJoin(
  projection: PreparedIrProgramRuntimeProjection,
  program: PreparedIrProgram,
  setup: PhysicalNativeStringSetup,
  roled: (role: readonly string[]) => readonly NativeSlot[],
  utf8Storage: boolean,
): boolean {
  const demands = collectNativeStringValueDemands(program, projection);
  const literals = new Map(
    demands.literals.flatMap((demand, index) =>
      demand.kind === "string.const" && isProjected(demands, demand.occurrence) ? [[index, demand] as const] : [],
    ),
  );
  const uses = setup.resources.literalUses;
  if (
    !samePopulation(
      uses.map((use) => use.demandIndex),
      [...literals.keys()],
    )
  )
    return false;
  return uses.every((use) => {
    // The planner selected every executable literal, so each has a selection here.
    const { selection } = selectNativeLiteralDemand(literals.get(use.demandIndex)!, utf8Storage) as {
      readonly selection: NativeStringLiteralSelection;
    };
    const kind = selection.kind === "global" ? "literal-global" : "literal-materializer";
    return selection.key === use.cacheKey && roled([kind, use.cacheKey]).length === 1;
  });
}
/**
 * (#7354 Str) The selected string providers join the executable occurrences that demand them, one provider per
 * demanded feature (no provider without an occurrence, none twice; the manifest's own demand table), and each joins
 * what implements it in the native setup:
 * - the literal storage: `literalUsesJoin`;
 * - the length field: exactly one string carrier type (the canonical provider names its field);
 * - a by-instruction callable: exactly one setup function of the provider's role, named by the provider's symbol;
 * - the joins of several strings: exactly one setup function per number of strings the calls join.
 * Every role read here is the one its completed slot was reserved under (`nativeSlots`); the only intrinsic-bound
 * setup function is such a callable.
 */
function stringProvidersJoin(
  projection: PreparedIrProgramRuntimeProjection,
  program: PreparedIrProgram,
  setup: PhysicalNativeStringSetup,
  slots: readonly NativeSlot[],
  providers: readonly RuntimeProviderDefinition[],
  utf8Storage: boolean,
): boolean {
  const demanded = demandedStringFeatures(projection.prepared.functions);
  if (
    !samePopulation(
      providers.map((row) => row.feature),
      demanded,
    )
  )
    return false;
  const roled = stringRoleLookup(slots);
  const rolesOf = (feature: string): readonly (readonly string[])[] => {
    if (feature === STRING_CONCAT_MANY_RUNTIME_FEATURES[0])
      return irStringConcatManyDemand(projection.prepared.functions).arities.map((arity) => [
        "output",
        "batch",
        String(arity),
      ]);
    const role = STRING_PROVIDER_ROLES[feature];
    return role ? [role] : [];
  };
  const ownersOf = (feature: string) => rolesOf(feature).flatMap(roled);
  const owners = providers.flatMap(({ feature }) => ownersOf(feature));
  if (!slots.every((slot) => slot.binding.reference.binding.kind !== "intrinsic" || owners.includes(slot)))
    return false;
  return providers.every(({ feature, implementation }) => {
    if (implementation.kind === "native-global") return literalUsesJoin(projection, program, setup, roled, utf8Storage);
    if (implementation.kind === "carrier-field") return roled(["string-type", "any"]).length === 1;
    // The remaining canonical string providers are callables: one, or one per number of joined strings.
    const named = ownersOf(feature).map(({ declaration }) =>
      runtimeCallable(declaration.space === "function" ? declaration.name : ""),
    );
    return samePopulation(
      named,
      implementation.kind === "runtime-callable-family"
        ? rolesOf(feature).map(([, , arity]) => runtimeCallable(implementation.symbolPrefix + arity))
        : [implementation],
    );
  });
}
/**
 * The native setup's support rows: every function it declares, with its declared signature. The runtime-bound ones
 * (named by their runtime symbol), with the realm's callables (`sourceObjectCallables`), are exactly the selected
 * native callable providers' symbols, the string providers join their occurrences (`stringProvidersJoin`), and every
 * other function is a dependency the setup plan declares.
 */
function nativeRows(
  projection: PreparedIrProgramRuntimeProjection,
  program: PreparedIrProgram,
  emission: EmittedPreparedIrProgram,
  setup: PhysicalNativeStringSetup,
  formatter: PhysicalNativeNumberFormatSetup | undefined,
  providers: readonly RuntimeProviderDefinition[],
  realmCallables: readonly ReturnType<typeof runtimeCallable>[],
  backend: PreparedIrBackendOptions,
):
  | {
      readonly rows: readonly SupportCallableRow[];
      readonly slots: NativeSetupSlots;
    }
  | undefined {
  const owned = nativeSlots(program, emission, setup, false);
  const joined = formatter && formatterSetupJoins(program, formatter, setup.resources, backend.numberFormat);
  const formatted = !formatter ? [] : joined ? nativeSlots(program, emission, formatter, true) : undefined;
  const slots = owned && formatted && [...owned, ...formatted];
  // (#7354 Str2-c) One declaration per completed slot, across both setups: no row is a second name for another's.
  if (
    !slots ||
    new Set(slots.map((slot) => `${slot.declaration.space}:${slot.index}`)).size !== slots.length ||
    !slots.every((slot) => nativeGlobalMatches(emission, slots, slot))
  )
    return undefined;
  const strings = providers.filter((row) => STRING_SETUP_FEATURES.has(row.feature));
  const callables = providers.filter((row) => !strings.includes(row) && row.implementation.kind === "runtime-callable");
  const formatterCallables = formatterJoins(program, emission, formatted!);
  const answered: RuntimeProviderDefinition["implementation"][] = [...realmCallables, ...(formatterCallables ?? [])];
  const rows: SupportCallableRow[] = [];
  for (const { declaration, binding } of slots) {
    if (declaration.space !== "function") continue;
    const reference = binding.reference;
    if (reference.kind === "func" && reference.binding.kind === "runtime") {
      if (declaration.name !== reference.binding.symbol) return undefined;
      answered.push(runtimeCallable(reference.binding.symbol));
    }
    rows.push({
      bindingId: binding.entry.id,
      key: declaration.key,
      params: declaration.signature.params.map((value) => completedValType(slots, value)),
      results: declaration.signature.results.map((value) => completedValType(slots, value)),
    });
  }
  if (
    !formatterCallables ||
    !providers.every((row) => canonicalProvider(RUNTIME_PROVIDERS, row)) ||
    !samePopulation(
      answered,
      callables.map((row) => row.implementation),
    ) ||
    providers.some((row) => !strings.includes(row) && !callables.includes(row)) ||
    !stringProvidersJoin(projection, program, setup, owned!, strings, backend.utf8Storage)
  )
    return undefined;
  const indices = (space: "type" | "global") =>
    new Set(slots.filter((slot) => slot.declaration.space === space).map((slot) => slot.index));
  return {
    rows,
    slots: { types: indices("type"), globals: indices("global") },
  };
}
const inlineBackendProvider = ({ implementation: { kind } }: RuntimeProviderDefinition) =>
  kind === "backend-op" || kind === "backend-sequence" || kind === "backend-composite";
/** (#8948) The sealed classes, whose slots the ABI bound, and (#9151) the copies that the structs of some of them extend. */
function sealedClassTypes(emission: EmittedPreparedIrProgram): ReadonlySet<number> {
  const found = new Set<number>();
  for (const { bindingId } of emittedPhysicalSetupPlan(emission).sealedClasses ?? []) {
    let at = emittedProgramBindingIndex(emission, bindingId)!.index;
    while (at >= 0 && !found.has(at)) {
      found.add(at);
      at = (emission.module.types[at] as StructTypeDef).superTypeIdx ?? -1;
    }
  }
  return found;
}
/**
 * The runtime census of a numeric presentation. The selected providers and the completed support population join
 * one to one: the pure f64 leaf providers (`%`, the Math library) their completed leaves, each native provider a
 * runtime callable of the native setup (`ownsNativeStrings`), and every support receipt exactly one of those rows or
 * a function the native setup plan declares. (#7564) A canonical backend op, sequence or composite (`Math.abs`,
 * `Math.max`, …) is emitted in place of its intrinsic, so it joins no support row. Answers the native setup's slots
 * when there is one, an empty census when there is none (then every support function is an f64 leaf), and undefined
 * when anything joins nothing.
 */
export function runtimeCensus(
  program: PreparedIrProgram,
  emission: EmittedPreparedIrProgram,
  backend: PreparedIrBackendOptions,
  providers: readonly RuntimeProviderDefinition[],
): { readonly native?: NativeSetupSlots } | undefined {
  const isLeaf = (row: RuntimeProviderDefinition) => f64LeafSymbol(row) !== undefined;
  const inline = providers.filter(inlineBackendProvider);
  const nonInline = providers.filter((row) => !isLeaf(row) && !inline.includes(row));
  const frames = generatorFrameCensus(emission, nonInline);
  const vectors = vectorCensus(emission, nonInline);
  if (!frames || !vectors) return undefined;
  const natives = nonInline.filter((row) => !frames.providers.includes(row) && !vectors.providers.includes(row));
  const leaves = f64LeafRows(program, emission, providers.filter(isLeaf));
  const plan = emittedPhysicalSetupPlan(emission);
  const setup = plan.nativeStrings;
  const projection = program.runtime.find((row) => row.backend === backend.backend && row.target === backend.target);
  const realm = emittedNativeRealmSlots(emission);
  const realmCallables = sourceObjectCallables(program, emission, realm);
  if (!realmCallables) return undefined;
  const native =
    setup && projection && ownsNativeStrings(backend)
      ? nativeRows(projection, program, emission, setup, plan.nativeNumberFormat, natives, realmCallables, backend)
      : undefined;
  if (!leaves || !inline.every((row) => canonicalProvider(RUNTIME_PROVIDERS, row)) || (!native && natives.length))
    return undefined;
  if (!supportPopulationJoins(emission, [...leaves, ...(native?.rows ?? []), ...frames.rows, ...vectors.rows], realm))
    return undefined;
  // (#8369) A program whose only references are its vectors has no other setup; its batches still need one to join.
  if (!native)
    return vectors.types.size > 0 && !program.runtimeSupport?.batches.length
      ? { native: { types: vectors.types, globals: new Set() } }
      : {};
  // (#7354 O1) The realm's types and globals are native setup slots too: its completion check authenticated them.
  const classes = sealedClassTypes(emission);
  const union = (owned: ReadonlySet<number>, borrowed: ReadonlySet<number> | undefined) =>
    new Set([...owned, ...(borrowed ?? [])]);
  return {
    native: {
      types: union(union(union(union(native.slots.types, realm?.types), frames.types), vectors.types), classes),
      globals: union(native.slots.globals, realm?.globals),
    },
  };
}
/**
 * (#7354 Str2-c) Whether the program carries a runtime-support batch no census joined. The census answers native
 * setup slots only after joining the program's batches to its formatter demand (`formatterJoins`), so a batch is
 * admitted exactly beside those slots.
 */
export function unjoinedSupport(program: PreparedIrProgram, native: NativeSetupSlots | undefined): boolean {
  return Boolean(program.runtimeSupport?.batches.length) && !native;
}
type CallableContract = Extract<PreparedIrProgram["abi"]["entries"][number]["contract"], { kind: "callable" }>;
/**
 * Whether every parameter and result of a callable ABI contract is a value the presentation carries (`carried`), or
 * (#7354 Str2-c) the formatter scratch on a canonical kernel (`formatterKernelScratch`), whose slot the census joins.
 * (#7354 Fa) On the native lane a lifted closure body (`closureBody`) also takes its own closure as its first parameter
 * (`__self`), whose type the function-value setup owns; a closure anywhere else in a contract still needs a boundary
 * producer. (#8369) A vector helper's contract is its canonical declaration, and only bodies call it.
 */
export function callableCarried(
  program: PreparedIrProgram,
  contract: CallableContract,
  carried: (type: IrType) => boolean,
  closureBody: boolean,
): boolean {
  if (irVectorCallableDeclaration(contract.ref)) return true;
  return [...(closureBody ? contract.params.slice(1) : contract.params), ...contract.results].every(
    (type) => carried(type) || formatterKernelScratch(program, contract.ref, type),
  );
}
