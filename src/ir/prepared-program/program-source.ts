// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { semanticGlobals, sourceDataField } from "./semantic-globals.js";
import { keepSourceProgram, previousSourceProgram } from "./output-program.js";
import { grouped } from "../analysis/grouped.js";
import {
  appendSourceMapDerivedRows,
  createSourceMapProjector,
  sourceMapStartupOccurrences,
  buildPreparedSourceMapCatalog,
  sourceMapCaptureInvalid,
  sourceMapPreflightScannerTree,
  finishSourceMapCatalog,
  selectSourceMapCapture,
  type IrPreparedSourceMapProjector,
  type IrSourceMapCaptureRequest,
} from "./source-map-capture.js";
import { firstAppendedBy } from "./appended.js";
import { programDynamicImports, type ProgramSources } from "../modules/dynamic-imports.js";
import type { SourceJoin } from "./source-join.js";
import { prepareSealedProgram, programObjectFacts } from "../classes/sealed-program.js";
import { ownSources, tries } from "../realm-library/program-parts.js";
import { ts } from "../../ts-api.js";
import { prepareSourceClosureInvocations } from "../functions/source-closure-invocation.js";
import {
  createsFunctionObjects,
  programDynamicContracts,
  sharedFunctionOwners,
  type DynamicSourceInput,
} from "../dynamic/source-dynamic-contracts.js";
import { elementFunctionsFirst } from "../dynamic/element-functions.js";
import {
  appendLiftedSourceProvenance,
  liftSourceSharedFunctions,
  lowerSourceUnit,
  type SourceUnitLowering,
} from "./program-source-units.js";
import { withStackOverflow } from "../program/stack-overflow.js";
import { moduleDeclarations, storingUnit } from "./program-module-plans.js";
import type { AbortBodies } from "../control-flow/abort-bodies.js";
import type { TypedIrProgramGlobal, TypedIrProgramInput } from "../program/input-contracts.js";
import { legalizeDynamicGlobals } from "../program/dynamic-value-legalization.js";
import { dropUnreadSourceTexts } from "../program/function-source-demand.js";
import { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { type IrFunctionSourceMapContext, type IrSourceMapNodeProjection } from "../from-ast.js";
import { buildIrUnitInventory, type BuildIrUnitInventoryOptions } from "../identity.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { BuildChoices } from "../../shared/contracts/build-preference.js";
import type {
  IrUnitInventory,
  IrPreparedSourceMap,
  IrSourceMapDerivedSource,
} from "../../shared/contracts/ir-unit-inventory.js";
import { assertPreparedSourceMap } from "../program/validation.js";
import { buildIrPlanningIdentityContext, type IrPlanningDiagnosticOwner } from "../planning-identity.js";
import { buildIrProgramCallableBindingGraph, entryExportedUnits } from "./program-callable-bindings.js";
import type { IrProgramCallableBindingRecord } from "../program/callable-bindings.js";
import { buildIrUnitTypeMap } from "../propagate.js";
import { buildIrModuleInitPlan } from "../modules/module-init-plan.js";
import { preparedModuleInitPopulations } from "../modules/module-init.js";
import { idleInitializers, sourceInventoryOptions, startupPrologues } from "./startup-prologues.js";
import { createModuleExports } from "../modules/module-export-resolution.js";
import { refuseUnloweredImports } from "../modules/prepared-import-refusals.js";
import { realmCodeOf } from "../realm/realm-code.js";
import type { TellLinearOnlyStep } from "./linear-only-steps.js";
import { literalDynamicCodeSiteRefusal, programLiteralDynamicCode } from "../eval/literal-dynamic-code.js";
import { type IrModuleInitPlan } from "../program/startup.js";
import {
  instantiation,
  prepareDeclarationValueGlobals,
  prepareSourceGlobals,
  type PreparedSourceGlobal,
} from "./program-source-globals.js";
import { makeIrIdentityModuleBindingResolver } from "../modules/module-bindings.js";
import type { IrDirectCallSignature } from "../ast-lowering-plans.js";
import type { PreparedIrFunction as IrFunction, PreparedIrModule as IrModule } from "../runtime/contracts/prepared.js";
import type { NumberArrays } from "../arrays/number-arrays.js";
import type { IrType } from "../core/types.js";
import { classifyIrFailure } from "../outcomes.js";
import { type ProgramAbiDerivedUnitRecord, runtimeSupportUnit } from "../program/abi.js";
import { diagnosedFailure } from "../program/owner.js";
import { preparedSelectRefusal } from "./prepared-select-refusals.js";
import { PreparedIrProgramInvariantError } from "../program/errors.js";
import type { PreparedIrProgramFailure } from "../program/prepared-contracts.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";
import { readBeforeDefinition } from "../classes/class-binding-reads.js";
import { startupProof } from "./program-startup-proof.js";
import { prepareSourceDirectCalls, receiverlessFunctions } from "./program-source-direct-calls.js";
import { prepareSourceFunctionSignatures } from "./program-source-signatures.js";
import { declarationValues } from "../functions/function-declaration-values.js";
import { siteHomes } from "../modules/site-homes.js";
import { scriptBlockFunctionVars } from "../functions/annexb-block-function-values.js";
import { makeIrPromiseDelayResolver } from "../async/promise-delay.js";
import { prepareNativeAsyncSourceFamilies } from "./program-native-async-source.js";
import {
  collectIrPromiseDelayOwners,
  buildIrPromiseDelayLoweringPlans,
  validateNativePromiseDelaySupportByIdentity,
  type IrPromiseDelayLoweringPlan,
  type IrPromiseDelayLoweringPlans,
} from "../async/promise-delay-lowering.js";

export type { IrSourceMapNodeProjection } from "../from-ast.js";
export type { IrPreparedSourceMapProjector, IrSourceMapCaptureRequest } from "./source-map-capture.js";

export interface IrProgramSourceInput extends DynamicSourceInput, BuildChoices, ProgramSources {
  readonly sourceMap?: IrSourceMapCaptureRequest;
  readonly entrySource: ts.SourceFile;
  readonly inventoryOptions?: BuildIrUnitInventoryOptions;
  readonly policy: RuntimeManifestPolicy;
  readonly deferTopLevelInit: boolean;
  readonly joinSources?: SourceJoin;
  /** (#9668) Present where the program is lowered for linear memory too. */
  readonly tellLinearOnlyStep?: TellLinearOnlyStep;
  /**
   * (#7354 U) Present: a function whose body cannot be lowered gets the run-time abort as its body and is recorded
   * here (`abort-bodies.ts`). Absent: the program is refused. Only the test262 Prepared entry switches it on.
   */
  readonly unlowerableBodies?: AbortBodies;
  /**
   * Explicit frontend lowering selection; not provider availability or
   * permission to emit. Omission preserves historical source lowering.
   */
  readonly promiseDelayProjection?: "disabled" | "standalone-native";
  /** Explicit full-family logical lowering; never inferred from target or fast/default settings. */
  readonly asyncFamilyProjection?: "disabled" | "standalone-native";
  /** Explicit frontend string-number lowering; not provider availability or permission to emit. */
  readonly nativeStringValueProjection?: "standalone-native";
  /** Independent string-only console intents; no async family or runtime availability is implied. */
  readonly nativeStringOutputProjection?: "standalone-native";
  /** (#7363, #7487) Each literal dynamic-code site, its kind and the script holding its text; absent: none. */
  readonly literalDynamicCodeSources?: readonly import("../eval/literal-dynamic-code.js").LiteralDynamicCodeSource[];
}

/** Frontend-only carrier; declarations never cross into PreparedIrProgram. */
export interface IrProgramSourcePreparation {
  readonly kind: "prepared";
  readonly sourceMap?: IrPreparedSourceMap;
  readonly inventory: IrUnitInventory;
  readonly ir: IrModule;
  readonly derivedUnits: readonly ProgramAbiDerivedUnitRecord[];
  readonly startup: readonly IrModuleInitPlan[];
  readonly callables: readonly IrProgramCallableBindingRecord[];
  readonly globals: readonly TypedIrProgramGlobal[];
  readonly allocations: AllocSiteRegistry;
  /** (#9872) The arrays that hold nothing but numbers, for the code that `joinSources` adds. */
  readonly numberArrays?: NumberArrays;
}

/** Explicit frontend projection: the semantic fields themselves, not copies, and a snapshot of their allocation sites. */
export function captureTypedIrProgramInput(
  source: IrProgramSourcePreparation,
  runtimeSupport?: TypedIrProgramInput["runtimeSupport"],
): TypedIrProgramInput {
  const allocations = sourceDataField(source, "allocations");
  const inventory = sourceDataField(source, "inventory");
  const ir = sourceDataField(source, "ir");
  const derivedUnits = sourceDataField(source, "derivedUnits");
  const startup = sourceDataField(source, "startup");
  const callables = sourceDataField(source, "callables");
  const sourceGlobals = sourceDataField(source, "globals");
  const sourceMap = Object.hasOwn(source, "sourceMap") ? sourceDataField(source, "sourceMap") : undefined;
  if (Object.hasOwn(source, "sourceMap") && sourceMap === undefined)
    sourceMapCaptureInvalid("present source map must contain a catalog");
  const globals = semanticGlobals(sourceGlobals);
  const typed: TypedIrProgramInput = {
    inventory,
    ir,
    derivedUnits,
    startup,
    callables,
    globals,
    allocations: allocations.snapshot(),
    ...(sourceMap === undefined ? {} : { sourceMap }),
    ...(runtimeSupport === undefined ? {} : { runtimeSupport }),
  };
  if (sourceMap !== undefined) assertPreparedSourceMap(typed);
  return typed;
}

/** Validate the explicit source request before inventory construction or source planning. */
function selectNativePromiseDelaySourceProjection(
  input: Pick<IrProgramSourceInput, "promiseDelayProjection" | "policy">,
): boolean {
  const projection = input.promiseDelayProjection;
  const nativeDelay = projection === "standalone-native";
  if (
    (projection !== undefined && projection !== "disabled" && !nativeDelay) ||
    (nativeDelay && input.policy.target !== "standalone")
  )
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "Promise-delay source projection requires an explicit standalone-native request with a standalone policy",
    );
  return nativeDelay;
}

