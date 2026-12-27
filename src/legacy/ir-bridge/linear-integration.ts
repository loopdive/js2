// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2956 slice L1 — the LINEAR backend consumes the IR front-end.
//
// `--target linear` historically branched ABOVE the IR (compiler.ts hands the
// AST straight to `generateLinearModule`), so the selector / from-ast / lower
// pipeline never ran for linear compiles. This module is the linear driver
// for IR-claimed functions: for each top-level FunctionDeclaration the
// selector claims, it builds IR ONCE via the SAME shared front-end the WasmGC
// path uses (`planIrCompilation` → `lowerFunctionAstToIr` → `verifyIrFunction`
// → `verifyIrBackendLegality("linear")`) and lowers it through the
// `LinearEmitter` (#1714/#2954) into a ready-to-insert `WasmFunction`.
// Everything that does not fit demotes — with a bucketed reason — to the
// linear DIRECT path, which remains the module driver and fallback.
//
// GATING: L4 made the proven L1-L3 families default-on. Set
// `JS2WASM_LINEAR_IR=0` for the byte-identical direct-backend escape hatch;
// `=1` remains accepted for explicit CI/probe runs.
//
// DESIGN NOTE — relation to the ratified L0 (adapter extraction): the #2956
// spec's L0 splits `src/legacy/ir-bridge/integration.ts` into a backend-neutral core + an
// `IrBackendIntegration` adapter. This driver deliberately does NOT touch
// integration.ts: every primitive it calls (`planIrCompilation`,
// `lowerFunctionAstToIr`, `verifyIrFunction`, `verifyIrBackendLegality`,
// `lowerIrFunctionBody`) is ALREADY backend-neutral and imported from its own
// module — nothing here duplicates integration.ts's selection/typeMap/report
// logic (the drift-clone the spec forbids). When L0/#3029-S3 lands, this
// driver becomes the `LinearIntegration` adapter implementation nearly
// verbatim; extracting the interface with TWO live consumers in view (this
// one and the WasmGC one) yields a better cut than a one-consumer refactor.
// Recorded in plan/issues/2956 §"Execution status".
//
// RESOLVER SCOPE: L1 supplies the four required name/table methods. L2 adds
// fixed-number vecs plus numeric object/ref-cell layouts; L3 maps strings to
// the direct backend's i32 arena pointer and UTF-8 runtime. from-ast keeps the
// representation abstract in each case. Union, dynamic boxing, closure/class,
// string iteration, and residual prototype methods stay absent and therefore
// demote through the same legality/build channel.

import { ts } from "../../ts-api.js";
import type { TypeOracle } from "../../checker/oracle.js";
import type { LinearContext } from "../../codegen-linear/context.js";
import { LINEAR_GENERIC_OBJECT_TAG } from "../../codegen-linear/layout.js";
import { FMOD_EARLY_MAGNITUDE_FN, FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import { VEC_ELEM_SET_PREFIX } from "../../shared/contracts/vector-store-helper.js";
import {
  LINEAR_IR_STRING_CHAR_AT_FN,
  LINEAR_IR_STRING_CHAR_CODE_AT_FN,
  LINEAR_IR_STRING_APPEND_ASCII_FN,
  LINEAR_IR_VEC_INIT_F64_FN,
} from "../../codegen-linear/runtime.js";
import { linearStringLiteralInstrs } from "../../codegen-linear/string-literals.js";
import {
  authenticateLinearStringRepeatReservationReceipt,
  authenticateLinearStringRepeatProvider,
  issueLinearStringRepeatReservationReceipt,
  reserveLinearStringRepeatProvider,
  type LinearStringRepeatReservation,
  type LinearStringRepeatReservationReceipt,
  linearStringRepeatReservation,
} from "../../codegen-linear/string-repeat.js";
import { IR_STRING_COMPARE_FN, lowerFunctionAstToIr, type IrFromAstResolver, typeNodeToIr } from "../../ir/from-ast.js";
import {
  collectIrDirectCallLoweringPlans,
  type IrCountedStringAppendLoweringPlan,
  type IrDirectCallTarget,
  type PreparedCountedStringAppendReceipt,
} from "../../ir/ast-lowering-plans.js";
import {
  associateFinalIrCountedStringAppendSites,
  collectFinalIrCountedStringAppendInstructions,
  createIrCountedStringAppendSiteId,
  requireValidPreparedCountedStringAppendReceipt,
} from "../../ir/strings/counted-string-append-provenance.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../../ir/callable-bindings.js";
import { attachIrStringSupport } from "./string-support.js";
import { planCountedStringAppend } from "../../ir/analysis/counted-string-append.js";
import type { IrLowerResolver } from "../../ir/lower.js";
import { AllocSiteRegistry } from "../../ir/alloc-registry.js";
import {
  defaultOperationsForLayout,
  linearRuntimeOperationKey,
  planLinearMemoryFromFrozenFacts,
  prepareLinearAllocationFacts,
  planLinearMemory,
  planLinearStringLayout,
  planLinearVectorLayout,
  type LinearAllocationSitePlan,
  type LinearAllocatorPolicy,
  type LinearMemoryPlan,
  type LinearPreparedAllocationFact,
  type LinearRecordLayoutPlan,
  type LinearRuntimeOperation,
  type LinearStorageKind,
} from "../../ir/analysis/linear-memory-plan.js";
import {
  bindLinearStringRuntime,
  LinearStringEncodingUnsupportedError,
  validateLinearStringRuntimeEncoding,
  type LinearStringRuntimeRequest,
} from "../../ir/analysis/linear-string-runtime.js";
import { IR_STRING_REPEAT_FN, type IrStringConcatMode, type IrStringEncoding } from "../../ir/string-runtime.js";
import { IR_VEC_ELEM_SET_PREFIX } from "../../ir/vector-runtime.js";
import {
  asVal,
  forEachInstrDeep,
  irVal,
  mapNestedBuffers,
  type AllocSiteId,
  type IrFuncRef,
  type IrFunction,
  type IrGlobalRef,
  type IrInstr,
  type IrModule,
  type IrObjectShape,
  type IrType,
  type IrTypeRef,
  type IrValueId,
} from "../../ir/nodes.js";
import {
  buildIrUnitInventory,
  type BuildIrUnitInventoryOptions,
  type IrSourceId,
  type IrUnitId,
} from "../../ir/identity.js";
import {
  buildIrPlanningIdentityContext,
  IrPlanningIdentityInvariantError,
  requireIrPlanningSourceId,
  type IrPlanningIdentityContext,
  type IrPlanningIdentityInvariantCode,
} from "../../ir/planning-identity.js";
import { buildIrUnitTypeMap, projectIrUnitTypeMapToLegacy, type LatticeType } from "../../ir/propagate.js";
import { makeIrCheckerSelectionOptions, makeIrAmbientBindingPredicate } from "../../ir/modules/module-bindings.js";
import { effectiveIrParamTypeNode, effectiveIrReturnTypeNode } from "../../ir/functions/effective-type-annotations.js";
import { irClosureSignatureFromFunctionTypeNode } from "../../ir/functions/closure-signature-from-type-node.js";
import { planIrCompilationByIdentity, projectIrSelectionToLegacy } from "./selection/select-identity.js";
import { stringMethodPlan as planStringMethod } from "../../ir/strings/string-method-surface.js";
import { buildIrRecursiveTypeEvidence } from "./type-evidence.js";
import {
  classifyIrFailure,
  IrInvariantError,
  IrUnsupportedError,
  type IrPreparationFailure,
} from "../../ir/outcomes.js";
import type { FuncTypeDef, Instr, ValType, WasmFunction } from "../../ir/types.js";
import type { LoweredInstr } from "../../wasm/model/neutral-instructions.js";
import { neutralToGc } from "../../wasm/physical/neutral-to-gc.js";
import { verifyIrFunction } from "../../ir/verify.js";
import { prepareIrRuntimeManifest } from "../../ir/intrinsic-support.js";
import {
  prepareLinearIrBodyBatch,
  projectFrozenIrBodyOwnerCensus,
  type FrozenIrBodyBatch,
} from "../../ir/frozen-body-batch.js";
import { consumeFrozenIrBodyBatchWithFactories } from "../../ir/backend/frozen-body-consumer.js";
import {
  BOOLEAN_BOUNDARY_POLICY_DISABLED,
  EXTERN_IS_UNDEFINED_POLICY_DISABLED,
  GENERATOR_NUMBER_BOX_POLICY_DISABLED,
  STRING_COMPARE_POLICY_DISABLED,
  STRING_EQ_POLICY_DISABLED,
  STRING_LEN_POLICY_DISABLED,
  STRING_CONCAT_POLICY_DISABLED,
  STRING_CHAR_CODE_AT_POLICY_DISABLED,
  STRING_CONCAT_MANY_POLICY_DISABLED,
  STRING_CONST_POLICY_DISABLED,
  HOST_CALLBACK_WRAP_POLICY_DISABLED,
  NUMBER_BOUNDARY_POLICY_DISABLED,
} from "../../ir/runtime-manifest.js";
import type { TypeConverter } from "../../ir/backend/contract.js";
import { verifyIrBackendLegality } from "../../ir/backend/legality.js";
import { LinearEmitter } from "../../ir/backend/linear-emitter.js";
import * as linearCoverage from "../../ir/backend/linear-ir-coverage.js";
import type {
  LinearIrSourceOwner,
  LinearIrSourceOwnerIndex,
  PreparedLinearIrCoveragePopulation,
} from "../../ir/backend/linear-ir-coverage.js";
import type {
  IrRefCellLowering,
  IrVecLowering,
  LinearMemoryFieldLowering,
  LinearObjectLowering,
  LinearRefCellLowering,
  LinearVecLowering,
} from "../../ir/backend/handles.js";
import { readEnv } from "../../env.js";
import { checkerWithScalarProof } from "./scalar-local-proof.js";

/** One function routed to the direct path, and its stable bucketed reason. */
export interface LinearIrRejection {
  readonly func: string;
  /** Stable bucket key for the ratchet (scripts/check-linear-ir.mjs). */
  readonly reason: string;
  /** First error message — diagnostic detail, NOT part of the bucket key. */
  readonly detail?: string;
  /** Exact typed preparation outcome when a post-claim typed error demotes. */
  readonly outcome?: IrPreparationFailure;
  /** Exact source/terminal location for a typed post-claim demotion. */
  readonly location?: LinearIrRejectionLocation;
}

export interface LinearIrRejectionLocation {
  readonly sourceId: IrSourceId;
  readonly sourceKey: string;
  readonly unitId: IrUnitId;
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export type LinearIrOwnerEvidence =
  | {
      readonly outcome: "compiled";
      readonly ownerUnitId: IrUnitId;
      readonly legacyName: string;
    }
  | {
      readonly outcome: "rejected";
      readonly ownerUnitId: IrUnitId;
      readonly legacyName: string;
      readonly rejection: LinearIrRejection;
    };

export interface LinearIrCompiledArtifact {
  readonly ownerUnitId: IrUnitId;
  readonly func: WasmFunction;
  readonly legacySlot: LinearIrLegacySlotAdapter;
}

export interface LinearIrResult {
  /** Structural owner → IR-lowered function, ready for its exact legacy slot. */
  readonly funcs: ReadonlyMap<IrUnitId, WasmFunction>;
  readonly compiled: readonly string[];
  /** Selector rejections plus post-claim IR demotions, in direct-path order. */
  readonly rejected: readonly LinearIrRejection[];
  /** Exact owners for every public compiled/rejected legacy-name outcome. */
  readonly ownerEvidence: readonly LinearIrOwnerEvidence[];
  /**
   * Temporary direct-backend slot adapters. ProgramAbiSession removes this
   * compatibility boundary; until then every entry retains and validates the
   * structural owner, legacy label, physical slot label, and concrete index.
   */
  readonly legacySlots: readonly LinearIrLegacySlotAdapter[];
  /** Resolve an exact source declaration and its paired compatibility slot. */
  compiledArtifactFor(declaration: ts.FunctionDeclaration): LinearIrCompiledArtifact | undefined;
  /** Deferred helpers appended only after every pre-assigned user slot. */
  readonly helpers: readonly LinearIrHelper[];
  /** Exact verified source-derived module consumed by the memory planner. */
  readonly irModule: IrModule;
  /** Canonical middle-end allocation/layout decisions for this IR module. */
  readonly memoryPlan: LinearMemoryPlan;
  /** Exact counted-string plans authenticated against final provider-bound IR. */
  readonly preparedCountedStringAppendReceipts: readonly PreparedCountedStringAppendReceipt[];
  /** Authenticated executable body handoff used by the linear consumer. */
  readonly frozenBodyBatch?: FrozenIrBodyBatch;
}

/** Direct-backend registration before the ProgramAbiSession cutover. */
export interface LinearIrLegacySlotInput {
  readonly declaration: ts.Node;
  readonly legacyName: string;
  readonly funcIdx: number;
}

/** Exact structural/name pair at the one remaining concrete legacy-slot seam. */
export interface LinearIrLegacySlotAdapter {
  readonly ownerUnitId: IrUnitId;
  readonly legacyName: string;
  readonly slotName: string;
  readonly funcIdx: number;
}

function linearOwnerInvariant(code: IrPlanningIdentityInvariantCode, message: string): never {
  throw new IrPlanningIdentityInvariantError(code, message);
}

function rethrowLinearOwnerInvariant(error: unknown): void {
  if (error instanceof IrPlanningIdentityInvariantError) {
    throw error;
  }
}

function requireLinearOwnerPair(owner: LinearIrSourceOwner, legacyName: string): void {
  if (owner.legacyName !== legacyName) {
    linearOwnerInvariant(
      "unit-record-mismatch",
      `linear IR owner ${owner.ownerUnitId} expected label ${JSON.stringify(owner.legacyName)}, received ${JSON.stringify(legacyName)}`,
    );
  }
}

function requireUniqueLinearOwner(
  ownersByLegacyName: ReadonlyMap<string, readonly LinearIrSourceOwner[]>,
  legacyName: string,
  role: string,
): LinearIrSourceOwner {
  const owners = ownersByLegacyName.get(legacyName) ?? [];
  if (owners.length !== 1) {
    return linearOwnerInvariant(
      "unit-record-mismatch",
      `linear IR ${role} ${JSON.stringify(legacyName)} resolves to ${owners.length} structural source owners`,
    );
  }
  return owners[0]!;
}

export const indexLinearIrSourceOwners = linearCoverage.indexLinearIrSourceOwners;
const isLinearIrAttemptRoot = linearCoverage.isLinearIrAttemptRoot;

export function prepareLinearIrCoveragePopulation(
  sourceFiles: readonly ts.SourceFile[],
  entrySource: ts.SourceFile,
  checker: ts.TypeChecker,
  inventoryOptions: BuildIrUnitInventoryOptions = {},
): PreparedLinearIrCoveragePopulation {
  const inventory = buildIrUnitInventory(sourceFiles, {
    ...inventoryOptions,
    entrySource,
    checker,
  });
  return linearCoverage.prepareLinearIrCoveragePopulation(
    sourceFiles,
    entrySource,
    checker,
    buildIrPlanningIdentityContext(inventory),
  );
}

/**
 * Pair structural source owners with exact direct-backend registrations.
 *
 * This is the sole temporary source-unit → concrete-label adapter in the
 * linear IR path. It rejects duplicate declarations, unit IDs, and concrete
 * function indices instead of accepting a last-write-wins `funcMap` result.
 */
export function buildLinearIrLegacySlotAdapters(
  ownerIndex: LinearIrSourceOwnerIndex,
  inputs: readonly LinearIrLegacySlotInput[],
): readonly LinearIrLegacySlotAdapter[] {
  const inputByDeclaration = new Map<ts.Node, LinearIrLegacySlotInput>();
  for (const input of inputs) {
    if (
      typeof input.legacyName !== "string" ||
      input.legacyName.length === 0 ||
      !Number.isSafeInteger(input.funcIdx) ||
      input.funcIdx < 0
    ) {
      return linearOwnerInvariant(
        "unit-record-mismatch",
        `linear IR legacy slot registration has an invalid label or function index`,
      );
    }
    if (inputByDeclaration.has(input.declaration)) {
      return linearOwnerInvariant(
        "duplicate-unit-declaration",
        `linear IR declaration was registered for more than one concrete function slot`,
      );
    }
    inputByDeclaration.set(input.declaration, input);
  }

  const unitIds = new Set<IrUnitId>();
  const ownersByFuncIdx = new Map<number, IrUnitId>();
  const consumedInputs = new Set<LinearIrLegacySlotInput>();
  const adapters: LinearIrLegacySlotAdapter[] = [];
  for (const owner of ownerIndex.owners) {
    const input = inputByDeclaration.get(owner.declaration);
    if (!input) continue;
    consumedInputs.add(input);
    if (unitIds.has(owner.ownerUnitId)) {
      return linearOwnerInvariant(
        "duplicate-unit-id",
        `linear IR source unit ${owner.ownerUnitId} was registered more than once`,
      );
    }
    const previousOwner = ownersByFuncIdx.get(input.funcIdx);
    if (previousOwner !== undefined && previousOwner !== owner.ownerUnitId) {
      return linearOwnerInvariant(
        "unit-record-mismatch",
        `linear IR units ${previousOwner} and ${owner.ownerUnitId} share concrete function slot ${input.funcIdx}`,
      );
    }
    unitIds.add(owner.ownerUnitId);
    ownersByFuncIdx.set(input.funcIdx, owner.ownerUnitId);
    adapters.push(
      Object.freeze({
        ownerUnitId: owner.ownerUnitId,
        legacyName: owner.legacyName,
        slotName: input.legacyName,
        funcIdx: input.funcIdx,
      }),
    );
  }
  for (const input of inputs) {
    if (!consumedInputs.has(input)) {
      return linearOwnerInvariant(
        "unit-record-mismatch",
        `linear IR legacy slot ${JSON.stringify(input.legacyName)} has no exact structural source owner`,
      );
    }
  }
  return Object.freeze(adapters);
}

export interface LinearIrHelper {
  readonly funcIdx: number;
  readonly name: string;
  readonly typeIdx: number;
  readonly fields: readonly { readonly name: string; readonly type: ValType; readonly offset: number }[];
  readonly layout: LinearRecordLayoutPlan;
  /** Symbolic until the module adapter assembles the deferred helper. */
  readonly allocate: LinearRuntimeOperation;
}

/** L4 gate: default-on, with an explicit `=0` direct-backend escape hatch. */
export function linearIrEnabled(): boolean {
  return readEnv("JS2WASM_LINEAR_IR") !== "0";
}

/**
 * Backend resources required by one already-built linear IR module.
 *
 * The names are runtime bindings, while operations/layouts/data segments stay
 * symbolic. This is deliberately a demand projection: it never assigns a
 * final linear address or discovers a new source/runtime intent.
 */
export interface LinearBackendResourceDemand {
  readonly runtimeFunctions: readonly string[];
  readonly runtimeOperations: readonly LinearRuntimeOperation[];
  readonly allocationSites: readonly AllocSiteId[];
  readonly layoutIds: readonly string[];
  readonly dataSegmentIds: readonly string[];
}

function linearBackendResourceInvariant(detail: string): never {
  throw new IrInvariantError(
    "selection-preparation-mismatch",
    "resolve",
    `linear-ir: backend resource preflight: ${detail}`,
  );
}

function addLinearBackendInstructionDemand(
  instr: IrInstr,
  runtimeFunctions: Set<string>,
  addOperation: (operation: LinearRuntimeOperation) => void,
): void {
  switch (instr.kind) {
    case "vec.len":
    case "vec.get":
    case "vec.set":
    case "forof.vec":
      addOperation({ family: "vector", operation: "resolve-forwarding" });
      return;
    case "string.const":
      runtimeFunctions.add("__str_from_data");
      return;
    case "string.concat":
      runtimeFunctions.add(instr.concatMode === "owned-append" ? LINEAR_IR_STRING_APPEND_ASCII_FN : "__str_concat");
      return;
    case "string.eq":
      runtimeFunctions.add("__str_eq");
      return;
    case "string.len":
      runtimeFunctions.add("__str_length_utf16");
      return;
    case "string.char_at":
      runtimeFunctions.add(LINEAR_IR_STRING_CHAR_AT_FN);
      return;
    case "string.char_code_at":
      runtimeFunctions.add(LINEAR_IR_STRING_CHAR_CODE_AT_FN);
      return;
    case "intrinsic":
      if (instr.provider?.kind === "callable" && instr.provider.target.binding.kind === "runtime") {
        runtimeFunctions.add(instr.provider.target.binding.symbol);
      }
      return;
    default:
      return;
  }
}

function forEachLinearIrInstruction(fn: IrFunction, visit: (instr: IrInstr) => void): void {
  const buffers = [
    ...fn.blocks.map((block) => block.instrs),
    ...(fn.asyncPlan?.states.map((state) => state.body) ?? []),
  ];
  for (const buffer of buffers) {
    for (const instr of buffer) forEachInstrDeep(instr, visit);
  }
}

/** Exactly the operations that the linear resolver binds through the shared contract. */
function linearStringRuntimeRequest(instr: IrInstr): LinearStringRuntimeRequest | undefined {
  switch (instr.kind) {
    case "string.const":
      return { intrinsic: "constant", alloc: instr.alloc };
    case "string.concat":
      return { intrinsic: "concat", alloc: instr.alloc };
    case "string.len":
      return { intrinsic: "length", inputEncoding: instr.inputEncoding };
    case "string.char_at":
      return { intrinsic: "char-at", alloc: instr.alloc, inputEncoding: instr.inputEncoding };
    case "string.char_code_at":
      return { intrinsic: "char-code-at", inputEncoding: instr.inputEncoding };
    default:
      // Equality uses the byte comparison helper; repeat has its own exact
      // provider/evidence contract. Neither invokes this binder at emission.
      return undefined;
  }
}

function prepareLinearStringCapabilities(
  fn: IrFunction,
  allocations: ReadonlyMap<AllocSiteId, LinearPreparedAllocationFact>,
): IrFunction {
  const encodingByValue = new Map<IrValueId, IrStringEncoding>();
  forEachLinearIrInstruction(fn, (instr) => {
    if (instr.alloc === undefined || instr.result === null) return;
    const allocation = allocations.get(instr.alloc);
    if (allocation?.site.kind === "string" && allocation.encoding !== undefined) {
      encodingByValue.set(instr.result, allocation.encoding);
    }
  });
  const mapInstr = (instr: IrInstr): IrInstr => {
    const nested = mapNestedBuffers(instr, (buffer) => buffer.map(mapInstr));
    if (nested.kind !== "string.len" || nested.inputEncoding !== undefined) return nested;
    // Preserve existing allocation evidence only for this exact SSA value.
    // Slots, parameters and unaudited call results acquire no new proof.
    const inputEncoding = encodingByValue.get(nested.value);
    return inputEncoding === undefined ? nested : { ...nested, inputEncoding };
  };
  const prepared = { ...fn, blocks: fn.blocks.map((block) => ({ ...block, instrs: block.instrs.map(mapInstr) })) };
  forEachLinearIrInstruction(prepared, (instr) => {
    const request = linearStringRuntimeRequest(instr);
    if (!request) return;
    const allocation = request.alloc === undefined ? undefined : allocations.get(request.alloc);
    if (allocation && allocation.site.kind !== "string") {
      linearBackendResourceInvariant(`string operation uses non-string allocation site ${allocation.id as number}`);
    }
    validateLinearStringRuntimeEncoding(request, allocation);
  });
  return prepared;
}

/** Collect exact symbolic resources used by the supplied built module/plan. */
export function collectLinearBackendResourceDemand(
  module: IrModule,
  memoryPlan: LinearMemoryPlan,
): LinearBackendResourceDemand {
  const runtimeFunctions = new Set<string>();
  const operationByKey = new Map<string, LinearRuntimeOperation>();
  const allocationSites = new Set<AllocSiteId>();
  const layoutIds = new Set<string>();
  const dataSegmentIds = new Set<string>();
  const addOperation = (operation: LinearRuntimeOperation): void => {
    operationByKey.set(linearRuntimeOperationKey(operation), operation);
    const helper = linearRuntimeFunctionName(operation);
    if (helper) runtimeFunctions.add(helper);
  };

  for (const allocation of memoryPlan.allocations) {
    allocationSites.add(allocation.id);
    layoutIds.add(allocation.layoutId);
    if (allocation.dataSegmentId !== undefined) dataSegmentIds.add(allocation.dataSegmentId);
    for (const operation of allocation.operations) addOperation(operation);
  }
  for (const fn of module.functions) {
    forEachLinearIrInstruction(fn, (instr) => addLinearBackendInstructionDemand(instr, runtimeFunctions, addOperation));
  }

  return Object.freeze({
    runtimeFunctions: Object.freeze([...runtimeFunctions].sort()),
    runtimeOperations: Object.freeze([...operationByKey.values()]),
    allocationSites: Object.freeze([...allocationSites].sort((left, right) => (left as number) - (right as number))),
    layoutIds: Object.freeze([...layoutIds].sort()),
    dataSegmentIds: Object.freeze([...dataSegmentIds].sort()),
  });
}

/** Prove structural resources and the forwarding ABI before any body consumer. */
function preflightLinearBackendResources(ctx: LinearContext, module: IrModule, memoryPlan: LinearMemoryPlan): void {
  const demand = collectLinearBackendResourceDemand(module, memoryPlan);
  validateLinearBackendResourceDemand({
    demand,
    memoryPlan,
    availableFunctionNames: new Set(ctx.mod.functions.map((fn) => fn.name)),
  });
  for (const operation of demand.runtimeOperations) {
    if (operation.family === "vector" && operation.operation === "resolve-forwarding")
      resolveLinearRuntimeOperation(ctx, operation);
  }
}

/**
 * Validate the demand before the first body emitter runs.
 *
 * Optional availability sets make the preflight independently testable. The
 * production caller supplies only the actual module function table and the
 * immutable memory plan; no final address/global index is required here.
 */
export function validateLinearBackendResourceDemand(input: {
  readonly demand: LinearBackendResourceDemand;
  readonly memoryPlan: LinearMemoryPlan;
  readonly availableFunctionNames: ReadonlySet<string>;
  readonly availableLayoutIds?: ReadonlySet<string>;
  readonly availableDataSegmentIds?: ReadonlySet<string>;
}): void {
  const availableLayouts = input.availableLayoutIds ?? new Set(input.memoryPlan.layouts.map((layout) => layout.id));
  const availableDataSegments =
    input.availableDataSegmentIds ?? new Set(input.memoryPlan.dataSegments.map((segment) => segment.id));
  const availableAllocations = new Set(input.memoryPlan.allocations.map((allocation) => allocation.id));

  for (const operation of input.demand.runtimeOperations) {
    const helper = linearRuntimeFunctionName(operation);
    if (!helper) {
      linearBackendResourceInvariant(`no runtime binding exists for '${linearRuntimeOperationKey(operation)}'`);
    }
    if (!input.availableFunctionNames.has(helper)) {
      linearBackendResourceInvariant(
        `demanded runtime helper '${helper}' for '${linearRuntimeOperationKey(operation)}' is missing before body emission`,
      );
    }
  }
  for (const helper of input.demand.runtimeFunctions) {
    if (!input.availableFunctionNames.has(helper)) {
      linearBackendResourceInvariant(`demanded runtime helper '${helper}' is missing before body emission`);
    }
  }
  for (const allocationId of input.demand.allocationSites) {
    if (!availableAllocations.has(allocationId)) {
      linearBackendResourceInvariant(
        `demanded allocation site ${allocationId as number} is missing before body emission`,
      );
    }
  }
  for (const layoutId of input.demand.layoutIds) {
    if (!availableLayouts.has(layoutId)) {
      linearBackendResourceInvariant(`demanded layout '${layoutId}' is missing before body emission`);
    }
  }
  for (const dataSegmentId of input.demand.dataSegmentIds) {
    if (!availableDataSegments.has(dataSegmentId)) {
      linearBackendResourceInvariant(`demanded data segment '${dataSegmentId}' is missing before body emission`);
    }
  }
}

function planLinearIrOverlay(
  ctx: LinearContext,
  sourceFile: ts.SourceFile,
  inventoryOptions: BuildIrUnitInventoryOptions,
  oracle: TypeOracle,
  coveragePopulation?: PreparedLinearIrCoveragePopulation,
) {
  const sourceFiles = [sourceFile];
  if (coveragePopulation) {
    linearCoverage.authenticateLinearIrCoveragePopulation(coveragePopulation, sourceFiles, sourceFile, ctx.checker);
  }
  const inventory =
    coveragePopulation?.identityContext.inventory ??
    buildIrUnitInventory(sourceFiles, {
      ...inventoryOptions,
      entrySource: sourceFile,
      checker: ctx.checker,
    });
  const identityContext = coveragePopulation?.identityContext ?? buildIrPlanningIdentityContext(inventory);
  const propagated = buildIrUnitTypeMap(sourceFiles, ctx.checker, identityContext);
  const recursiveTypeEvidence = buildIrRecursiveTypeEvidence(sourceFiles, ctx.checker, propagated, identityContext);
  const evidenceChecker = overlayCertifiedCheckerTypes(ctx.checker, recursiveTypeEvidence.checkerTypeOverrides);
  const identitySelection = planIrCompilationByIdentity(
    sourceFile,
    identityContext,
    {
      experimentalIR: true,
      trackFallbacks: true,
      recursiveTypeEvidence,
      ...makeIrCheckerSelectionOptions(ctx.checker),
      isAmbientBinding: makeIrAmbientBindingPredicate(ctx.checker),
      supportsSymbolicMathHelpers: false,
      supportsNumberToString: ctx.mod.functions.some((func) => func.name === "number_toString"),
      supportsLiteralStringReplace: false,
      backendTargetProfile: { backend: "linear" },
      refusesGeneratorFunctions: true, // (#7857)
      planCountedStringAppend: (loop) => planCountedStringAppend({ checker: ctx.checker, oracle }, loop),
    },
    propagated,
  );
  const legacyProjection = projectIrSelectionToLegacy(identitySelection);
  const projectedSelection = legacyProjection.selection;
  const excludedCompilerSupportNames = new Set(
    inventory.terminalUnits
      .filter((terminal) => !isLinearIrAttemptRoot(terminal))
      .map((terminal) => terminal.legacyMatchName),
  );
  const selection = {
    ...projectedSelection,
    funcs: new Set([...projectedSelection.funcs].filter((name) => !excludedCompilerSupportNames.has(name))),
    fallbacks: projectedSelection.fallbacks?.filter((fallback) => !excludedCompilerSupportNames.has(fallback.name)),
  };
  const activeOwnerUnitIds = new Set<IrUnitId>();
  for (const [ownerUnitId, claim] of identitySelection.funcs) {
    if (
      !legacyProjection.omittedUnitIds.has(ownerUnitId) &&
      selection.funcs.has(claim.legacyMatchName) &&
      !excludedCompilerSupportNames.has(claim.legacyMatchName)
    ) {
      activeOwnerUnitIds.add(ownerUnitId);
    }
  }
  const countedStringAppends = new Map<ts.ForStatement, IrCountedStringAppendLoweringPlan>();
  for (const [ownerUnitId, syntaxPlans] of identitySelection.countedStringAppendPlans ?? []) {
    if (!activeOwnerUnitIds.has(ownerUnitId)) continue;
    const declaration = identityContext.declarationByUnitId.get(ownerUnitId);
    if (!declaration || !ts.isFunctionDeclaration(declaration) || !declaration.body) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "resolve",
        `linear-ir: counted-string owner ${ownerUnitId} is not an exact bodyful function declaration`,
      );
    }
    for (const syntaxPlan of syntaxPlans) {
      let cursor: ts.Node | undefined = syntaxPlan.loop;
      while (cursor && cursor !== declaration) cursor = cursor.parent;
      if (cursor !== declaration || syntaxPlan.sourceFile !== sourceFile || countedStringAppends.has(syntaxPlan.loop)) {
        throw new IrInvariantError(
          "selection-preparation-mismatch",
          "resolve",
          `linear-ir: counted-string plan for ${ownerUnitId} lost exact loop/source identity`,
        );
      }
      const sourceId = requireIrPlanningSourceId(identityContext, sourceFile);
      countedStringAppends.set(
        syntaxPlan.loop,
        Object.freeze({
          ownerUnitId,
          sourceId,
          siteId: createIrCountedStringAppendSiteId({
            sourceId,
            ownerUnitId,
            loopStart: syntaxPlan.loop.getStart(sourceFile),
            loopEnd: syntaxPlan.loop.getEnd(),
          }),
          sourceFile,
          syntaxPlan,
          provider: irIntrinsicFuncRef(IR_STRING_REPEAT_FN),
        }),
      );
    }
  }
  return {
    identitySelection,
    identityContext,
    recursiveTypeEvidence,
    evidenceChecker,
    selection,
    recursiveTypeMap: projectIrUnitTypeMapToLegacy(sourceFiles, recursiveTypeEvidence.typeMap, identityContext),
    ownerIndex: indexLinearIrSourceOwners(sourceFile, identityContext),
    activeOwnerUnitIds,
    countedStringAppends,
    requiresStringRepeat: [...countedStringAppends.values()].some((plan) => plan.syntaxPlan.tripCount >= 2),
  };
}