/** Validate full-family selection independently from delay selection and runtime availability. */
function selectNativeAsyncFamilyProjection(input: IrProgramSourceInput): boolean {
  const projection = input.asyncFamilyProjection;
  if (projection === undefined || projection === "disabled") return false;
  if (
    projection !== "standalone-native" ||
    input.promiseDelayProjection !== "standalone-native" ||
    input.policy.target !== "standalone"
  )
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "native async family source projection requires explicit native delay and a standalone policy",
    );
  return true;
}

/** Resolve before source planning; never infer string-number lowering from the target. */
function selectNativeStringValueProjection(
  input: Pick<IrProgramSourceInput, "nativeStringValueProjection" | "policy">,
): boolean {
  const projection = input.nativeStringValueProjection;
  if (projection === undefined) return false;
  if (projection !== "standalone-native" || input.policy.target !== "standalone")
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "native string-value source projection requires an explicit standalone-native request with a standalone policy",
    );
  return true;
}

function selectNativeStringOutputProjection(
  input: Pick<IrProgramSourceInput, "nativeStringOutputProjection" | "policy">,
): boolean {
  const nativeStringOutput = input.nativeStringOutputProjection !== undefined;
  if (
    nativeStringOutput &&
    (input.nativeStringOutputProjection !== "standalone-native" ||
      input.policy.target !== "standalone" ||
      input.policy.stringConst?.storage !== "native" ||
      input.policy.stringConcat?.concat !== "native")
  )
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "native string output projection requires explicit standalone native string policies",
    );
  return nativeStringOutput;
}

/** Frontend-only certificates and independent pre-lowering identity receipts. */
interface NativePromiseDelaySourcePlans {
  readonly promiseDelaysBySource: Map<ts.SourceFile, IrPromiseDelayLoweringPlans>;
  readonly promiseDelayPopulations: Map<
    ts.SourceFile,
    {
      readonly maps: IrPromiseDelayLoweringPlans;
      readonly constructions: readonly (readonly [ts.NewExpression, IrPromiseDelayLoweringPlan])[];
      readonly timers: readonly (readonly [ts.CallExpression, IrPromiseDelayLoweringPlan])[];
      readonly resolves: readonly (readonly [ts.CallExpression, IrPromiseDelayLoweringPlan])[];
      readonly support: ReturnType<typeof validateNativePromiseDelaySupportByIdentity>;
    }
  >;
  readonly certifiedDelays: Map<IrUnitId, IrPromiseDelayLoweringPlan>;
  readonly supportReceipts: Map<IrUnitId, readonly (readonly [string, unknown])[]>;
}

/** Certify exact native-delay owners and retain their original maps and support population. */
function prepareNativePromiseDelaySourcePlans(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  inventory: IrUnitInventory,
  identity: ReturnType<typeof buildIrPlanningIdentityContext>,
  delayPlans: NativePromiseDelaySourcePlans,
  diagnostic: IrPlanningDiagnosticOwner,
): void {
  const { promiseDelaysBySource, promiseDelayPopulations, certifiedDelays, supportReceipts } = delayPlans;
  const delayResolver = makeIrPromiseDelayResolver(checker);
  for (const sourceFile of sourceFiles) {
    const sourceId = identity.sourceIdBySourceFile.get(sourceFile)!;
    const selected = new Set(
      inventory.terminalUnits
        .filter((unit) => {
          const declaration = identity.declarationByUnitId.get(unit.id);
          return (
            unit.sourceId === sourceId &&
            unit.kind !== "module-init" &&
            declaration !== undefined &&
            ts.isFunctionDeclaration(declaration) &&
            declaration.parent === sourceFile &&
            declaration.body !== undefined
          );
        })
        .map((unit) => unit.id),
    );
    diagnostic.active = selected.values().next().value ?? identity.moduleInitUnitIdBySourceFile.get(sourceFile);
    const owners = collectIrPromiseDelayOwners(sourceFile, selected, delayResolver, identity);
    const plans = buildIrPromiseDelayLoweringPlans(owners, selected, identity, "standalone-native");
    const support = validateNativePromiseDelaySupportByIdentity(sourceFile, identity, plans);
    promiseDelaysBySource.set(sourceFile, plans);
    // Snapshot the admitted population independently of the mutable maps
    // passed to lowering. Revalidating emptied maps alone proves nothing.
    promiseDelayPopulations.set(sourceFile, {
      maps: { constructions: plans.constructions, timers: plans.timers, resolves: plans.resolves },
      constructions: [...plans.constructions],
      timers: [...plans.timers],
      resolves: [...plans.resolves],
      support: [...support],
    });
    for (const plan of plans.constructions.values()) certifiedDelays.set(plan.ownerUnitId, plan);
    for (const unit of support) supportReceipts.set(unit.id, Object.entries(unit));
  }
}