export type PreparedLinearIrOverlay = Readonly<
  ReturnType<typeof planLinearIrOverlay> & {
    readonly context: LinearContext;
    readonly sourceFile: ts.SourceFile;
    readonly oracle: TypeOracle;
    readonly reservationReceipt?: LinearStringRepeatReservationReceipt;
  }
>;

const preparedLinearIrOverlays = new WeakSet<PreparedLinearIrOverlay>();
const consumedLinearIrOverlays = new WeakSet<PreparedLinearIrOverlay>();

/** Run the complete single-source identity/selection pass once, before user slots exist. */
export function prepareLinearIrOverlay(
  ctx: LinearContext,
  sourceFile: ts.SourceFile,
  inventoryOptions: BuildIrUnitInventoryOptions = {},
  directReservation?: LinearStringRepeatReservation,
  coveragePopulation?: PreparedLinearIrCoveragePopulation,
): PreparedLinearIrOverlay {
  const oracle = ctx.oracle;
  if (!oracle) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "resolve",
      "linear-ir: cannot prepare a single-source overlay without the compile's exact oracle",
    );
  }
  const prepared: ReturnType<typeof planLinearIrOverlay> & {
    context: LinearContext;
    sourceFile: ts.SourceFile;
    oracle: TypeOracle;
    reservationReceipt?: LinearStringRepeatReservationReceipt;
  } = {
    ...planLinearIrOverlay(ctx, sourceFile, inventoryOptions, oracle, coveragePopulation),
    context: ctx,
    sourceFile,
    oracle,
  };
  if (prepared.requiresStringRepeat) {
    prepared.reservationReceipt = issueLinearStringRepeatReservationReceipt(
      ctx.mod,
      directReservation ?? reserveLinearStringRepeatProvider(ctx.mod),
      sourceFile,
      prepared,
    );
  }
  const frozen = Object.freeze(prepared) as PreparedLinearIrOverlay;
  preparedLinearIrOverlays.add(frozen);
  return frozen;
}

function authenticatePreparedLinearIrOverlay(
  ctx: LinearContext,
  sourceFile: ts.SourceFile,
  prepared: PreparedLinearIrOverlay,
): void {
  if (
    !preparedLinearIrOverlays.has(prepared) ||
    prepared.context !== ctx ||
    prepared.sourceFile !== sourceFile ||
    prepared.oracle !== ctx.oracle ||
    prepared.identityContext.sourceFileBySourceId.get(
      requireIrPlanningSourceId(prepared.identityContext, sourceFile),
    ) !== sourceFile
  ) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "resolve",
      "linear-ir: early overlay preparation lost its exact context/source/oracle identity",
    );
  }

  let expectedPlanCount = 0;
  let expectedRepeatCount = 0;
  for (const [ownerUnitId, syntaxPlans] of prepared.identitySelection.countedStringAppendPlans ?? []) {
    if (!prepared.activeOwnerUnitIds.has(ownerUnitId)) continue;
    for (const syntaxPlan of syntaxPlans) {
      expectedPlanCount++;
      if (syntaxPlan.tripCount >= 2) expectedRepeatCount++;
      const loweringPlan = prepared.countedStringAppends.get(syntaxPlan.loop);
      if (
        !loweringPlan ||
        loweringPlan.ownerUnitId !== ownerUnitId ||
        loweringPlan.sourceFile !== sourceFile ||
        loweringPlan.syntaxPlan !== syntaxPlan ||
        loweringPlan.sourceId !== requireIrPlanningSourceId(prepared.identityContext, sourceFile) ||
        loweringPlan.provider.binding.kind !== "intrinsic" ||
        loweringPlan.provider.binding.symbol !== IR_STRING_REPEAT_FN
      ) {
        throw new IrInvariantError(
          "selection-preparation-mismatch",
          "resolve",
          `linear-ir: early counted-string plan ${ownerUnitId} is stale or mismatched`,
        );
      }
    }
  }
  if (
    prepared.countedStringAppends.size !== expectedPlanCount ||
    prepared.requiresStringRepeat !== expectedRepeatCount > 0
  ) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "resolve",
      "linear-ir: early counted-string plan census or repeat requirement drifted",
    );
  }
  if (prepared.requiresStringRepeat) {
    if (!prepared.reservationReceipt) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "resolve",
        "linear-ir: early counted-string plan has no exact repeat reservation receipt",
      );
    }
    authenticateLinearStringRepeatReservationReceipt(ctx.mod, prepared.reservationReceipt, sourceFile, prepared);
  } else if (prepared.reservationReceipt) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "resolve",
      "linear-ir: early repeat reservation receipt has no requiring counted-string plan",
    );
  }
}