/** Revalidate certificates after lowering, then reject semantic references to elided support. */
function validateNativePromiseDelaySourceLowering(
  identity: ReturnType<typeof buildIrPlanningIdentityContext>,
  delayPlans: NativePromiseDelaySourcePlans,
  lowered: Omit<IrProgramSourcePreparation, "kind" | "inventory" | "ir" | "globals"> & {
    readonly functions: readonly IrFunction[];
    readonly globals: readonly PreparedSourceGlobal[];
  },
  diagnostic: IrPlanningDiagnosticOwner,
): void {
  const { promiseDelaysBySource, promiseDelayPopulations, certifiedDelays, supportReceipts } = delayPlans;
  const { functions, derivedUnits, callables, startup, globals, allocations } = lowered;
  for (const [source, plans] of promiseDelaysBySource) {
    const saved = promiseDelayPopulations.get(source)!;
    const requireRetainedPlans = <TNode extends ts.Node>(
      current: ReadonlyMap<TNode, IrPromiseDelayLoweringPlan>,
      original: ReadonlyMap<TNode, IrPromiseDelayLoweringPlan>,
      entries: readonly (readonly [TNode, IrPromiseDelayLoweringPlan])[],
    ): void => {
      diagnostic.active = entries[0]?.[1].ownerUnitId ?? identity.moduleInitUnitIdBySourceFile.get(source);
      if (current !== original || current.size !== entries.length)
        throw new PreparedIrProgramInvariantError(
          "invalid-prepared-data",
          "certified Promise-delay plan population changed during lowering",
        );
      for (const [key, plan] of entries) {
        diagnostic.active = plan.ownerUnitId;
        if (current.get(key) !== plan)
          throw new PreparedIrProgramInvariantError(
            "invalid-prepared-data",
            "certified Promise-delay plan identity changed during lowering",
          );
      }
    };
    requireRetainedPlans(plans.constructions, saved.maps.constructions, saved.constructions);
    requireRetainedPlans(plans.timers, saved.maps.timers, saved.timers);
    requireRetainedPlans(plans.resolves, saved.maps.resolves, saved.resolves);
    const retainedSupport = validateNativePromiseDelaySupportByIdentity(source, identity, plans);
    if (
      retainedSupport.length !== saved.support.length ||
      retainedSupport.some((unit, index) => unit !== saved.support[index])
    )
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        "certified Promise-delay support population changed during lowering",
      );
    for (const unit of retainedSupport) {
      diagnostic.active = unit.terminalOwnerId;
      const before = supportReceipts.get(unit.id);
      const after = Object.entries(unit);
      if (
        !before ||
        before.length !== after.length ||
        before.some(([key, value], index) => after[index]?.[0] !== key || after[index]?.[1] !== value)
      )
        throw new PreparedIrProgramInvariantError(
          "invalid-prepared-data",
          `native Promise-delay support ${unit.id} changed during lowering`,
        );
    }
  }
  const forbidden = new Set<string>(supportReceipts.keys());
  for (const plan of certifiedDelays.values()) {
    for (const target of [plan.executorTarget, plan.timerTarget]) {
      if (target.binding.kind === "unit") forbidden.add(target.binding.unitId);
    }
  }
  // Walk the complete graph (including nested/provider references), but only
  // interpret structural unit bindings and explicit ownership/provenance
  // positions as references. String constants and diagnostic names are data.
  const seen = new Set<object>();
  const reference = (value: unknown): void => {
    if (typeof value === "string" && forbidden.has(value))
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `native Promise-delay retains a reference to elided support ${value}`,
      );
  };
  const inspect = (value: unknown): void => {
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const fields = Object.getOwnPropertyDescriptors(value);
    const children: unknown[] = [];
    for (const key of Reflect.ownKeys(fields)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!("value" in descriptor))
        throw new PreparedIrProgramInvariantError(
          "invalid-prepared-data",
          "native Promise-delay semantic graph contains an accessor",
        );
      children.push(descriptor.value);
    }
    if (fields.kind?.value === "unit") reference(fields.unitId?.value);
    if (fields.kind?.value === "async-function") reference(fields.ownerUnitId?.value);
    if (fields.kind?.value === "fnctor-shape") {
      reference(fields.constructorUnitId?.value);
      const constructorIdentity = fields.constructorIdentity?.value;
      if (constructorIdentity !== null && typeof constructorIdentity === "object")
        reference(Object.getOwnPropertyDescriptor(constructorIdentity, "unitId")?.value);
    }
    // IrClassMethodDescriptor.placement and IrDomCallbackAuthority are
    // typed ownership records, unlike the surrounding compatibility names.
    for (const [key, ownerKey] of [
      ["placement", "unitId"],
      ["domCallbackAuthority", "ownerUnitId"],
    ] as const) {
      const record = fields[key]?.value;
      if (record !== null && typeof record === "object")
        reference(Object.getOwnPropertyDescriptor(record, ownerKey)?.value);
    }
    if (value instanceof Map)
      for (const [key, item] of value) {
        inspect(key);
        inspect(item);
      }
    if (value instanceof Set) for (const item of value) inspect(item);
    for (const child of children) inspect(child);
  };
  for (const fn of functions) {
    diagnostic.active = fn.unitId;
    reference(fn.unitId);
    inspect(fn);
  }
  for (const unit of derivedUnits) {
    diagnostic.active = unit.terminalOwnerId ?? undefined;
    reference(unit.id);
    reference(unit.parentId);
    reference(unit.terminalOwnerId);
    if (certifiedDelays.has(unit.parentId))
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `certified native Promise-delay ${unit.parentId} fabricated support provenance`,
      );
    inspect(unit);
  }
  for (const binding of callables) {
    diagnostic.active = binding.targetUnitId;
    reference(binding.targetUnitId);
  }
  for (const plan of startup) {
    diagnostic.active = plan.unitId ?? undefined;
    reference(plan.unitId);
    for (const seed of plan.liveSeeds) reference(seed.unitId);
  }
  for (const global of globals) {
    diagnostic.active = global.identity.storageOwnerUnitId;
    reference(global.identity.ownerUnitId);
    reference(global.identity.storageOwnerUnitId);
    reference(global.binding.ownerUnitId);
    inspect(global.binding);
  }
  diagnostic.active ??= certifiedDelays.keys().next().value;
  inspect(allocations.snapshot());
}

/** (#8855) Prepares the program again without the initializers its facts found to have no work. */
export function prepareIrProgramSources(
  input: IrProgramSourceInput,
): IrProgramSourcePreparation | PreparedIrProgramFailure {
  const known = previousSourceProgram(input, scanSourceInventory);
  if (known) return known;
  const uninitialized = new Set<ts.SourceFile>();
  for (;;) {
    const result = prepareInitializedSources(input, uninitialized);
    if (result.kind === "prepared") return keepSourceProgram(input, result, uninitialized) ?? result;
    if (result.kind !== "idle-initializers") return result;
    for (const source of result.sources) uninitialized.add(source);
  }
}

/** Always scan the current AST, including when a numeric edit preserves every declaration. */
export function scanSourceInventory(input: IrProgramSourceInput, uninitialized: ReadonlySet<ts.SourceFile>) {
  const code = programLiteralDynamicCode(input);
  const imports = programDynamicImports(input);
  const inventoryOptions = sourceInventoryOptions(input, code, imports, uninitialized);
  const inventory = buildIrUnitInventory(input.sourceFiles, inventoryOptions);
  return { code, imports, inventoryOptions, inventory };
}

/** Selection runs against the current inventory, including the owners of any refusal. */
function selectSourceInventory(
  input: IrProgramSourceInput,
  uninitialized: ReadonlySet<ts.SourceFile>,
  sourceMapRequest: IrSourceMapCaptureRequest | undefined,
) {
  const { code, imports, inventoryOptions, inventory } = scanSourceInventory(input, uninitialized);
  if (sourceMapRequest !== undefined) sourceMapPreflightScannerTree(inventory);
  const identity = buildIrPlanningIdentityContext(inventory);
  const sourceFiles = inventory.sources.map((source) => identity.sourceFileBySourceId.get(source.id)!);
  const refused = preparedSelectRefusal(inventory, {
    checker: input.checker,
    identity,
    functionObjects: createsFunctionObjects(input.policy),
    dynamicTexts: code.sources,
    imports,
    carrierExports: input,
    scriptEntry: input.entrySourceGoal === "script" ? input.entrySource : undefined,
  });
  return { code, imports, inventoryOptions, inventory, identity, sourceFiles, refused };
}