/** Exact terminal predicate backed by the already-retained inventory. */
export function terminalPredicateForPreparedOverlay(
  ctx: LinearContext,
  sourceFile: ts.SourceFile,
  prepared: PreparedLinearIrOverlay,
): (node: ts.Node) => boolean {
  authenticatePreparedLinearIrOverlay(ctx, sourceFile, prepared);
  const terminalIds = new Set(
    prepared.identityContext.inventory.terminalUnits.filter(isLinearIrAttemptRoot).map((terminal) => terminal.id),
  );
  return (node) => {
    const unitId = prepared.identityContext.unitIdByDeclaration.get(node);
    return unitId !== undefined && terminalIds.has(unitId);
  };
}

// Report side-channel for the ratchet harness (scripts/check-linear-ir.mjs):
// compiles are single-threaded within one process, so the harness reads the
// last module's report right after `compile()` returns. Deliberately NOT on
// the public CompileResult surface for slice 1.
let lastReport: LinearIrResult | undefined;
export function getLastLinearIrReport(): LinearIrResult | undefined {
  return lastReport;
}

export function resetLastLinearIrReport(): void {
  if (linearCoverage.linearIrCoverageGenerationIsActive()) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "resolve",
      "linear-ir: cannot reset the compatibility report during an active coverage generation",
    );
  }
  lastReport = undefined;
}

export type {
  LinearIrSourceOwner,
  LinearIrSourceOwnerIndex,
  PreparedLinearIrCoveragePopulation,
} from "../../ir/backend/linear-ir-coverage.js";

function prepareLinearIntrinsicFunctions(functions: readonly IrFunction[], sourceFile: string) {
  const prepared = prepareIrRuntimeManifest({
    functions,
    sourceFile,
    // (#3526 F1-S1, F1-S2) The linear adapter exposes no f64⇄externref number
    // boundary and no i32⇄externref boolean boundary: both DISABLED policies
    // resolve every arm to unsupported, and the backend legality gate
    // independently rejects the externref intrinsics (its `intrinsic` arm is
    // an allowlist), so a linear owner demotes rather than receiving a
    // provider it cannot lower.
    policy: {
      target: "host",
      backend: "linear",
      numberBoundary: NUMBER_BOUNDARY_POLICY_DISABLED,
      booleanBoundary: BOOLEAN_BOUNDARY_POLICY_DISABLED,
      externIsUndefined: EXTERN_IS_UNDEFINED_POLICY_DISABLED,
      generatorNumberBox: GENERATOR_NUMBER_BOX_POLICY_DISABLED,
      stringCompare: STRING_COMPARE_POLICY_DISABLED,
      stringEq: STRING_EQ_POLICY_DISABLED,
      stringLen: STRING_LEN_POLICY_DISABLED,
      stringConcat: STRING_CONCAT_POLICY_DISABLED,
      stringCharCodeAt: STRING_CHAR_CODE_AT_POLICY_DISABLED,
      stringConcatMany: STRING_CONCAT_MANY_POLICY_DISABLED,
      stringConst: STRING_CONST_POLICY_DISABLED,
      hostCallbackWrap: HOST_CALLBACK_WRAP_POLICY_DISABLED,
    },
  });
  return prepared ?? { functions, manifest: undefined, providers: new Map() };
}

function prepareLinearStringRepeatFunctions(
  ctx: LinearContext,
  functions: readonly IrFunction[],
  prepared: PreparedLinearIrOverlay,
  countedPlansByUnitId: ReadonlyMap<IrUnitId, readonly IrCountedStringAppendLoweringPlan[]>,
): {
  readonly functions: readonly IrFunction[];
  readonly receipts: readonly PreparedCountedStringAppendReceipt[];
} {
  let usesRepeat = false;
  for (const fn of functions) {
    const instructionBuffers = [
      ...fn.blocks.map((block) => block.instrs),
      ...(fn.asyncPlan?.states.map((state) => state.body) ?? []),
    ];
    for (const buffer of instructionBuffers) {
      for (const instr of buffer) {
        forEachInstrDeep(instr, (nested) => {
          usesRepeat ||= nested.kind === "string.repeat";
        });
      }
    }
  }
  if (prepared.requiresStringRepeat) {
    if (!prepared.reservationReceipt) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "resolve",
        "linear-ir: counted-string preparation has no exact early repeat reservation receipt",
      );
    }
    authenticateLinearStringRepeatReservationReceipt(
      ctx.mod,
      prepared.reservationReceipt,
      prepared.sourceFile,
      prepared,
    );
  } else if (prepared.reservationReceipt) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "resolve",
      "linear-ir: repeat reservation receipt exists without a requiring counted-string plan",
    );
  }
  if (usesRepeat && !prepared.reservationReceipt) {
    const reservation = linearStringRepeatReservation(ctx.mod);
    if (!reservation) throw new Error("linear-ir: string.repeat provider was not reserved before user slots");
    authenticateLinearStringRepeatProvider(ctx.mod, reservation);
  }
  const providerBoundFunctions = usesRepeat
    ? functions.map((fn) =>
        attachIrStringSupport(fn, {
          storageForConst: () => undefined,
          providerForLength: () => undefined,
        }),
      )
    : functions;
  const expectedPlansByUnitId = new Map<IrUnitId, IrCountedStringAppendLoweringPlan[]>();
  for (const plan of prepared.countedStringAppends.values()) {
    const plans = expectedPlansByUnitId.get(plan.ownerUnitId);
    if (plans) plans.push(plan);
    else expectedPlansByUnitId.set(plan.ownerUnitId, [plan]);
  }
  for (const [ownerUnitId, expectedPlans] of expectedPlansByUnitId) {
    const observedPlans = countedPlansByUnitId.get(ownerUnitId);
    if (
      !observedPlans ||
      observedPlans.length !== expectedPlans.length ||
      observedPlans.some((plan, index) => plan !== expectedPlans[index])
    ) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "resolve",
        `linear-ir: counted-string prepared receipt census drift for ${ownerUnitId}`,
      );
    }
  }
  for (const ownerUnitId of countedPlansByUnitId.keys()) {
    if (!expectedPlansByUnitId.has(ownerUnitId)) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "resolve",
        `linear-ir: unexpected counted-string prepared receipt owner ${ownerUnitId}`,
      );
    }
  }
  const receipts = associateFinalIrCountedStringAppendSites(
    [...prepared.countedStringAppends.values()],
    providerBoundFunctions.map((fn) => ({
      artifactUnitId: fn.unitId,
      terminalOwnerUnitId: fn.unitId,
      instructions: collectFinalIrCountedStringAppendInstructions(fn),
    })),
  );
  return { functions: providerBoundFunctions, receipts: Object.freeze(receipts) };
}

/**
 * Build + lower every selector-claimed top-level FunctionDeclaration for the
 * LINEAR backend. Precompute mutates only append-only/deduped func types and
 * the direct backend's string-literal data registry; the caller inserts the
 * returned functions at their pre-assigned `ctx.funcMap` slots.
 */
export function compileLinearIrFunctions(
  ctx: LinearContext,
  allocationPolicy: LinearAllocatorPolicy,
  legacySlotInputs: readonly LinearIrLegacySlotInput[],
  prepared: PreparedLinearIrOverlay,
): LinearIrResult {
  const sourceFile = prepared.sourceFile;
  authenticatePreparedLinearIrOverlay(ctx, sourceFile, prepared);
  if (consumedLinearIrOverlays.has(prepared)) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "resolve",
      "linear-ir: an early overlay preparation may be compiled exactly once",
    );
  }
  consumedLinearIrOverlays.add(prepared);
  const funcs = new Map<IrUnitId, WasmFunction>();
  const compiled: string[] = [];
  const rejected: LinearIrRejection[] = [];
  const ownerEvidence: LinearIrOwnerEvidence[] = [];
  const legacySlots: LinearIrLegacySlotAdapter[] = [];
  const unitIdByDeclaration = new Map<ts.Node, IrUnitId>();
  const slotByDeclaration = new Map<ts.Node, LinearIrLegacySlotAdapter>();
  const allocRegistry = new AllocSiteRegistry();
  let irModule: IrModule = { functions: [] };
  let memoryPlan = planLinearMemory(irModule, allocRegistry, allocationPolicy);
  let frozenBodyBatch: FrozenIrBodyBatch | undefined;
  let preparedCountedStringAppendReceipts: readonly PreparedCountedStringAppendReceipt[] = [];
  let helperStartFuncIdx = 0;
  for (const funcIdx of ctx.funcMap.values()) helperStartFuncIdx = Math.max(helperStartFuncIdx, funcIdx + 1);
  for (const slot of legacySlotInputs) helperStartFuncIdx = Math.max(helperStartFuncIdx, slot.funcIdx + 1);
  const { resolver, helpers, bindMemoryPlan, bindUnitFunc } = makeLinearIrResolver(ctx, helperStartFuncIdx, prepared);
  const result: LinearIrResult = {
    funcs,
    compiled,
    rejected,
    ownerEvidence,
    legacySlots,
    compiledArtifactFor(declaration) {
      const unitId = unitIdByDeclaration.get(declaration);
      if (unitId === undefined) return undefined;
      const func = funcs.get(unitId);
      if (!func) return undefined;
      const legacySlot = slotByDeclaration.get(declaration);
      if (!legacySlot || legacySlot.ownerUnitId !== unitId) {
        return linearOwnerInvariant(
          "unit-record-mismatch",
          `linear IR compiled artifact ${unitId} has no exact legacy slot adapter`,
        );
      }
      return { ownerUnitId: unitId, func, legacySlot };
    },
    helpers,
    get irModule() {
      return irModule;
    },
    get memoryPlan() {
      return memoryPlan;
    },
    get preparedCountedStringAppendReceipts() {
      return preparedCountedStringAppendReceipts;
    },
    get frozenBodyBatch() {
      return frozenBodyBatch;
    },
  };
  lastReport = result;

  // L4 folds the selector's per-function direct-path list into the same
  // ratchet as post-claim build/verify/legality demotions. Prefix the stable
  // selector reason so pre-claim and post-claim buckets cannot collide.
  // The general propagation pass deliberately starts optimistically so it
  // can discover recursive arithmetic. For linear, expose only the recursive
  // SCC entries that the checker-backed certifier has independently proved;
  // this avoids widening unrelated unannotated selection while giving the
  // selector and from-ast one shared, concrete recursive ABI.
  const {
    identityContext,
    recursiveTypeEvidence,
    evidenceChecker,
    selection,
    recursiveTypeMap,
    ownerIndex,
    countedStringAppends,
  } = prepared;
  for (const owner of ownerIndex.owners) unitIdByDeclaration.set(owner.declaration, owner.ownerUnitId);
  for (const slot of buildLinearIrLegacySlotAdapters(ownerIndex, legacySlotInputs)) {
    const owner = identityContext.declarationByUnitId.get(slot.ownerUnitId);
    if (!owner) {
      return linearOwnerInvariant(
        "missing-unit-declaration",
        `linear IR legacy slot ${slot.ownerUnitId} has no exact source declaration`,
      );
    }
    legacySlots.push(slot);
    slotByDeclaration.set(owner, slot);
    bindUnitFunc(slot);
  }
  const ownerByUnitId = new Map(ownerIndex.owners.map((owner) => [owner.ownerUnitId, owner] as const));
  const ownersByLegacyName = new Map<string, LinearIrSourceOwner[]>();
  for (const owner of ownerIndex.owners) {
    const sameName = ownersByLegacyName.get(owner.legacyName);
    if (sameName) sameName.push(owner);
    else ownersByLegacyName.set(owner.legacyName, [owner]);
  }
  const rejectionLocationForOwner = (owner: LinearIrSourceOwner): LinearIrRejectionLocation => {
    const terminal = identityContext.terminalByUnitId.get(owner.ownerUnitId);
    const source = terminal
      ? identityContext.inventory.sources.find((candidate) => candidate.id === terminal.sourceId)
      : undefined;
    if (!terminal || !source || terminal.id !== owner.ownerUnitId) {
      return linearOwnerInvariant(
        "unit-record-mismatch",
        `linear IR rejection ${owner.ownerUnitId} has no exact source/unit location`,
      );
    }
    return {
      sourceId: source.id,
      sourceKey: source.sourceKey,
      unitId: terminal.id,
      file: source.originalFileName,
      line: terminal.line,
      column: terminal.column,
    };
  };
  const recordRejection = (owner: LinearIrSourceOwner, rejection: LinearIrRejection): void => {
    requireLinearOwnerPair(owner, rejection.func);
    // Keep the long-standing selector/bucket projection byte-compatible. A
    // post-claim typed failure carries its canonical outcome and exact source
    // unit, so diagnostics do not collapse when the public rejection is made.
    const located =
      rejection.outcome && !rejection.location
        ? { ...rejection, location: rejectionLocationForOwner(owner) }
        : rejection;
    rejected.push(located);
    ownerEvidence.push({
      outcome: "rejected",
      ownerUnitId: owner.ownerUnitId,
      legacyName: owner.legacyName,
      rejection: located,
    });
  };
  for (const fallback of selection.fallbacks ?? []) {
    const owner = requireUniqueLinearOwner(ownersByLegacyName, fallback.name, "fallback");
    recordRejection(owner, {
      func: fallback.name,
      reason: `select:${fallback.reason}`,
      detail: fallback.detail,
    });
  }
  if (selection.funcs.size === 0) return result;

  const claimedDecls: {
    ownerUnitId: IrUnitId;
    legacyName: string;
    declaration: ts.FunctionDeclaration;
    exported: boolean;
  }[] = [];
  for (const name of selection.funcs) {
    const owner = requireUniqueLinearOwner(ownersByLegacyName, name, "function claim");
    const ownerUnitId = owner.ownerUnitId;
    const declaration = owner?.declaration;
    if (
      !owner ||
      !declaration ||
      !ts.isFunctionDeclaration(declaration) ||
      !declaration.body ||
      !declaration.name ||
      declaration.name.text !== name
    ) {
      return linearOwnerInvariant(
        "unit-record-mismatch",
        `linear IR function claim ${ownerUnitId} does not resolve to its exact named declaration`,
      );
    }
    requireLinearOwnerPair(owner, name);
    const exported = declaration.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    claimedDecls.push({ ownerUnitId, legacyName: name, declaration, exported });
  }
  if (claimedDecls.length === 0) return result;

  // Cross-function calls: from-ast resolves a top-level callee through
  // `calleeTypes`. The WasmGC integration seeds it from the Phase-2 TypeMap;
  // slice L1 seeds it by FIXPOINT instead — a successful build contributes
  // its own signature (`main.params[].type` / `main.resultTypes[0]`), and
  // functions that failed ONLY on a not-yet-known callee are retried with
  // the enriched map. Bounded by the claim count (each round must compile
  // at least one new function to continue).
  type LinearIrSignature = { params: readonly IrType[]; returnType: IrType | null };
  const declaredSignaturesByUnitId = new Map<IrUnitId, LinearIrSignature>();
  const signaturesByUnitId = new Map<IrUnitId, LinearIrSignature>();
  const built = new Map<IrUnitId, IrFunction>();
  const countedPlansByUnitId = new Map<IrUnitId, readonly IrCountedStringAppendLoweringPlan[]>();
  const preparedCountedOwnerUnitIds = new Set(
    [...prepared.countedStringAppends.values()].map((plan) => plan.ownerUnitId),
  );
  const lastFailure = new Map<IrUnitId, LinearIrRejection>();
  let pending = claimedDecls;
  // Pre-seed `calleeTypes` from effective TS/JSDoc annotations and, only for
  // certified recursive SCC members, the evidence TypeMap. The same entries
  // are passed as from-ast overrides so declaration lowering and recursive
  // call lowering cannot derive different signatures.
  for (const { ownerUnitId, legacyName: name, declaration: decl } of claimedDecls) {
    try {
      const evidence = recursiveTypeMap.get(name);
      const params = decl.parameters.map((param, index) => {
        const annotated = effectiveIrParamTypeNode(param);
        if (annotated) {
          if (ts.isFunctionTypeNode(annotated)) {
            const signature = irClosureSignatureFromFunctionTypeNode(annotated);
            if (!signature) throw new Error(`linear-ir: unsupported callable parameter of ${name}`);
            return { kind: "callable", signature } as IrType;
          }
          return typeNodeToIr(annotated, `pre-seed param of ${name}`);
        }
        return latticeEvidenceToIr(evidence?.params[index], `pre-seed param of ${name}`);
      });
      const returnNode = effectiveIrReturnTypeNode(decl);
      const returnType =
        returnNode?.kind === ts.SyntaxKind.VoidKeyword
          ? null
          : returnNode
            ? typeNodeToIr(returnNode, `pre-seed return of ${name}`)
            : latticeEvidenceToIr(evidence?.returnType, `pre-seed return of ${name}`);
      const signature = { params, returnType };
      declaredSignaturesByUnitId.set(ownerUnitId, signature);
      signaturesByUnitId.set(ownerUnitId, signature);
    } catch {
      // Non-primitive or unresolved signatures stay on the existing
      // build-fixpoint/demotion path.
    }
  }

  for (let round = 0; round <= claimedDecls.length && pending.length > 0; round++) {
    const next: typeof pending = [];
    let progressed = false;

    for (const owner of pending) {
      const { ownerUnitId, legacyName: name, declaration: decl, exported } = owner;
      try {
        const { calleeTypes, directCallTargets } = projectLinearCalleeSignaturesToLegacy(
          signaturesByUnitId,
          ownerByUnitId,
        );
        // The shared from-ast, as for WasmGC. The narrowed linear resolver exposes the landed L2 vec/aggregate and L3
        // string shapes; every other representation-dependent family still throws a typed IrUnsupportedError and demotes.
        const { main, lifted, countedStringAppendPlans } = lowerFunctionAstToIr(decl, {
          ...checkerWithScalarProof(evidenceChecker),
          oracle: prepared.oracle,
          exported,
          funcName: name,
          ownerUnitId,
          identityContext,
          countedStringAppends,
          calleeTypes,
          directCalls: collectIrDirectCallLoweringPlans(decl, ownerUnitId, directCallTargets),
          paramTypeOverrides: declaredSignaturesByUnitId.get(ownerUnitId)?.params,
          returnTypeOverride: declaredSignaturesByUnitId.get(ownerUnitId)?.returnType,
          resolver,
          allocRegistry,
        });
        requireLinearOwnerPair(owner, main.name);

        // Slice 1 lowers into PRE-ASSIGNED slots only; a build that
        // synthesizes lifted closures needs fresh slots (the WasmGC
        // integration's synthesized-func path) — demote until closures are
        // in linear scope.
        if (lifted.length > 0) {
          lastFailure.set(ownerUnitId, { func: name, reason: "lifted-closures" });
          progressed = true; // terminal — do not retry
          continue;
        }

        const verifyErrors = verifyIrFunction(main);
        if (verifyErrors.length > 0) {
          lastFailure.set(ownerUnitId, { func: name, reason: "verify", detail: verifyErrors[0]?.message });
          progressed = true; // terminal
          continue;
        }

        // The linear legality gate (#2954) — the capability predicate the
        // spec prescribes. Reject BEFORE lowering so an unsupported surface
        // is a bucketed demotion, not a lowering throw.
        const legality = verifyIrBackendLegality(main, "linear");
        if (legality.length > 0) {
          lastFailure.set(ownerUnitId, {
            func: name,
            reason: `illegal:${bucketFromLegalityMessage(legality[0]!.message)}`,
            detail: legality[0]?.message,
          });
          progressed = true; // terminal
          continue;
        }

        built.set(ownerUnitId, main);
        if (countedStringAppendPlans?.length) {
          countedPlansByUnitId.set(ownerUnitId, countedStringAppendPlans);
        }
        signaturesByUnitId.set(ownerUnitId, {
          params: main.params.map((p) => p.type),
          returnType: main.resultTypes.length > 0 ? main.resultTypes[0]! : null,
        });
        lastFailure.delete(ownerUnitId);
        progressed = true;
      } catch (e) {
        rethrowLinearOwnerInvariant(e);
        // (#6793) Only a typed Unsupported demotes to the linear DIRECT path.
        // An IrInvariantError or untyped throw (a bare TypeError) is a compiler
        // bug: classified as the WasmGC lane does, it fails the compile.
        const outcome = classifyIrFailure(e, "build");
        if (outcome.kind === "invariant") {
          const detail = `linear-ir: IR build of ${name} hit invariant ${outcome.code}: ${outcome.detail}`;
          throw new IrInvariantError(outcome.code, outcome.stage, detail, e);
        }
        // A "call to unknown function" may resolve in a later round once
        // the callee's signature lands in `signaturesByUnitId` — keep it pending.
        lastFailure.set(ownerUnitId, { func: name, reason: "build", detail: outcome.detail, outcome });
        next.push(owner);
      }
    }

    pending = next;
    if (!progressed) break; // fixpoint: nothing new compiled or terminally rejected
  }

  for (const ownerUnitId of preparedCountedOwnerUnitIds) {
    if (!built.has(ownerUnitId)) {
      const failure = lastFailure.get(ownerUnitId);
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `linear-ir: prepared counted-string owner ${ownerUnitId} did not build${
          failure?.detail ? `: ${failure.detail}` : failure?.reason ? `: ${failure.reason}` : ""
        }`,
      );
    }
  }

  const plannedFunctions = claimedDecls.flatMap(({ ownerUnitId }) => {
    const fn = built.get(ownerUnitId);
    return fn ? [fn] : [];
  });
  // Encoding is part of acceptance, not something an accepted emitter may
  // discover. Analyze once, preserve exact SSA allocation evidence, and ask
  // the shared runtime encoding contract before freezing any owner/provider
  // demand. No caller allocation policy runs until the retained batch exists.
  const plannedModule = { functions: plannedFunctions };
  const candidateAllocationFacts = prepareLinearAllocationFacts(plannedModule, allocRegistry);
  const candidateAllocationsById = new Map(candidateAllocationFacts.allocations.map((fact) => [fact.id, fact]));
  const stringDeclinedOwners = new Set<IrUnitId>();
  const declineStringOwner = (fn: IrFunction, detail: string): void => {
    if (preparedCountedOwnerUnitIds.has(fn.unitId)) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "resolve",
        `linear-ir: prepared counted-string owner ${fn.unitId} failed string preparation: ${detail}`,
      );
    }
    built.delete(fn.unitId);
    stringDeclinedOwners.add(fn.unitId);
    lastFailure.set(fn.unitId, {
      func: fn.name,
      reason: "build",
      detail,
      outcome: classifyIrFailure(new IrUnsupportedError("string-evidence-unsupported", "resolve", detail), "resolve"),
    });
  };
  for (const fn of plannedFunctions) {
    try {
      built.set(fn.unitId, prepareLinearStringCapabilities(fn, candidateAllocationsById));
    } catch (error) {
      if (!(error instanceof LinearStringEncodingUnsupportedError)) throw error;
      declineStringOwner(fn, error.message);
    }
  }
  // A retained owner must not silently lose a demanded source callee. Close
  // refusals transitively before preparing the retained runtime manifest.
  let declinedCaller: boolean;
  do {
    declinedCaller = false;
    for (const fn of built.values()) {
      let dependency: IrUnitId | undefined;
      forEachLinearIrInstruction(fn, (instr) => {
        if (
          instr.kind === "call" &&
          instr.target.binding.kind === "unit" &&
          stringDeclinedOwners.has(instr.target.binding.unitId)
        ) {
          dependency ??= instr.target.binding.unitId;
        }
      });
      if (dependency === undefined) continue;
      declineStringOwner(fn, `linear-ir: string capability depends on declined source owner ${dependency}`);
      declinedCaller = true;
    }
  } while (declinedCaller);
  const retainedFunctions = plannedFunctions.flatMap((fn) => {
    const retained = built.get(fn.unitId);
    return retained ? [retained] : [];
  });
  const retainedAllocationIds = new Set<AllocSiteId>();
  for (const fn of retainedFunctions) {
    forEachLinearIrInstruction(fn, (instr) => {
      if (instr.alloc !== undefined) retainedAllocationIds.add(instr.alloc);
    });
  }
  const allocationFacts = {
    registry: candidateAllocationFacts.registry,
    allocations: candidateAllocationFacts.allocations.filter((fact) => retainedAllocationIds.has(fact.id)),
  };
  const preparedIntrinsic = prepareLinearIntrinsicFunctions(retainedFunctions, sourceFile.fileName);
  const preparedStringRepeat = prepareLinearStringRepeatFunctions(
    ctx,
    preparedIntrinsic.functions,
    prepared,
    countedPlansByUnitId,
  );
  const preparedFunctions = preparedStringRepeat.functions;
  // Candidates are not public evidence yet. A provider/authentication or Wasm
  // lowering failure below means the exact terminal owner did not compile, so
  // publishing its pre-lowering receipt would turn preparation into a false
  // acceptance signal.
  const preparedCountedStringAppendReceiptCandidates = preparedStringRepeat.receipts;
  for (const fn of preparedFunctions) built.set(fn.unitId, fn);
  irModule = { functions: preparedFunctions };

  const rejectionByOwner = new Map(lastFailure);
  for (const evidence of ownerEvidence) {
    if (evidence.outcome === "rejected") rejectionByOwner.set(evidence.ownerUnitId, evidence.rejection);
  }
  const terminalByOwner = new Map(
    identityContext.inventory.terminalUnits.map((terminal) => [terminal.id, terminal] as const),
  );
  const sourceById = new Map(identityContext.inventory.sources.map((source) => [source.id, source] as const));
  const batchOwners = projectFrozenIrBodyOwnerCensus({
    rows: ownerIndex.owners.map((owner) => {
      const terminal = terminalByOwner.get(owner.ownerUnitId);
      const source = terminal ? sourceById.get(terminal.sourceId) : undefined;
      if (!terminal || !source) {
        throw new IrInvariantError(
          "selection-preparation-mismatch",
          "resolve",
          `linear-ir: owner ${owner.ownerUnitId} has no complete source/terminal projection`,
        );
      }
      return {
        ownerUnitId: owner.ownerUnitId,
        sourceId: source.id,
        sourceKey: source.sourceKey,
        legacyName: owner.legacyName,
        terminalKind: terminal.kind,
        observedKind: terminal.observedKind,
      };
    }),
    builtOwnerIds: new Set(built.keys()),
    rejections: rejectionByOwner,
  });
  const sourceId = requireIrPlanningSourceId(identityContext, sourceFile);
  const sourceRecord = sourceById.get(sourceId);
  if (!sourceRecord) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "resolve",
      `linear-ir: prepared source ${sourceId} is absent from the identity inventory`,
    );
  }
  frozenBodyBatch = prepareLinearIrBodyBatch({
    module: irModule,
    owners: batchOwners,
    allocationFacts,
    runtime: {
      manifest: preparedIntrinsic.manifest,
      providers: preparedIntrinsic.providers,
    },
    countedStringReceipts: preparedCountedStringAppendReceiptCandidates.map((receipt) => ({
      siteId: receipt.siteId,
      ownerUnitId: receipt.plan.ownerUnitId,
      sourceId: receipt.plan.sourceId,
      finalInstructionDigest: receipt.finalInstructionDigest,
    })),
    producer: {
      backend: "linear",
      policy: allocationPolicy.id,
      source: { sourceId, sourceKey: sourceRecord.sourceKey, fileName: sourceFile.fileName },
      version: "l0-p1-v1",
      representation: "linear-ir",
      boundaries: Object.freeze([
        "frontend-preparation-remains-linear-specific",
        "wasmgc-production-consumer-not-yet-routed",
        "program-abi-and-whole-program-transaction-remain-outside-l0-p1",
      ]),
    },
  });
  irModule = frozenBodyBatch.module;
  memoryPlan = planLinearMemoryFromFrozenFacts(irModule, frozenBodyBatch.allocationFacts, allocationPolicy);
  bindMemoryPlan(memoryPlan);
  preflightLinearBackendResources(ctx, irModule, memoryPlan);

  let consumedBodies: ReturnType<typeof consumeFrozenIrBodyBatchWithFactories<LoweredInstr[], ValType>>;
  try {
    consumedBodies = consumeFrozenIrBodyBatchWithFactories<LoweredInstr[], ValType>({
      batch: frozenBodyBatch,
      backend: "linear",
      factories: {
        resolver,
        moduleSession: ctx.mod,
        makeTypeConverter: (fn) => linearValueTypeConverter(resolver, fn.name),
        makeEmitter: () =>
          new LinearEmitter({
            resolveRuntimeOperation: (operation) => resolveLinearRuntimeOperation(ctx, operation),
            stringRuntime: resolver,
          }),
      },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const preparedOwner = [...preparedCountedOwnerUnitIds].find((ownerUnitId) => detail.includes(ownerUnitId));
    if (preparedOwner && detail.includes("failed during lowering")) {
      const lowerDetail = detail.split(" failed during lowering: ").at(-1) ?? detail;
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "lower",
        `linear-ir: prepared counted-string owner ${preparedOwner} failed after reservation: ${lowerDetail}`,
      );
    }
    throw error;
  }
  const consumedByOwner = new Map(consumedBodies.map((entry) => [entry.ownerUnitId, entry] as const));

  for (const owner of claimedDecls) {
    const { ownerUnitId, legacyName: name } = owner;
    const consumed = consumedByOwner.get(ownerUnitId);
    if (!consumed) {
      const failure = lastFailure.get(ownerUnitId);
      if (failure) recordRejection(owner, failure);
      continue;
    }
    {
      const main = consumed.func;
      const body = { ...consumed.lowered, body: neutralToGc(consumed.lowered.body) };
      const emitter = consumed.emitter as LinearEmitter;
      requireLinearOwnerPair(owner, body.name);
      const vecScratchLocals = new Set(emitter.getVecScratchLocalIndices());
      const wasmLocals = body.locals.flatMap((local) =>
        local.slots.map((type, slot) => ({
          name: slot === 0 ? local.name : `${local.name}$${slot}`,
          type,
        })),
      );
      const locals = wasmLocals.map((local, index) => {
        const absoluteIndex = main.params.length + index;
        if (!vecScratchLocals.has(absoluteIndex)) return local;
        return { name: `$linear_vec_ptr_${index}`, type: { kind: "i32" as const } };
      });
      const stackOperations = stackFrameOperations(memoryPlan, name);
      if (stackOperations) {
        const markLocal = body.params.flatMap((param) => param.slots).length + locals.length;
        locals.push({ name: "$linear_stack_mark", type: { kind: "i32" } });
        instrumentLinearStackFrame(
          body.body,
          markLocal,
          resolveLinearRuntimeOperation(ctx, stackOperations.mark),
          resolveLinearRuntimeOperation(ctx, stackOperations.restore),
        );
      }
      funcs.set(ownerUnitId, {
        name: body.name,
        typeIdx: resolver.internFuncType({
          kind: "func",
          params: body.params.flatMap((param) => [...param.slots]),
          results: body.results.flatMap((result) => [...result]),
        }),
        locals,
        body: body.body,
        exported: body.exported,
      });
      compiled.push(name);
      ownerEvidence.push({ outcome: "compiled", ownerUnitId, legacyName: name });
    }
  }

  const compiledOwnerUnitIds = new Set(funcs.keys());
  for (const receipt of preparedCountedStringAppendReceiptCandidates) {
    const identity = requireValidPreparedCountedStringAppendReceipt(receipt);
    if (!compiledOwnerUnitIds.has(identity.ownerUnitId)) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "lower",
        `linear-ir: prepared counted-string receipt has no compiled owner ${identity.ownerUnitId}`,
      );
    }
  }
  preparedCountedStringAppendReceipts = preparedCountedStringAppendReceiptCandidates;

  if (readEnv("JS2WASM_LINEAR_IR_DEBUG") === "1") {
    console.error("[linear-ir] compiled:", JSON.stringify(compiled));
    console.error("[linear-ir] rejected:", JSON.stringify(result.rejected, null, 1));
  }
  return result;
}