/** The program with an initializer in each source without top-level code but the `uninitialized`, or those idle there. */
function prepareInitializedSources(
  input: IrProgramSourceInput,
  uninitialized: ReadonlySet<ts.SourceFile>,
):
  | IrProgramSourcePreparation
  | PreparedIrProgramFailure
  | { readonly kind: "idle-initializers"; readonly sources: readonly ts.SourceFile[] } {
  const sourceMapRequest = selectSourceMapCapture(input);
  const nativeDelay = selectNativePromiseDelaySourceProjection(input);
  const nativeAsyncFamily = selectNativeAsyncFamilyProjection(input);
  const nativeStringValues = selectNativeStringValueProjection(input);
  const nativeStringOutput = selectNativeStringOutputProjection(input);
  const { code, imports, inventoryOptions, inventory, identity, sourceFiles, refused } = selectSourceInventory(
    input,
    uninitialized,
    sourceMapRequest,
  );
  if (refused) return refused;
  const sourceMapCatalog =
    sourceMapRequest && buildPreparedSourceMapCatalog(sourceFiles, inventory, sourceMapRequest, identity);
  const derivedSourceRows = sourceMapRequest === undefined ? undefined : new Map<IrUnitId, IrSourceMapDerivedSource>();
  const startup: IrModuleInitPlan[] = [];
  const allocations = new AllocSiteRegistry();
  const functions: IrFunction[] = [];
  const derivedUnits: ProgramAbiDerivedUnitRecord[] = [];
  const globalById = new Map<string, PreparedSourceGlobal>();
  const globalByDeclaration = new Map<ts.Node, PreparedSourceGlobal>();
  const signatures = new Map<IrUnitId, IrDirectCallSignature>();
  const bodyResults = new Map<IrUnitId, IrType | null>();
  const delayPlans: NativePromiseDelaySourcePlans = {
    promiseDelaysBySource: new Map(),
    promiseDelayPopulations: new Map(),
    certifiedDelays: new Map(),
    supportReceipts: new Map(),
  };
  const { promiseDelaysBySource, certifiedDelays } = delayPlans;
  const diagnostic: IrPlanningDiagnosticOwner = { active: undefined };
  try {
    const moduleExports = createModuleExports(input.checker, sourceFiles, input.inventoryOptions?.resolvedDependencies);
    const startupSources = sourceFiles.filter((source) => !code.sources.has(source) && !imports.deferred.has(source));
    const entryId = identity.sourceIdBySourceFile.get(input.entrySource)!;
    const entryOwner = inventory.terminalUnits.find((unit) => unit.sourceId === entryId);
    const own = ownSources(sourceFiles);
    const readBaseUnit = entryOwner && runtimeSupportUnit(entryOwner, "runtime-support:property-read-base");
    const contractOptions = {
      analyzeObjects: () => programObjectFacts(sourceFiles, input, moduleExports, !sourceMapRequest),
      literalCode: code,
      imports,
      numberFormatOwner: entryId,
      ...sharedFunctionOwners(input.entrySource, startupSources, identity, inventory.terminalUnits, entryOwner?.id),
      identity,
      propertyReadBase: readBaseUnit && { unitId: readBaseUnit.id, name: "__property_read_base" },
      realmCode: realmCodeOf(identity, input.entrySource, sourceFiles),
      moduleExports,
    };
    const dynamicContracts = programDynamicContracts(
      input,
      sourceFiles,
      allocations,
      startupSources,
      contractOptions,
      idleInitializers(input.entrySource, inventoryOptions),
    );
    if ("kind" in dynamicContracts) return dynamicContracts;
    const facts = dynamicContracts.sourceObjects;
    const prologues = startupPrologues(dynamicContracts, startupSources, input, inventoryOptions);
    if (prologues.idle.length > 0) return { kind: "idle-initializers", sources: prologues.idle };
    const types = buildIrUnitTypeMap(sourceFiles, input.checker, identity);
    const callGraph = buildIrProgramCallableBindingGraph({
      checker: input.checker,
      sourceFiles,
      identityContext: identity,
      moduleExports,
    });
    const moduleInitStatements = preparedModuleInitPopulations(identity, dynamicContracts.declarationValues);
    // (#7363 A4; #7487) A site that does not lower refuses the program at select, owned by the entry's init.
    const refusal = literalDynamicCodeSiteRefusal(code, dynamicContracts, sourceFiles, input.checker);
    if (refusal) {
      diagnostic.active = identity.moduleInitUnitIdBySourceFile.get(input.entrySource);
      throw refusal;
    }
    const moduleResolver = makeIrIdentityModuleBindingResolver(
      input.checker,
      {
        numberStorage: "f64",
        allowHostExterns: input.policy.target === "host",
        allowBuiltinMapExtern: input.policy.target === "host" && input.policy.stringConst?.storage !== "native",
        oracle: input.oracle,
        ...dynamicContracts.bindingHomes,
        scriptVarModel: "with-for-in-of-heads",
      },
      identity,
    );
    const { scriptVarProperties, ambientThisMayBeGlobal } = dynamicContracts;
    const propertyBackedDeclaration = (node: ts.Node) =>
      code.publishingEvalSources.has(node.getSourceFile()) || dynamicContracts.declaresGlobalProperty(node);
    const undefinedStores = prepareSourceGlobals(
      sourceFiles,
      identity,
      moduleResolver,
      globalById,
      globalByDeclaration,
      diagnostic,
      propertyBackedDeclaration,
    );
    const { valuesIn, blocksIn, sitesIn } = moduleDeclarations(dynamicContracts);
    for (const sourceFile of sourceFiles) {
      diagnostic.active = identity.moduleInitUnitIdBySourceFile.get(sourceFile);
      startup.push(
        buildIrModuleInitPlan({
          sourceFile,
          checker: input.checker,
          identityContext: identity,
          target: input.policy.target === "strict-no-host" ? "standalone" : input.policy.target,
          deferTopLevelInit: input.deferTopLevelInit,
          declarationValues: valuesIn(sourceFile),
          carrierExports: input,
          evaluatedClass: inventoryOptions.evaluatedClass,
          needsTdzSlot: (declaration) =>
            ts.isSourceFile(declaration)
              ? imports.deferred.has(declaration)
              : readBeforeDefinition(input.checker, moduleExports, declaration),
          called: code.calledSources.has(sourceFile) || imports.deferred.has(sourceFile),
          importable: imports.importable.has(sourceFile),
          scriptEntry: input.entrySourceGoal === "script" && sourceFile === input.entrySource,
          scriptVarModel: "with-for-in-of-heads",
          scriptVarProperty: scriptVarProperties?.owns,
          evalVarProperty: code.publishingEvalSources.has(sourceFile),
          repeatsGlobal: dynamicContracts.repeatsGlobal,
          storesUndefined: undefinedStores.has(sourceFile),
          ...dynamicContracts.globalKeyPlan(sourceFile, ambientThisMayBeGlobal),
          prologue: prologues.sources.has(sourceFile),
          blockFunctions: blocksIn(sourceFile),
          homeSites: sitesIn(sourceFile),
        }),
      );
    }
    const sourceMapProjector =
      sourceMapCatalog &&
      createSourceMapProjector(inventory, sourceMapCatalog, sourceMapStartupOccurrences(identity, startup));
    const sourceMapSources =
      sourceMapProjector && new Map(sourceMapProjector.sourceMap.sources.map((row) => [row.sourceId, row]));
    diagnostic.active = undefined;
    const exportedUnits = entryExportedUnits(inventory, callGraph.records, startup, entryId);
    if (nativeDelay)
      prepareNativePromiseDelaySourcePlans(input.checker, sourceFiles, inventory, identity, delayPlans, diagnostic);
    const nativeFamily = nativeAsyncFamily
      ? prepareNativeAsyncSourceFamilies({ checker: input.checker, identity, callGraph, certifiedDelays, diagnostic })
      : undefined;
    prepareSourceFunctionSignatures(
      input.checker,
      inventory,
      identity,
      types,
      certifiedDelays,
      nativeFamily,
      signatures,
      bodyResults,
      dynamicContracts,
      diagnostic,
    );
    const values = declarationValues(
      input.checker,
      dynamicContracts.declarationValues,
      startup,
      identity,
      signatures,
      diagnostic,
    );
    prepareDeclarationValueGlobals(values, globalById, globalByDeclaration);
    diagnostic.active = identity.moduleInitUnitIdBySourceFile.get(own[0]!);
    const blockFunctionVars = scriptBlockFunctionVars(
      input.checker,
      own,
      identity,
      dynamicContracts,
      globalByDeclaration,
    );
    const homes = siteHomes(startup, (id) => sitesIn(identity.sourceFileBySourceId.get(id)!));
    for (const global of [...(blockFunctionVars?.globals ?? []), ...homes.values()])
      globalById.set(global.binding.globalRef.binding.bindingId, global);
    const storage = { startup, globalById, globalByDeclaration, sourceMapRequest };
    const sealed = facts.sealedFacts && prepareSealedProgram(facts.sealedFacts, identity, storage, dynamicContracts);
    const globals = [...globalById.values()];
    const closureInvocations = prepareSourceClosureInvocations(input.checker, sourceFiles);
    const closureCallableParameters = new Set(
      [...closureInvocations.values()].flatMap((plan) => plan.callbacks.map((row) => row.parameter.type)),
    );
    const directCalls = prepareSourceDirectCalls(
      input.checker,
      sourceFiles,
      moduleExports,
      identity,
      moduleInitStatements,
      startup,
      signatures,
      callGraph.uses,
      dynamicContracts,
      diagnostic,
      startupSources,
      imports.deferred,
    );
    const units: SourceUnitLowering = {
      numericBodies: new Map(),
      input,
      identity,
      allocations,
      dynamicContracts,
      signatures,
      bodyResults,
      globalsIn: grouped(globals, (global) => global.identity.sourceId),
      globals,
      globalByDeclaration,
      initialized: startupProof(input.checker, identity, moduleInitStatements, startup, imports, code),
      sealed,
      ...facts,
      moduleInitStatements,
      ...instantiation(input.sourceFiles, values, startup, identity, moduleExports),
      moduleExports,
      exportedUnits,
      closureInvocations,
      closureCallableParameters,
      blockFunctionVars,
      siteHomes: homes,
      directCalls,
      receiverless: receiverlessFunctions(identity, directCalls, dynamicContracts),
      nativeFamily,
      nativeStringValues,
      nativeStringOutput,
      promiseDelaysBySource: nativeDelay ? promiseDelaysBySource : undefined,
      certifiedDelays,
      sourceMap:
        sourceMapProjector &&
        ((unit) =>
          Object.freeze<IrFunctionSourceMapContext>({
            source: sourceMapSources!.get(unit.sourceId)!,
            donorUnitId: unit.id,
            project: sourceMapProjector.project,
          })),
      abortBodies: input.unlowerableBodies,
      literalCode: code,
      imports,
    };
    refuseUnloweredImports(units, diagnostic);
    const emitted = firstAppendedBy(functions, (fn) => fn.unitId);
    for (const unit of elementFunctionsFirst(inventory.terminalUnits, identity.declarationByUnitId)) {
      diagnostic.active = unit.id;
      if (emitted(unit.id)) continue;
      const { lowered, functions: legalized } = lowerSourceUnit(units, unit);
      functions.push(...legalized);
      appendLiftedSourceProvenance(lowered.liftedUnitProvenance, identity.unitByUnitId, unit, derivedUnits);
      if (derivedSourceRows !== undefined) appendSourceMapDerivedRows(derivedSourceRows, lowered, identity, unit);
    }
    // Asked of the lowered functions: the ToPrimitive lift below retargets calls into new function objects.
    const readBase = dynamicContracts.propertyReadBase?.(functions);
    if (readBaseUnit && readBase) {
      diagnostic.active = readBaseUnit.parentId;
      functions.push(readBase);
      derivedUnits.push(readBaseUnit);
    }
    nativeFamily?.assertCurrent();
    const { sharedFunctionOwner } = dynamicContracts;
    if (sharedFunctionOwner) {
      diagnostic.active = sharedFunctionOwner;
      const shared = liftSourceSharedFunctions(units, sharedFunctionOwner, functions, derivedUnits);
      functions.splice(0, functions.length, ...shared.functions);
      const owner = identity.terminalByUnitId.get(sharedFunctionOwner)!;
      appendLiftedSourceProvenance(shared.provenance, identity.unitByUnitId, owner, derivedUnits);
    }
    if (nativeDelay)
      validateNativePromiseDelaySourceLowering(
        identity,
        delayPlans,
        { functions, derivedUnits, callables: callGraph.records, startup, globals, allocations },
        diagnostic,
      );
    const sourceMap =
      sourceMapProjector && finishSourceMapCatalog(sourceMapProjector, derivedSourceRows!, derivedUnits);
    const complete = withStackOverflow(functions, tries(own) && entryOwner, derivedUnits, allocations);
    const dynamic = legalizeDynamicGlobals(dropUnreadSourceTexts(complete), globals, storingUnit(units));
    const prepared: IrProgramSourcePreparation = {
      kind: "prepared",
      ...(sourceMap === undefined ? {} : { sourceMap }),
      inventory,
      ir: { functions: dynamic.functions },
      derivedUnits,
      startup,
      callables: callGraph.records,
      globals: dynamic.globals,
      allocations,
      numberArrays: sealed?.numberArrays,
    };
    if (sourceMap !== undefined) assertPreparedSourceMap(prepared);
    return prepared;
  } catch (error) {
    return diagnosedFailure({ inventory, derivedUnits }, diagnostic, classifyIrFailure(error, "build"));
  }
}