export const compileLinearIr = compileLinearIrFunctions;

/**
 * Narrow compatibility projection for the still-name-keyed `from-ast`
 * signature option. Canonical signature/fixpoint state remains keyed by unit
 * ID; colliding labels are omitted rather than selecting either source unit.
 */
function projectLinearCalleeSignaturesToLegacy(
  signaturesByUnitId: ReadonlyMap<IrUnitId, { params: readonly IrType[]; returnType: IrType | null }>,
  ownerByUnitId: ReadonlyMap<IrUnitId, LinearIrSourceOwner>,
): {
  calleeTypes: ReadonlyMap<string, { params: readonly IrType[]; returnType: IrType | null }>;
  directCallTargets: ReadonlyMap<string, IrDirectCallTarget>;
} {
  const candidates = new Map<
    string,
    { owner: LinearIrSourceOwner; signature: { params: readonly IrType[]; returnType: IrType | null } }[]
  >();
  for (const [unitId, signature] of signaturesByUnitId) {
    const owner = ownerByUnitId.get(unitId);
    if (!owner) {
      return linearOwnerInvariant(
        "missing-planning-owner",
        `linear IR signature ${unitId} has no validated source owner`,
      );
    }
    const existing = candidates.get(owner.legacyName);
    const candidate = { owner, signature };
    if (existing) existing.push(candidate);
    else candidates.set(owner.legacyName, [candidate]);
  }

  const calleeTypes = new Map<string, { params: readonly IrType[]; returnType: IrType | null }>();
  const directCallTargets = new Map<string, IrDirectCallTarget>();
  for (const [legacyName, matches] of candidates) {
    if (matches.length !== 1) continue;
    const { owner, signature } = matches[0]!;
    calleeTypes.set(legacyName, signature);
    directCallTargets.set(legacyName, {
      target: irUnitFuncRef({ unitId: owner.ownerUnitId, name: legacyName }),
      signature,
    });
  }
  return { calleeTypes, directCallTargets };
}

function latticeEvidenceToIr(type: LatticeType | undefined, context: string): IrType {
  if (type?.kind === "f64") return irVal({ kind: "f64" });
  if (type?.kind === "bool") return irVal({ kind: "i32", boolean: true });
  if (type?.kind === "string") return { kind: "string" };
  throw new Error(`linear-ir: ${context} has no certified scalar type`);
}

function overlayCertifiedCheckerTypes(
  checker: ts.TypeChecker,
  overrides: ReadonlyMap<ts.Node, ts.Type>,
): ts.TypeChecker {
  if (overrides.size === 0) return checker;
  return new Proxy(checker, {
    get(target, property) {
      if (property === "getTypeAtLocation") {
        return (node: ts.Node): ts.Type => overrides.get(node) ?? target.getTypeAtLocation(node);
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * Stable ratchet bucket from a legality error message. The message shapes
 * come from `legality.ts` (`linearInstrError` / `linearValTypeError`):
 *   "linear backend does not support IR instruction 'X' …" → `instr-X`
 *   "linear backend does not support ValType 'K'"          → `valtype-K`
 *   "linear backend does not support const 'K'"            → `const-K`
 */
function bucketFromLegalityMessage(message: string): string {
  const instr = /IR instruction '([^']+)'/.exec(message);
  if (instr) return `instr-${instr[1]}`;
  const valtype = /ValType '([^']+)'/.exec(message);
  if (valtype) return `valtype-${valtype[1]}`;
  const constKind = /const '([^']+)'/.exec(message);
  if (constKind) return `const-${constKind[1]}`;
  return "other";
}

function resolveLinearImportFunc(
  ctx: LinearContext,
  module: string,
  field: string,
  resolveRuntimeFunc: (name: string) => number,
): number {
  if (module === "env" && field === "number_toString") return resolveRuntimeFunc("number_toString");
  let funcIdx = 0;
  for (const imported of ctx.mod.imports) {
    if (imported.desc.kind !== "func") continue;
    if (imported.module === module && imported.name === field) return funcIdx;
    funcIdx++;
  }
  throw new Error(`linear-ir: imported function '${module}.${field}' missing`);
}

function authenticatePreparedLinearStringRepeatProvider(ctx: LinearContext, prepared: PreparedLinearIrOverlay): number {
  if (prepared.requiresStringRepeat) {
    if (!prepared.reservationReceipt) {
      throw new Error("linear-ir: counted string.repeat has no exact early reservation receipt");
    }
    if (readEnv("JS2WASM_TEST_TAMPER_LINEAR_COUNTED_REPEAT_RESERVATION") === "1") {
      const provider = prepared.reservationReceipt.reservation.provider;
      const originalName = provider.name;
      provider.name = `${originalName}$tampered`;
      try {
        return authenticateLinearStringRepeatReservationReceipt(
          ctx.mod,
          prepared.reservationReceipt,
          prepared.sourceFile,
          prepared,
        );
      } finally {
        provider.name = originalName;
      }
    }
    return authenticateLinearStringRepeatReservationReceipt(
      ctx.mod,
      prepared.reservationReceipt,
      prepared.sourceFile,
      prepared,
    );
  }
  const reservation = linearStringRepeatReservation(ctx.mod);
  if (!reservation) throw new Error("linear-ir: string.repeat provider was not reserved before user slots");
  return authenticateLinearStringRepeatProvider(ctx.mod, reservation);
}

function resolvePreparedLinearStringRepeatProvider(
  ctx: LinearContext,
  prepared: PreparedLinearIrOverlay,
  provider?: IrFuncRef,
): number {
  if (!provider || provider.binding.kind !== "intrinsic" || provider.binding.symbol !== IR_STRING_REPEAT_FN) {
    throw new Error("linear-ir: string.repeat has no exact prepared provider");
  }
  return authenticatePreparedLinearStringRepeatProvider(ctx, prepared);
}

/**
 * The linear resolver: required name/table methods plus the L2 fixed-f64-vec,
 * aggregate/refcell subsets and the L3 i32-pointer string representation.
 * Other optional shape hooks remain absent — see the module header.
 */
function makeLinearIrResolver(
  ctx: LinearContext,
  helperStartFuncIdx: number,
  prepared: PreparedLinearIrOverlay,
): {
  resolver: IrLowerResolver & IrFromAstResolver;
  helpers: LinearIrHelper[];
  bindMemoryPlan(plan: LinearMemoryPlan): void;
  bindUnitFunc(slot: LinearIrLegacySlotAdapter): void;
} {
  const helpers: LinearIrHelper[] = [];
  const helperByShape = new Map<string, number>();
  const objects = new Map<string, LinearObjectLowering>();
  const refCells = new Map<string, LinearRefCellLowering>();
  const f64IrType = irVal({ kind: "f64" });
  const provisionalF64VectorLayout = planLinearVectorLayout(f64IrType);
  const unitFuncSlotById = new Map<IrUnitId, LinearIrLegacySlotAdapter>();
  let memoryPlan: LinearMemoryPlan | undefined;

  const resolveRuntimeFunc = (name: string): number => {
    // Runtime functions were appended before user-slot pre-assignment. Scan
    // the actual defined-function table so a source function with a reserved
    // helper-like name cannot shadow the runtime entry in funcMap.
    const localIdx = ctx.mod.functions.findIndex((func) => func.name === name);
    if (localIdx < 0) throw new Error(`linear-ir: runtime helper '${name}' missing`);
    return ctx.numImportFuncs + localIdx;
  };

  const resolveImportFunc = (module: string, field: string): number =>
    resolveLinearImportFunc(ctx, module, field, resolveRuntimeFunc);

  const bindUnitFunc = (slot: LinearIrLegacySlotAdapter): void => {
    const previous = unitFuncSlotById.get(slot.ownerUnitId);
    if (
      previous !== undefined &&
      (previous.funcIdx !== slot.funcIdx ||
        previous.legacyName !== slot.legacyName ||
        previous.slotName !== slot.slotName)
    ) {
      throw new Error(`linear-ir: source unit '${slot.ownerUnitId}' was bound to multiple function slots`);
    }
    unitFuncSlotById.set(slot.ownerUnitId, slot);
  };

  const ensureAggregateHelper = (
    layout: LinearRecordLayoutPlan,
    allocate: LinearRuntimeOperation,
    fields: readonly { readonly name: string; readonly type: ValType; readonly offset: number }[],
  ): number => {
    const key = `${layout.id}:${linearRuntimeOperationKey(allocate)}`;
    const cached = helperByShape.get(key);
    if (cached !== undefined) return cached;

    const funcIdx = helperStartFuncIdx + helpers.length;
    const name = `__linear_ir_aggregate_new_${helpers.length}`;
    const typeIdx = internLinearFuncType(ctx, {
      kind: "func",
      params: fields.map((field) => field.type),
      results: [{ kind: "i32" }],
    });
    helpers.push({ funcIdx, name, typeIdx, fields, layout, allocate });
    helperByShape.set(key, funcIdx);
    ctx.funcMap.set(name, funcIdx);
    return funcIdx;
  };

  const allocationFor = (layoutId: string, alloc?: AllocSiteId): LinearAllocationSitePlan | undefined => {
    const plan = memoryPlan;
    if (!plan) return undefined;
    if (alloc !== undefined) {
      const allocation = plan.allocation(alloc);
      if (!allocation) throw new Error(`linear-ir: allocation site ${alloc as number} is absent from the plan`);
      if (allocation.layoutId !== layoutId) {
        throw new Error(
          `linear-ir: allocation site ${alloc as number} planned '${allocation.layoutId}', expected '${layoutId}'`,
        );
      }
      return allocation;
    }
    return plan.allocationsForLayout(layoutId)[0];
  };

  const plannedOperation = (
    layout: Parameters<typeof defaultOperationsForLayout>[0],
    allocation: LinearAllocationSitePlan | undefined,
    predicate: (operation: LinearRuntimeOperation) => boolean,
    label: string,
  ): LinearRuntimeOperation => {
    const operation = (allocation?.operations ?? defaultOperationsForLayout(layout)).find(predicate);
    if (!operation) throw new Error(`linear-ir: plan has no ${label} operation for '${layout.id}'`);
    return operation;
  };

  const linearFieldType = (storage: LinearStorageKind): ValType | null => {
    if (storage === "f64") return { kind: "f64" };
    if (storage === "i32" || storage === "pointer") return { kind: "i32" };
    return null;
  };

  const f64VecHandle = (alloc?: AllocSiteId): IrVecLowering & LinearVecLowering => {
    const layout = memoryPlan?.layoutForVector(f64IrType) ?? provisionalF64VectorLayout;
    const allocation = allocationFor(layout.id, alloc);
    const allocate = plannedOperation(
      layout,
      allocation,
      (operation) => operation.family === "vector" && operation.operation === "allocate",
      "vector allocation",
    );
    const initializeElement = plannedOperation(
      layout,
      allocation,
      (operation) => operation.family === "vector" && operation.operation === "initialize-element",
      "vector element initialization",
    );
    return {
      valueType: { kind: "i32" },
      vecStructTypeIdx: 0,
      lengthFieldIdx: 0,
      dataFieldIdx: 0,
      arrayTypeIdx: 0,
      elementValType: { kind: "f64" },
      linearMemory: { allocation, layout, allocate, initializeElement },
    };
  };

  const resolver: IrLowerResolver & IrFromAstResolver = {
    resolveFunc(ref: IrFuncRef): number {
      switch (ref.binding.kind) {
        case "unit": {
          const slot = unitFuncSlotById.get(ref.binding.unitId);
          if (slot === undefined) {
            throw new Error(`linear-ir: no function slot for source unit '${ref.binding.unitId}' (${ref.name})`);
          }
          return slot.funcIdx;
        }
        case "import":
          return resolveImportFunc(ref.binding.module, ref.binding.field);
        case "runtime":
          return resolveRuntimeFunc(ref.binding.symbol);
        case "intrinsic": {
          const symbol = ref.binding.symbol;
          if (symbol === IR_STRING_REPEAT_FN) {
            return authenticatePreparedLinearStringRepeatProvider(ctx, prepared);
          }
          // #2956 L3: resolve from-ast's abstract choices onto canonical linear runtimes.
          if (symbol === IR_STRING_COMPARE_FN) return resolveRuntimeFunc("__str_cmp");
          if (
            symbol === LINEAR_IR_STRING_CHAR_AT_FN ||
            symbol === LINEAR_IR_STRING_CHAR_CODE_AT_FN ||
            symbol === LINEAR_IR_STRING_APPEND_ASCII_FN ||
            symbol === "__str_slice" ||
            symbol === "__arr_get" ||
            symbol === "__arr_len" ||
            symbol === FMOD_EARLY_MAGNITUDE_FN ||
            symbol === FMOD_FN
          ) {
            return resolveRuntimeFunc(symbol === FMOD_EARLY_MAGNITUDE_FN ? FMOD_FN : symbol);
          }
          // (#2956 L2) Vec mutation is an abstract element-store request. On
          // linear it maps to the canonical grow-on-OOB array runtime.
          if (symbol.startsWith(IR_VEC_ELEM_SET_PREFIX) || symbol.startsWith(VEC_ELEM_SET_PREFIX)) {
            return resolveRuntimeFunc("__arr_set");
          }
          throw new Error(`linear-ir: unsupported intrinsic '${symbol}' (${ref.name})`);
        }
        case "support":
          throw new Error(`linear-ir: support binding '${ref.binding.bindingId}' is outside the claimed scope`);
      }
    },
    resolveGlobal(ref: IrGlobalRef): number {
      throw new Error(
        `linear-ir: symbolic global binding '${ref.binding.bindingId}' is outside the claimed scope (${ref.name})`,
      );
    },
    resolveType(ref: IrTypeRef): number {
      // Landed linear shapes resolve through their dedicated handles; symbolic
      // module type refs remain outside the claimed surface.
      throw new Error(
        `linear-ir: symbolic type binding '${ref.binding.bindingId}' is outside the claimed scope (${ref.name})`,
      );
    },
    internFuncType(def: FuncTypeDef): number {
      return internLinearFuncType(ctx, def);
    },
    // #2956 L3: every linear string is the direct backend's canonical i32
    // arena pointer. The four string.* ops route through the same runtime
    // helpers/data-segment registry as direct AST codegen.
    resolveString(): ValType {
      return { kind: "i32" };
    },
    stringIsExternref(): boolean {
      return false;
    },
    hasHostNumberToString(): boolean {
      return ctx.mod.functions.some((func) => func.name === "number_toString");
    },
    stringMethodPlan(method: string, argCount: number) {
      return planStringMethod("linear", method, argCount);
    },
    emitStringConst(value: string, alloc?: AllocSiteId): readonly Instr[] {
      const plan = memoryPlan;
      const layout = plan?.layouts.find((candidate) => candidate.kind === "string") ?? planLinearStringLayout();
      if (layout.kind !== "string") throw new Error("linear-ir: invalid string layout");
      const allocation = allocationFor(layout.id, alloc);
      const operation = plannedOperation(
        layout,
        allocation,
        (candidate) => candidate.family === "string" && candidate.operation === "materialize-data",
        "string materialization",
      );
      if (!plan || !allocation?.dataSegmentId) {
        throw new Error("linear-ir: string literal is absent from the completed memory plan");
      }
      bindLinearStringRuntime(plan, { intrinsic: "constant", alloc });
      const segment = plan.requireDataSegment(allocation.dataSegmentId);
      return linearStringLiteralInstrs(ctx, value, resolveLinearRuntimeOperation(ctx, operation), segment.bytes);
    },
    emitStringConcat(alloc?: AllocSiteId, mode: IrStringConcatMode = "immutable"): readonly Instr[] {
      const layout = memoryPlan?.layouts.find((candidate) => candidate.kind === "string") ?? planLinearStringLayout();
      if (layout.kind !== "string") throw new Error("linear-ir: invalid string layout");
      const allocation = allocationFor(layout.id, alloc);
      const operation = plannedOperation(
        layout,
        allocation,
        (candidate) => candidate.family === "string" && candidate.operation === "concatenate",
        "string concatenation",
      );
      if (!memoryPlan) throw new Error("linear-ir: string concatenation has no completed memory plan");
      bindLinearStringRuntime(memoryPlan, { intrinsic: "concat", alloc });
      if (mode === "owned-append") {
        return [{ op: "call", funcIdx: resolveRuntimeFunc(LINEAR_IR_STRING_APPEND_ASCII_FN) }];
      }
      return [{ op: "call", funcIdx: resolveLinearRuntimeOperation(ctx, operation) }];
    },
    emitStringRepeat(
      _alloc?: AllocSiteId,
      _inputEncoding?: IrStringEncoding,
      provider?: IrFuncRef,
      _countedStringAppendTripCount?: number,
    ): readonly Instr[] {
      return [
        {
          op: "call",
          funcIdx: resolvePreparedLinearStringRepeatProvider(ctx, prepared, provider),
        },
      ];
    },
    emitStringEquals(): readonly Instr[] {
      return [{ op: "call", funcIdx: resolveRuntimeFunc("__str_eq") }];
    },
    emitStringLen(inputEncoding?: IrStringEncoding): readonly Instr[] {
      if (!memoryPlan) throw new Error("linear-ir: string length has no completed memory plan");
      bindLinearStringRuntime(memoryPlan, { intrinsic: "length", inputEncoding });
      return [{ op: "call", funcIdx: resolveRuntimeFunc("__str_length_utf16") }];
    },
    emitStringCharAt(alloc?: AllocSiteId, inputEncoding?: IrStringEncoding): readonly Instr[] {
      if (!memoryPlan) throw new Error("linear-ir: string charAt has no completed memory plan");
      bindLinearStringRuntime(memoryPlan, { intrinsic: "char-at", alloc, inputEncoding });
      return [{ op: "call", funcIdx: resolveRuntimeFunc(LINEAR_IR_STRING_CHAR_AT_FN) }];
    },
    emitStringCharCodeAt(inputEncoding?: IrStringEncoding): readonly Instr[] {
      if (!memoryPlan) throw new Error("linear-ir: string charCodeAt has no completed memory plan");
      bindLinearStringRuntime(memoryPlan, { intrinsic: "char-code-at", inputEncoding });
      return [{ op: "call", funcIdx: resolveRuntimeFunc(LINEAR_IR_STRING_CHAR_CODE_AT_FN) }];
    },
    resolveObject(shape: IrObjectShape, alloc?: AllocSiteId): LinearObjectLowering | null {
      const layout = memoryPlan?.layoutForObjectShape(shape);
      if (!layout) throw new Error("linear-ir: object layout is absent from the completed memory plan");
      const allocation = allocationFor(layout.id, alloc);
      const allocate = plannedOperation(
        layout,
        allocation,
        (operation) => operation.family === "memory" && operation.operation === "allocate",
        "record allocation",
      );
      const key = `${layout.id}:${linearRuntimeOperationKey(allocate)}`;
      const cached = objects.get(key);
      if (cached) return cached;

      const fields = shape.fields.map((field, fieldIdx) => {
        const memory = layout.fields.find((candidate) => candidate.name === field.name);
        if (!memory) throw new Error(`linear-ir: object layout has no field '${field.name}'`);
        const type = linearFieldType(memory.storage);
        if (!type)
          throw new Error(`linear-ir: object field '${field.name}' has unsupported '${memory.storage}' storage`);
        return {
          name: field.name,
          fieldIdx,
          offset: memory.offset,
          type,
        };
      });
      const newFuncIdx = ensureAggregateHelper(layout, allocate, fields);
      const byName = new Map(fields.map((field) => [field.name, field]));
      const lowering: LinearObjectLowering = {
        typeIdx: 0,
        fieldIdx(name: string): number {
          const field = byName.get(name);
          if (!field) throw new Error(`linear-ir: object shape has no field '${name}'`);
          return field.fieldIdx;
        },
        linearMemory: {
          allocation,
          layout,
          allocate,
          newFuncIdx,
          fieldCount: fields.length,
          field(name: string): LinearMemoryFieldLowering {
            const field = byName.get(name);
            if (!field) throw new Error(`linear-ir: object shape has no field '${name}'`);
            return field;
          },
        },
      };
      objects.set(key, lowering);
      return lowering;
    },
    resolveRefCell(inner: ValType, alloc?: AllocSiteId): IrRefCellLowering | null {
      if (inner.kind !== "i32" && inner.kind !== "f64") return null;
      const layout = memoryPlan?.layoutForRefCell(irVal(inner));
      if (!layout) throw new Error("linear-ir: ref-cell layout is absent from the completed memory plan");
      const allocation = allocationFor(layout.id, alloc);
      const allocate = plannedOperation(
        layout,
        allocation,
        (operation) => operation.family === "memory" && operation.operation === "allocate",
        "ref-cell allocation",
      );
      const key = `${layout.id}:${linearRuntimeOperationKey(allocate)}`;
      const cached = refCells.get(key);
      if (cached) return cached;
      const value = layout.fields.find((field) => field.name === "value");
      if (!value) throw new Error("linear-ir: ref-cell layout has no value field");
      const memoryValue: LinearMemoryFieldLowering = { offset: value.offset, type: inner };
      const newFuncIdx = ensureAggregateHelper(layout, allocate, [
        { name: "value", type: inner, offset: value.offset },
      ]);
      const lowering: LinearRefCellLowering = {
        typeIdx: 0,
        fieldIdx: 0,
        linearMemory: { layout, allocate, newFuncIdx, value: memoryValue },
      };
      refCells.set(key, lowering);
      return lowering;
    },
    resolveVec(valType: ValType): IrVecLowering | null {
      return valType.kind === "i32" ? f64VecHandle() : null;
    },
    resolveVecForElement(elementValType: ValType, alloc?: AllocSiteId): IrVecLowering | null {
      return elementValType.kind === "f64" ? f64VecHandle(alloc) : null;
    },
    resolveVecValueTypeForElement(elementValType: ValType): ValType | null {
      return elementValType.kind === "f64" ? { kind: "i32" } : null;
    },
    resolveVecOutOfBoundsConst(elementValType: ValType) {
      return elementValType.kind === "f64" ? { kind: "f64" as const, value: 0 } : null;
    },
    isVecValueExpression(expr: ts.Expression): boolean {
      try {
        const type = ctx.checker.getNonNullableType(ctx.checker.getTypeAtLocation(expr));
        if (!ctx.checker.isArrayType(type)) return false;
        const [element] = ctx.checker.getTypeArguments(type as ts.TypeReference);
        return element !== undefined && (element.flags & ts.TypeFlags.NumberLike) !== 0;
      } catch {
        return false;
      }
    },
  };

  return {
    resolver,
    helpers,
    bindUnitFunc,
    bindMemoryPlan(plan: LinearMemoryPlan): void {
      if (memoryPlan) throw new Error("linear-ir: memory plan already bound");
      memoryPlan = plan;
    },
  };
}

/** Map a symbolic plan operation to the existing linear runtime helper. */
function linearRuntimeFunctionName(operation: LinearRuntimeOperation): string | undefined {
  if (operation.family === "vector") {
    if (operation.operation === "resolve-forwarding") return "__arr_resolve";
    if (operation.allocationClass !== "arena" || operation.elementStorage !== "f64") return undefined;
    if (operation.operation === "allocate") return "__arr_new";
    if (operation.operation === "initialize-element") return LINEAR_IR_VEC_INIT_F64_FN;
    // The existing checked store realizes the distinct symbolic grow operation.
    if (operation.operation === "grow") return "__arr_set";
    return undefined;
  }
  if (operation.family === "memory" && operation.operation === "allocate") {
    if (operation.allocationClass === "arena") return "__malloc";
    if (operation.allocationClass === "stack") return "__linear_stack_alloc";
  }
  if (operation.family === "string" && operation.allocationClass === "arena" && operation.elementStorage === "i8") {
    if (operation.operation === "materialize-data") return "__str_from_data";
    if (operation.operation === "concatenate") return "__str_concat";
  }
  if (operation.family === "stack") {
    if (operation.operation === "mark") return "__linear_stack_mark";
    if (operation.operation === "restore") return "__linear_stack_restore";
  }
  return undefined;
}

/** Bind a symbolic plan operation to the existing linear runtime adapter. */
function resolveLinearRuntimeOperation(ctx: LinearContext, operation: LinearRuntimeOperation): number {
  const name = linearRuntimeFunctionName(operation);
  if (!name) throw new Error(`linear-ir: no runtime binding for '${linearRuntimeOperationKey(operation)}'`);
  const localIdx = ctx.mod.functions.findIndex((func) => func.name === name);
  if (localIdx < 0) throw new Error(`linear-ir: runtime helper '${name}' missing`);
  if (operation.family === "vector" && operation.operation === "resolve-forwarding") {
    const type = ctx.mod.types[ctx.mod.functions[localIdx]!.typeIdx];
    if (
      type?.kind !== "func" ||
      type.params.length !== 1 ||
      type.results.length !== 1 ||
      type.params[0]!.kind !== "i32" ||
      type.results[0]!.kind !== "i32"
    ) {
      linearBackendResourceInvariant("defined runtime helper '__arr_resolve' must have signature (i32)->i32");
    }
  }
  return ctx.numImportFuncs + localIdx;
}

function stackFrameOperations(
  plan: LinearMemoryPlan,
  ownerFunction: string,
): { readonly mark: LinearRuntimeOperation; readonly restore: LinearRuntimeOperation } | null {
  const allocation = plan.allocations.find(
    (candidate) => candidate.ownerFunction === ownerFunction && candidate.allocationClass === "stack",
  );
  if (!allocation) return null;
  const mark = allocation.operations.find(
    (operation) => operation.family === "stack" && operation.operation === "mark",
  );
  const restore = allocation.operations.find(
    (operation) => operation.family === "stack" && operation.operation === "restore",
  );
  if (!mark || !restore) throw new Error(`linear-ir: stack allocation in '${ownerFunction}' lacks frame operations`);
  return { mark, restore };
}

function instrumentLinearStackFrame(
  body: Instr[],
  markLocal: number,
  markFuncIdx: number,
  restoreFuncIdx: number,
): void {
  const restore: Instr[] = [
    { op: "local.get", index: markLocal },
    { op: "call", funcIdx: restoreFuncIdx },
  ];
  const visit = (instrs: Instr[]): void => {
    for (let index = instrs.length - 1; index >= 0; index--) {
      const instr = instrs[index]!;
      if (instr.op === "return") {
        instrs.splice(index, 0, ...restore.map((item) => ({ ...item })));
      } else if (instr.op === "block" || instr.op === "loop") {
        visit(instr.body);
      } else if (instr.op === "if") {
        visit(instr.then);
        if (instr.else) visit(instr.else);
      } else if (instr.op === "try") {
        visit(instr.body);
        for (const clause of instr.catches) visit(clause.body);
        if (instr.catchAll) visit(instr.catchAll);
      }
    }
  };
  visit(body);
  body.unshift({ op: "call", funcIdx: markFuncIdx }, { op: "local.set", index: markLocal });
}

/** Materialize a deferred constructor after every user function slot exists. */
export function materializeLinearIrHelper(ctx: LinearContext, helper: LinearIrHelper): WasmFunction {
  if (helper.layout.size.kind !== "constant") {
    throw new Error(`linear-ir: aggregate helper '${helper.name}' requires a constant-size record`);
  }
  const totalSize = helper.layout.size.bytes;
  const pointerLocal = helper.fields.length;
  const body: Instr[] = [
    { op: "i32.const", value: totalSize },
    { op: "call", funcIdx: resolveLinearRuntimeOperation(ctx, helper.allocate) },
    { op: "local.tee", index: pointerLocal },
    { op: "i32.const", value: LINEAR_GENERIC_OBJECT_TAG },
    { op: "i32.store8", align: 0, offset: helper.layout.typeTagOffset },
    { op: "local.get", index: pointerLocal },
    { op: "i32.const", value: totalSize - helper.layout.headerBytes },
    { op: "i32.store", align: 2, offset: helper.layout.payloadSizeOffset },
  ];
  helper.fields.forEach((field, paramIndex) => {
    body.push({ op: "local.get", index: pointerLocal }, { op: "local.get", index: paramIndex });
    if (field.type.kind === "i32") {
      body.push({ op: "i32.store", align: 2, offset: field.offset });
    } else if (field.type.kind === "f64") {
      body.push({ op: "f64.store", align: 3, offset: field.offset });
    } else {
      throw new Error(`linear-ir: aggregate helper cannot store '${field.type.kind}' field '${field.name}'`);
    }
  });
  body.push({ op: "local.get", index: pointerLocal });
  return {
    name: helper.name,
    typeIdx: helper.typeIdx,
    locals: [{ name: "$aggregate_ptr", type: { kind: "i32" } }],
    body,
    exported: false,
  };
}

function internLinearFuncType(ctx: LinearContext, def: FuncTypeDef): number {
  const sameValType = (a: ValType, b: ValType): boolean =>
    a.kind === b.kind && (a as { typeIdx?: number }).typeIdx === (b as { typeIdx?: number }).typeIdx;
  for (let i = 0; i < ctx.mod.types.length; i++) {
    const type = ctx.mod.types[i]!;
    if (type.kind !== "func") continue;
    if (type.params.length !== def.params.length || type.results.length !== def.results.length) continue;
    if (
      type.params.every((param, index) => sameValType(param, def.params[index]!)) &&
      type.results.every((result, index) => sameValType(result, def.results[index]!))
    ) {
      return i;
    }
  }
  const typeIdx = ctx.mod.types.length;
  ctx.mod.types.push(def);
  return typeIdx;
}

function linearValueTypeConverter(resolver: IrLowerResolver, funcName: string): TypeConverter<ValType> {
  return {
    backend: "linear",
    convertType(type: IrType): readonly ValType[] {
      if (type.kind === "val") return [type.val];
      if (type.kind === "string" || type.kind === "vec") return [{ kind: "i32" }];
      if (type.kind === "object" && resolver.resolveObject?.(type.shape)) return [{ kind: "i32" }];
      if (type.kind === "boxed") {
        const inner = asVal(type.inner);
        if (inner && resolver.resolveRefCell?.(inner)) return [{ kind: "i32" }];
      }
      throw new Error(`linear-ir: cannot carry IR type '${type.kind}' in ${funcName}`);
    },
  };
}
