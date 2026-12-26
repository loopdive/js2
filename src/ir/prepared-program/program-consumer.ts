// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3518 package C — the backend consumer of the production `PreparedIrProgram`
// (package A's schema, acceptance and emission types), in ONE module so that
// every authority is module-private:
//
//   acceptPreparedIrProgram(program, options)  →  PreparedIrBackendAcceptance
//   emitAcceptedIrProgram(accepted)            →  EmittedPreparedIrProgram
//
// Acceptance decides everything that can be known before emission, in order:
// A's complete validator (a self-check, #7380); exact backend/target runtime projection selection;
// in-program body closure of every unit call on the PHYSICAL functions of that
// projection; the backend's own legality verdict per body; and the complete
// source-free physical setup plan (imports, globals, slots, exports with their
// index space, startup adapter, exception tag). Anything this increment cannot
// materialize is a located typed `unsupported` here — never a smaller module
// later. The plan is deep-frozen; the copy exposed for evidence cannot change
// what emission builds.
//
// Emission takes one argument and builds the physical setup itself. The
// acceptance token is consumed exactly once; the `accepted`,
// `emission-started` and `emitted` observations are raised only from this
// module — `emitted` only after construction succeeded — so no caller can
// forge, repeat or skip a phase. C owns these three phases; A emits `prepared`.
//
// Physical allocation is owned by the Wasm module reservation ledger. This
// consumer imports no source frontend, checker or legacy CodegenContext.

import { forEachPreparedIrInstruction } from "../runtime/prepared-instructions.js";
import {
  planNativeInvocationRequirements,
  type NativeInvocationRequirements,
} from "../program/native-invocation-requirements.js";
import { deriveNativeRealmRequirements, type NativeRealmRequirements } from "../program/native-realm-requirements.js";
import {
  prepareNativeProgramStringInput,
  reserveNativeProgramFoundation,
  reserveNativeRealmKernel,
  reserveExceptionReader,
  nativeRealmReservationInventory,
  fillNativeRealmResources,
  requireCompletedNativeRuntimeSlots,
  type EmittedNativeRealmSlots,
} from "../../backend/wasmgc/program/native-realm.js";
import type { NativeSourceObjectFunction } from "../../backend/wasmgc/resources/native-source-objects.js";
import {
  reserveNativeInvocationResources,
  nativeInvocationFunctions,
  fillNativeInvocationResources,
} from "../../backend/wasmgc/resources/native-invocation.js";
import { bindRealmReads, nativeSourceClosureCallableBindings } from "./program-native-invocation.js";
import { fillOwnedFrame, reservePreparedFrames } from "./program-frames.js";
import { sameValTypes } from "../../wasm/physical/function-types.js";
import { fillNumberBuffers, reserveNumberBuffers } from "./program-number-buffers.js";
import { reserveSealedClasses, type SealedClassTypes } from "./program-sealed-classes.js";
import { fillF64Leaves, reserveF64LeafStorage } from "./program-f64-leaves.js";
import { lowerLibraryFunction } from "../self-hosted-ir.js";
import {
  reserveNativeStringValueResources,
  nativeStringValueReservationInventory,
  publishNativeStringValueOutput,
  fillNativeStringValueResources,
  requireCompletedNativeStringValues,
  preparedNativeStringResolver,
  type NativeStringValueReservationInput,
} from "../../backend/wasmgc/program/native-string-values.js";
import { ownsNativeStrings } from "../program/native-string-value-demands.js";
import { reserveNativeRefCells } from "../../backend/wasmgc/resources/native-ref-cells.js";
import {
  prepareNativeSourceClosureInput,
  beginNativeSourceClosureEmission,
  bindNativeSourceClosureUnits,
  nativeSourceClosureValueType,
  nativeSourceClosureResolver,
  fillPreparedPrimaryUnit,
  requireCompletedNativeSourceClosures,
  type NativeSourceClosureEmission,
} from "./program-native-invocation.js";
import type { NativeSourceClosureRequirements } from "../program/native-source-closure-requirements.js";
import { freezePreparedIrRuntimeValue, preparedIrDataMismatch } from "../program/data.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import {
  reserveNativeStringLiteralResources,
  nativeStringLiteralReservationInventory,
  fillNativeStringLiteralResources,
  requireCompletedNativeStringLiterals,
  type NativeStringLiteralReservations,
  type NativeStringLiteralTypeReservations,
} from "../../backend/wasmgc/resources/native-string-literals.js";
import {
  reserveNativeNumberFormatResources,
  requireNativeNumberFormatReservations,
  nativeNumberFormatReservationInventory,
  fillNativeNumberFormatResources,
  requireCompletedNativeNumberFormat,
  numberToStringFunction,
  type NativeNumberFormatResourceRow,
} from "../../backend/wasmgc/resources/native-number-format.js";
import { buildInlineNativeStringLiteral } from "../../runtime/wasmgc/values/string-literal-bodies.js";
import {
  deriveNativeNumberFormatRequirements,
  assertNativeNumberFormatRequirementsCurrent,
  type NativeNumberFormatRequirements,
} from "../program/native-number-format-requirements.js";
import { numberFormatRadixSupportDeclarations } from "../program/formatter-support.js";
import { prepareIrRuntimeManifest } from "../intrinsic-support.js";
import type { PreparedIrRuntimeManifest, PreparedIrFunction } from "../runtime/contracts/prepared.js";
import { compareNativeResourceDeclarationShape } from "../../backend/wasmgc/resources/native-resource-declarations.js";
import { indexPhysicalTypes, physicalTypeDefinition } from "../../wasm/physical/type-layout.js";
import {
  exportedThrough,
  moduleBoundaryReceipt,
  type ModuleBoundary,
  type ModuleBoundaryReceipt,
} from "../../backend/wasmgc/program/module-boundary.js";
import {
  reserveNativeVectorHelpers,
  fillNativeVectorHelper,
  nativeVectorPhysicalType,
  nativeVectorTypeIndices,
  resolveNativeVector,
  resolveNativeVectorForElement,
  type NativeVectorTypeReservations,
} from "../../backend/wasmgc/resources/native-vectors.js";
import {
  PhysicalModuleReservations,
  type CallableReservation,
  type FunctionReservation,
  type GlobalReservation,
  type GlobalImportReservation,
  type TypeReservation,
} from "../../wasm/physical/module-reservations.js";
import type { PhysicalModulePrefix } from "../../wasm/physical/module-prefix.js";
import { irGlobalBindingKey, irTypeBindingKey } from "../abi-bindings.js";
import { verifyIrBackendLegality } from "../backend/legality.js";
import { NeutralEmitter } from "../backend/neutral-emitter.js";
import { irCallableBindingKey } from "../callable-bindings.js";
import { emissionFailed } from "../program/errors.js";
import type { IrBindingId, IrUnitId } from "../identity.js";
import { lowerIrFunctionBody, wasmValueTypeConverter, type IrLowerResolver } from "../lower.js";
import { namedFunction } from "../core/nodes.js";
import type { IrFuncRef, IrFunction, IrGlobalRef } from "../nodes.js";
import { realmCopySlots } from "../../backend/wasmgc/program/realm-copies.js";
import { ProgramAbiMap, type ProgramAbiFinalIndex } from "./program-abi.js";
import { observePreparedIrProgram } from "./program-observation.js";
import {
  nativeErrorOwner,
  planPhysicalSetup,
  plannedNativeCallBindings,
  type PhysicalSetupPlan,
  type PhysicalSignatureType,
} from "./program-physical-plan.js";
import {
  fillProgramStart,
  reserveProgramStart,
  libraryRole,
  type LibraryLink,
  type ProgramStart,
} from "./program-startup-adapter.js";
import {
  locatedFailure,
  PreparedIrProgramInvariantError,
  type AcceptedPreparedIrProgram,
  type EmittedPreparedIrProgram,
  type PreparedIrBackendAcceptance,
  type PreparedIrBackendOptions,
  type PreparedIrProgram,
  type PreparedIrProgramRuntimeProjection,
} from "./program.js";
import { createEmptyModule, type ValType, type WasmFunction, type WasmModule } from "../types.js";
import type { LoweredInstr, NeutralInstr } from "../../wasm/model/neutral-instructions.js";

// ---------------------------------------------------------------------------
// Module-private authority
// ---------------------------------------------------------------------------

interface AcceptanceRecord {
  readonly physical: PhysicalSetupPlan;
  /** Exact issued dependencies; never deep-clone the native-value plan. */
  readonly nativeStrings?: NativeStringValueReservationInput;
  readonly nativeNumberFormat?: AcceptedNativeNumberFormat;
  readonly sourceClosures?: NativeSourceClosureRequirements;
  readonly nativeInvocation?: NativeInvocationRequirements;
  readonly nativeRealm?: NativeRealmRequirements;
}
interface AcceptedNativeNumberFormat {
  readonly requirements: NativeNumberFormatRequirements;
  readonly support: PreparedIrRuntimeManifest;
  readonly body: PreparedIrFunction;
}
/** Only this module can mint acceptance or retain its issued dependencies. */
const acceptances = new WeakMap<AcceptedPreparedIrProgram, AcceptanceRecord>();
/** Acceptances whose emission has begun (successfully or not); each may begin once. */
const emissions = new WeakSet<AcceptedPreparedIrProgram>();
export interface EmittedSupportFunctionReceipt {
  readonly key: string;
  readonly index: number;
}
interface EmissionObservation {
  readonly physical: PhysicalSetupPlan;
  readonly realm?: EmittedNativeRealmSlots;
  readonly vectorTypes: readonly number[];
  readonly reservations: PhysicalModuleReservations;
  readonly functions: readonly FunctionReservation[];
  readonly support: readonly EmittedSupportFunctionReceipt[];
  readonly boundary?: ModuleBoundaryReceipt;
  readonly libraryStart: readonly number[];
  readonly bindings: ReadonlyMap<IrBindingId, ProgramAbiFinalIndex>;
}
/** Private completed-emission evidence; reservation capabilities never escape. */
const startupAdapters = new WeakMap<EmittedPreparedIrProgram, EmissionObservation>();

function programInvariant(code: PreparedIrProgramInvariantError["code"], detail: string): never {
  throw new PreparedIrProgramInvariantError(code, `program consumer: ${detail}`);
}

function selectProjection(
  program: PreparedIrProgram,
  options: PreparedIrBackendOptions,
): PreparedIrProgramRuntimeProjection | undefined {
  return program.runtime.find(
    (projection) => projection.backend === options.backend && projection.target === options.target,
  );
}

/** Exact option data: optional physical policies are retained only when supplied. */
function canonicalOptions(options: PreparedIrBackendOptions): PreparedIrBackendOptions {
  const standalone = options.target === "standalone";
  const base = {
    backend: options.backend,
    target: options.target,
    ...(options.exceptionKindExport === true ? { exceptionKindExport: true } : {}),
    sharedExceptionTag: options.sharedExceptionTag,
    utf8Storage: options.utf8Storage,
    ...(standalone ? { stringConcatEmptyIdentity: options.stringConcatEmptyIdentity ?? true } : {}),
    sourceMap: options.sourceMap,
    moduleName: options.moduleName,
    ...(standalone && options.mapTruthinessSites ? { mapTruthinessSites: true as const } : {}),
    ...(standalone && options.mapCallTargetSites ? { mapCallTargetSites: true as const } : {}),
    ...(options.numberFormat === undefined
      ? {}
      : {
          numberFormat: Object.freeze({ integerBeforeScratch: options.numberFormat.integerBeforeScratch }),
        }),
  };
  return Object.freeze(options.linear === undefined ? base : { ...base, linear: Object.freeze({ ...options.linear }) });
}

/** Retain the canonical formatter preparation. */
function prepareNativeNumberFormat(
  program: PreparedIrProgram,
  options: PreparedIrBackendOptions,
  projection: PreparedIrProgramRuntimeProjection,
): AcceptedNativeNumberFormat | undefined {
  if (options.target !== "standalone" || !program.runtimeSupport?.batches.length) return undefined;
  const integerBeforeScratch = options.numberFormat?.integerBeforeScratch;
  if (typeof integerBeforeScratch !== "boolean")
    programInvariant("invalid-prepared-data", "formatter support requires its resolved integer policy");
  const requirements = deriveNativeNumberFormatRequirements({ program, projection, integerBeforeScratch });
  if (!requirements) programInvariant("invalid-prepared-data", "formatter support has no actual demand");
  const literalOwners = new Set<string>();
  for (const use of requirements.literals) {
    const instruction = use.instruction;
    const key = JSON.stringify([use.allocation, instruction.value]);
    if (
      literalOwners.has(key) ||
      Object.hasOwn(instruction, "storage") ||
      Object.hasOwn(instruction, "materializer") ||
      instruction.value.length > 10000
    )
      programInvariant("invalid-prepared-data", "formatter support literal lacks a unique bounded inline owner");
    literalOwners.add(key);
  }
  const support = prepareIrRuntimeManifest({
    functions: [requirements.batch.implementation.body],
    sourceFile: "<stdlib:__sh_num_toString_radix>",
    policy: projection.prepared.manifest.policy,
    includeEmpty: true,
  });
  const body = support.functions[0];
  if (support.functions.length !== 1 || !body || body.asyncPlan || body.asyncRuntime)
    programInvariant("invalid-prepared-data", "formatter preparation must retain one synchronous support body");
  // Frozen in place at creation, so emission lowers exactly the body acceptance planned from, without a snapshot.
  // The manifest itself cannot be frozen (its `providers` is a live Map); the self-checks compare it with a fresh one.
  freezePreparedIrRuntimeValue(body);
  return Object.freeze({ requirements, support, body });
}

/**
 * Accept one complete program for one exact backend/target. Returns A's typed
 * located failure for a backend capability gap (`unsupported`) or a program
 * contradiction found at consumption time (`invariant`); throws
 * `PreparedIrProgramInvariantError` for defects that have no owning unit.
 */
export function acceptPreparedIrProgram(
  program: PreparedIrProgram,
  options: PreparedIrBackendOptions,
): PreparedIrBackendAcceptance {
  if (
    options.stringConcatEmptyIdentity !== undefined &&
    (typeof options.stringConcatEmptyIdentity !== "boolean" || options.target !== "standalone")
  )
    programInvariant(
      "invalid-prepared-data",
      "string output options require the standalone target and a resolved boolean",
    );
  if (
    options.numberFormat !== undefined &&
    (options.target !== "standalone" ||
      options.numberFormat === null ||
      typeof options.numberFormat !== "object" ||
      Object.keys(options.numberFormat).length !== 1 ||
      !Object.hasOwn(options.numberFormat, "integerBeforeScratch") ||
      typeof options.numberFormat.integerBeforeScratch !== "boolean")
  ) {
    programInvariant(
      "invalid-prepared-data",
      "number formatter options require the standalone target and one resolved boolean",
    );
  }
  if (options.linear !== undefined && options.backend !== "linear") {
    programInvariant("invalid-prepared-data", `linear physical options were supplied for backend ${options.backend}`);
  }
  const runtime = selectProjection(program, options);
  if (!runtime) {
    const available = program.runtime.map((projection) => `${projection.backend}:${projection.target}`).join(", ");
    const unitId = program.ir.functions[0]?.unitId ?? program.inventory.terminalUnits[0]?.id;
    if (!unitId) programInvariant("invalid-prepared-data", "program carries no unit to locate a projection failure");
    return locatedFailure(program, unitId, {
      kind: "unsupported",
      code: "body-shape-rejected",
      stage: "build",
      detail: `program has no ${options.backend}:${options.target} runtime projection (available: ${available || "none"})`,
    });
  }

  // The physical functions of the selected projection are what gets lowered.
  const bodies = new Map<IrUnitId, IrFunction>(runtime.prepared.functions.map((fn) => [fn.unitId, fn] as const));
  for (const fn of runtime.prepared.functions) {
    let missing: string | undefined;
    const check = (ref: IrFuncRef, what: string): void => {
      if (missing === undefined && ref.binding.kind === "unit" && !bodies.has(ref.binding.unitId)) {
        missing = `${what} unit body ${ref.binding.unitId}, which the ${options.backend}:${options.target} projection does not carry`;
      }
    };
    forEachPreparedIrInstruction(fn, (instruction) => {
      const named = namedFunction(instruction);
      if (named) check(named, instruction.kind === "closure.new" ? "captures" : "calls");
    });
    if (missing !== undefined) {
      return locatedFailure(program, fn.unitId, {
        kind: "invariant",
        code: "unknown-function-ref",
        stage: "resolve",
        detail: `body ${fn.unitId} ${missing}`,
      });
    }
  }

  // One lowering writes the neutral program of both backends.
  for (const fn of runtime.prepared.functions) {
    const errors = verifyIrBackendLegality(fn, "wasmgc");
    if (errors.length > 0) {
      return locatedFailure(program, fn.unitId, {
        kind: "unsupported",
        code: "body-shape-rejected",
        stage: "build",
        detail: `${options.backend}:${options.target} cannot lower body ${fn.unitId}: ${errors.map((error) => error.message).join("; ")}`,
      });
    }
  }

  const sourceClosures =
    options.target === "standalone" ? prepareNativeSourceClosureInput(program, runtime) : undefined;
  const nativeInvocation =
    sourceClosures && planNativeInvocationRequirements(sourceClosures, { utf8Storage: options.utf8Storage === true });
  const standalone = options.target === "standalone";
  const nativeRealm = standalone ? deriveNativeRealmRequirements(program, runtime, sourceClosures) : undefined;
  const nativeStrings = ownsNativeStrings(options)
    ? prepareNativeProgramStringInput(program, runtime, options, nativeInvocation, nativeRealm)
    : undefined;
  if (nativeStrings && "kind" in nativeStrings) return nativeStrings;
  const nativeNumberFormat = prepareNativeNumberFormat(program, options, runtime);
  const physical = planPhysicalSetup(program, options, runtime, nativeStrings, nativeNumberFormat);
  if (physical.kind !== "planned") return physical;

  const accepted = Object.freeze({
    kind: "accepted",
    program,
    options: canonicalOptions(options),
    runtime,
  }) as unknown as AcceptedPreparedIrProgram;
  acceptances.set(
    accepted,
    Object.freeze({
      physical: physical.plan,
      ...(nativeStrings ? { nativeStrings } : {}),
      ...(nativeNumberFormat ? { nativeNumberFormat } : {}),
      ...(sourceClosures ? { sourceClosures } : {}),
      ...(nativeInvocation ? { nativeInvocation } : {}),
      ...(nativeRealm ? { nativeRealm } : {}),
    }),
  );
  observePreparedIrProgram({ phase: "accepted", program, backend: options.backend, target: options.target });
  return accepted;
}

/** True only for an acceptance minted by `acceptPreparedIrProgram` in this process. */
export function isAuthenticAcceptedIrProgram(value: unknown): value is AcceptedPreparedIrProgram {
  return typeof value === "object" && value !== null && acceptances.has(value as AcceptedPreparedIrProgram);
}

/**
 * The physical plan acceptance derived, for evidence tools. It is the same
 * deep-frozen object emission reads, so it cannot be changed from outside.
 */
export function acceptedPhysicalSetupPlan(accepted: AcceptedPreparedIrProgram): PhysicalSetupPlan {
  const record = acceptances.get(accepted);
  if (!record)
    programInvariant("invalid-transaction-capability", "acceptance was not produced by acceptPreparedIrProgram");
  return record.physical;
}

/** (#8016) The start-up function, and the guard of a module that keeps its life cycle, this emission constructed. */
export function emittedModuleBoundary(emitted: EmittedPreparedIrProgram): ModuleBoundaryReceipt | undefined {
  return startupAdapters.get(emitted)?.boundary;
}

/** Function index of the startup adapter this emission constructed, if any. */
export function emittedStartupAdapterIndex(emitted: EmittedPreparedIrProgram): number | undefined {
  return emittedModuleBoundary(emitted)?.startup;
}

/** (#8635) What the startup adapter of a program on a library calls before the program's own units. */
export function emittedLibraryStart(emitted: EmittedPreparedIrProgram): readonly number[] {
  return startupAdapters.get(emitted)?.libraryStart ?? [];
}

/** Exact non-source helper bodies, authenticated against the completed module. */
export function emittedSupportFunctionReceipts(
  emitted: EmittedPreparedIrProgram,
): readonly EmittedSupportFunctionReceipt[] {
  const record = startupAdapters.get(emitted);
  if (!record) programInvariant("invalid-transaction-capability", "emission was not produced by this consumer");
  for (const token of record.functions) record.reservations.assertCompletedReservation(token);
  if (record.functions.length !== emitted.module.functions.length)
    emissionFailed("completed emission function census changed");
  return record.support;
}

/** The exact accepted plan used by this authenticated completed emission. */
export function emittedPhysicalSetupPlan(emitted: EmittedPreparedIrProgram): PhysicalSetupPlan {
  const record = startupAdapters.get(emitted);
  if (!record) programInvariant("invalid-transaction-capability", "emission was not produced by this consumer");
  emittedSupportFunctionReceipts(emitted);
  return record.physical;
}

/** The layout audit of the ledger that built this emission (the physical-module validator stage). */
export function verifyEmittedLayout(emitted: EmittedPreparedIrProgram): void {
  const record = startupAdapters.get(emitted);
  if (!record) programInvariant("invalid-transaction-capability", "emission was not produced by this consumer");
  record.reservations.verifyLayout();
}

/** (#8710) The module of this emission as the beginning of another. */
export function emittedModulePrefix(emitted: EmittedPreparedIrProgram): PhysicalModulePrefix {
  const record = startupAdapters.get(emitted);
  if (!record) programInvariant("invalid-transaction-capability", "emission was not produced by this consumer");
  return record.reservations.prefix();
}

/** (#7354 O1) The completed realm slots of an authenticated emission, or `undefined` when it has no realm. */
export function emittedNativeRealmSlots(emitted: EmittedPreparedIrProgram): EmittedNativeRealmSlots | undefined {
  const record = startupAdapters.get(emitted);
  if (!record) programInvariant("invalid-transaction-capability", "emission was not produced by this consumer");
  return record.realm;
}

/** (#8369) The completed type slots of an authenticated emission's vector layouts, their shared base included. */
export function emittedVectorTypeIndices(emitted: EmittedPreparedIrProgram): readonly number[] {
  const record = startupAdapters.get(emitted);
  if (!record) programInvariant("invalid-transaction-capability", "emission was not produced by this consumer");
  return record.vectorTypes;
}

/** Final binding index observed at emission; does not authenticate later module mutations. */
export function emittedProgramBindingIndex(
  emitted: EmittedPreparedIrProgram,
  id: IrBindingId,
): ProgramAbiFinalIndex | undefined {
  return startupAdapters.get(emitted)?.bindings.get(id);
}

// ---------------------------------------------------------------------------
// Emission — one argument, internal source-free physical setup
// ---------------------------------------------------------------------------

/** A defined global's initial value. (#7354 H) The dynamic carrier's null is overwritten before any read. */
const DEFAULT_INITS: Partial<Record<ValType["kind"], NeutralInstr>> = {
  i32: { op: "i32.const", value: 0 },
  i64: { op: "i64.const", value: 0n },
  f32: { op: "f32.const", value: 0 },
  f64: { op: "f64.const", value: 0 },
  externref: { op: "value.null" },
};

function defaultInit(type: ValType): NeutralInstr[] {
  const init = DEFAULT_INITS[type.kind];
  return init ? [init] : emissionFailed(`no default initializer for global type ${type.kind}`);
}

/**
 * Emit one accepted program exactly once. Every physical resource is reserved
 * from the plan acceptance derived, the index space is frozen, A's ABI map is
 * sealed and bound to the reserved indices, every physical body is lowered
 * into its slot (all or nothing), startup and exports are materialized from
 * the plan, and the unit receipts are derived from the functions actually
 * present in the module. A forged or cloned acceptance, a second emission, or
 * a body that fails after acceptance is an invariant and nothing is returned.
 */
export function emitAcceptedIrProgram(
  accepted: AcceptedPreparedIrProgram,
  link?: LibraryLink,
): EmittedPreparedIrProgram {
  const plan = acceptedPhysicalSetupPlan(accepted);
  if (emissions.has(accepted)) programInvariant("invalid-transaction-capability", "acceptance was already emitted");
  emissions.add(accepted);
  const { program, options } = accepted;
  const backend = options.backend;
  observePreparedIrProgram({ phase: "emission-started", program, backend, target: options.target });
  let result: EmittedPreparedIrProgram;
  try {
    result = materializePhysicalProgram(accepted, plan, link);
  } catch (error) {
    if (error instanceof PreparedIrProgramInvariantError) throw error;
    return emissionFailed(
      `physical module construction failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  observePreparedIrProgram({ phase: "emitted", program, backend, target: options.target });
  return result;
}

/**
 * The accepted native inputs, with their ABI sealed before any allocation. The plan is a pure function of the accepted
 * program, options, projection and packs, none of which can change since, so only a planner that is not deterministic
 * can answer differently now: the self-checks plan once more.
 */
function prepareNativeEmission(accepted: AcceptedPreparedIrProgram, plan: PhysicalSetupPlan) {
  const { program, runtime } = accepted;
  const record = acceptances.get(accepted)!;
  if (preparedValidationEnabled()) {
    const { nativeStrings, nativeNumberFormat } = record;
    const replanned = planPhysicalSetup(program, accepted.options, runtime, nativeStrings, nativeNumberFormat);
    if (replanned.kind !== "planned" || preparedIrDataMismatch(replanned.plan, plan) !== undefined)
      emissionFailed("the accepted inputs no longer plan the accepted physical setup");
  }
  const native = plan.nativeStrings;
  let abi: ProgramAbiMap | undefined;
  if (native || plan.asyncFrames || plan.f64Leaves.length) {
    // Native supplemental ABI is accepted planning data, sealed before even
    // the first physical reservation. Reused semantic entries stay unchanged.
    abi = new ProgramAbiMap(program.inventory, program.derivedUnits);
    const entries = new Map(program.abi.entries.map((entry) => [entry.plan.id, entry.plan]));
    for (const entry of program.abi.entries) abi.plan(entry.plan);
    for (const row of [
      ...(native?.bindings ?? []).map((binding) => binding.entry),
      ...(plan.nativeNumberFormat?.bindings ?? []).map((binding) => binding.entry),
      ...plannedNativeCallBindings(plan).map((binding) => binding.entry),
      ...(plan.asyncFrames?.entries ?? []),
      ...plan.f64Leaves.map((leaf) => leaf.entry),
    ]) {
      const binding = { entry: row };
      const existing = entries.get(binding.entry.id);
      if (existing) {
        if (preparedIrDataMismatch(existing, binding.entry) !== undefined)
          emissionFailed("native binding contradicts an existing ABI entry");
      } else {
        abi.plan(binding.entry);
        entries.set(binding.entry.id, binding.entry);
      }
    }
    abi.sealPlan();
  }

  return { record, native, abi };
}

export type ConsumerReservation = CallableReservation | GlobalReservation | GlobalImportReservation | TypeReservation;
interface NativeReconciliationContext {
  readonly module: ReturnType<typeof createEmptyModule>;
  readonly reservations: PhysicalModuleReservations;
  readonly functionsByKey: Map<string, CallableReservation>;
  readonly globalsByKey: Map<string, GlobalReservation | GlobalImportReservation>;
  readonly resourcesByBinding: Map<IrBindingId, ConsumerReservation>;
  readonly typesByKey: Map<string, TypeReservation>;
}
/** Read actual owned module descriptors and populate the existing resolver maps. */
function reconcileNativeEmission(
  native: PhysicalSetupPlan["nativeStrings"] | PhysicalSetupPlan["nativeNumberFormat"],
  nativeRows: readonly NativeNumberFormatResourceRow[],
  context: NativeReconciliationContext,
  sharedTypes: ReadonlyMap<string, TypeReservation> = new Map(),
): Set<WasmFunction> {
  const { module, reservations, functionsByKey, globalsByKey, resourcesByBinding, typesByKey } = context;
  const nativeFunctions = new Set<WasmFunction>();
  if (native) {
    const rows = new Map(nativeRows.map((row) => [row.key, row]));
    if (rows.size !== nativeRows.length || rows.size !== native.resources.declarations.length)
      emissionFailed("native declaration/reservation population mismatch");
    const expectedOrder = native.resources.reservationSteps.flatMap((step) =>
      step.kind === "reserve" ? [step.resourceKey] : [],
    );
    if (
      preparedIrDataMismatch(
        nativeRows.map((row) => row.key),
        expectedOrder,
      ) !== undefined
    )
      emissionFailed("native inventory contradicts accepted reservation order");
    const typeTokens = new Map<string, TypeReservation>(sharedTypes);
    for (const row of nativeRows) {
      if (row.space === "type") {
        const prior = typeTokens.get(row.key);
        if (prior && prior !== row.reservation) emissionFailed("native type dependency has two owners");
        typeTokens.set(row.key, row.reservation);
      }
      if (row.space === "function") nativeFunctions.add(row.reservation.object);
    }
    const physicalTypes = indexPhysicalTypes(module.types);
    for (const declaration of native.resources.declarations) {
      const row = rows.get(declaration.key);
      if (!row || row.space !== declaration.space) emissionFailed("native declaration key/space mismatch");
      if (row.space === "type") {
        compareNativeResourceDeclarationShape(
          reservations,
          declaration,
          { key: row.key, space: "type", definition: row.reservation.object },
          typeTokens,
        );
      } else if (row.space === "global") {
        const { name, type, mutable } = row.reservation.object;
        compareNativeResourceDeclarationShape(
          reservations,
          declaration,
          { key: row.key, space: "global", header: { name, type, mutable } },
          typeTokens,
        );
      } else {
        const fn = row.reservation.object;
        const definition = physicalTypes.entries[fn.typeIdx]?.definition;
        if (!definition || definition.kind !== "func") emissionFailed("native function has no actual signature");
        compareNativeResourceDeclarationShape(
          reservations,
          declaration,
          {
            key: row.key,
            space: "function",
            name: fn.name,
            signature: { params: definition.params, results: definition.results },
          },
          typeTokens,
        );
      }
    }
    for (const binding of native.bindings) {
      const row = rows.get(binding.resourceKey);
      if (!row || binding.entry.slotPolicy !== "required" || binding.entry.slotSpace !== row.space)
        emissionFailed("native ABI binding has no matching reserved resource");
      const existing = resourcesByBinding.get(binding.entry.id);
      if (existing && existing !== row.reservation) emissionFailed("native ABI binding has two owners");
      resourcesByBinding.set(binding.entry.id, row.reservation);
      const ref = binding.reference;
      if (row.space === "function" && ref.kind === "func") {
        const key = irCallableBindingKey(ref.binding);
        const previous = functionsByKey.get(key);
        if (previous && previous !== row.reservation) emissionFailed("native callable reference has two owners");
        functionsByKey.set(key, row.reservation);
      } else if (row.space === "global" && ref.kind === "global") {
        const key = irGlobalBindingKey(ref.binding);
        const previous = globalsByKey.get(key);
        if (previous && previous !== row.reservation) emissionFailed("native global reference has two owners");
        globalsByKey.set(key, row.reservation);
      } else if (row.space === "type" && ref.kind === "type") {
        const key = irTypeBindingKey(ref.binding);
        const previous = typesByKey.get(key);
        if (previous && previous !== row.reservation) emissionFailed("native type reference has two owners");
        typesByKey.set(key, row.reservation);
      } else emissionFailed("native ABI reference has the wrong resource space");
    }
  }
  return nativeFunctions;
}

/** Snapshot the completed ABI using the existing successful-emission record. */
function recordEmissionObservation(
  result: EmittedPreparedIrProgram,
  plan: PhysicalSetupPlan,
  abi: ProgramAbiMap,
  reservations: PhysicalModuleReservations,
  { boundary, library, functions: startFunctions }: ProgramStart,
  sourceFunctions: readonly FunctionReservation[],
  supportFunctions: readonly FunctionReservation[],
  /** Functions of the library that this program has no use for. */
  unusedFunctions: readonly FunctionReservation[],
  realm: EmittedNativeRealmSlots | undefined,
  vectors: NativeVectorTypeReservations,
): EmittedPreparedIrProgram {
  const bindings: (readonly [IrBindingId, ProgramAbiFinalIndex])[] = [];
  for (const entry of abi.entries()) {
    const index = abi.resolveFinalIndex(entry.id);
    if (index) bindings.push(Object.freeze([entry.id, Object.freeze({ ...index })] as const));
  }
  const functions = [...sourceFunctions, ...supportFunctions, ...unusedFunctions, ...startFunctions];
  if (
    new Set(functions.map((token) => token.object)).size !== functions.length ||
    functions.length !== result.module.functions.length
  )
    emissionFailed("completed emission function ownership is not an exact partition");
  const support = supportFunctions.map((token) => {
    reservations.assertCompletedReservation(token);
    return Object.freeze({ key: token.key, index: reservations.physicalIndex(token) });
  });
  startupAdapters.set(
    result,
    Object.freeze({
      ...(boundary ? { boundary: moduleBoundaryReceipt(reservations, boundary) } : {}),
      libraryStart: library.map((token) => reservations.physicalIndex(token)),
      bindings: new Map(bindings),
      physical: plan,
      vectorTypes: nativeVectorTypeIndices(reservations, vectors),
      reservations,
      functions: Object.freeze(functions),
      support: Object.freeze(support),
      ...(realm ? { realm } : {}),
    }),
  );
  return result;
}

function physicalSignatureConverter(
  vectorTypes: NativeVectorTypeReservations,
  stringTypes: NativeStringLiteralTypeReservations | undefined,
  formatterScratch: NonNullable<PhysicalSetupPlan["nativeStrings"]>["formatterScratch"],
  reservations: PhysicalModuleReservations,
  /** The structs are reserved after the last type that another resource makes: asked only for a finished signature. */
  structOf: SealedClassTypes["structOf"],
  sourceClosures?: NativeSourceClosureEmission,
) {
  const physicalSignature = (signature: {
    readonly params: readonly PhysicalSignatureType[];
    readonly results: readonly PhysicalSignatureType[];
  }) => {
    const convert = (types: readonly PhysicalSignatureType[]): ValType[] =>
      types.map((type) => {
        if (type.kind === "sealed-instance") return { kind: "ref_null", typeIdx: structOf(type.classId) };
        if (type.kind === "closure" || type.kind === "callable" || type.kind === "boxed") {
          const value = sourceClosures && nativeSourceClosureValueType(reservations, sourceClosures, type);
          if (!value) emissionFailed("logical callable signature has no accepted source type owner");
          return value;
        }
        if (type.kind === "support-ref") {
          if (!stringTypes || !formatterScratch || preparedIrDataMismatch(type, formatterScratch) !== undefined)
            emissionFailed("support signature is not the accepted formatter scratch type");
          return { kind: type.nullable ? "ref_null" : "ref", typeIdx: stringTypes.layout.nativeStrDataTypeIdx };
        }
        if (type.kind === "string") {
          if (!stringTypes) emissionFailed("logical string signature has no accepted string resources");
          return { kind: "ref", typeIdx: stringTypes.layout.anyStrTypeIdx };
        }
        const value = nativeVectorPhysicalType(vectorTypes, type.kind === "vec" ? type : { kind: "val", val: type });
        if (!value) emissionFailed("accepted signature has no reserved physical carrier");
        return value;
      });
    return { params: convert(signature.params), results: convert(signature.results) };
  };

  return physicalSignature;
}

/** Authenticate the genuinely empty literal owner before exposing its type rows. */
function emptyLayoutRows(
  tx: PhysicalModuleReservations,
  strings: NativeStringLiteralReservations,
): readonly NativeNumberFormatResourceRow[] {
  const inventory = nativeStringLiteralReservationInventory(tx, strings);
  if (inventory.requests.length || inventory.globals.length || inventory.functions.length)
    emissionFailed("formatter-only string pack contains source literal resources");
  return inventory.typePack.types.map((reservation) => ({ key: reservation.key, space: "type", reservation }));
}

/** The separate support owner can reach only its canonical kernels and scratch. */
function fillFormatterSupport(
  record: AcceptedNativeNumberFormat,
  pack: ReturnType<typeof reserveNativeNumberFormatResources>,
  resolver: IrLowerResolver,
  reservations: PhysicalModuleReservations,
  module: ReturnType<typeof createEmptyModule>,
): void {
  const { requirements, body } = record;
  assertNativeNumberFormatRequirementsCurrent(requirements, requirements);
  const declarations = numberFormatRadixSupportDeclarations(requirements.batch.sourceId);
  const calls = [...declarations.kernels, declarations.implementation];
  const supportResolver: IrLowerResolver = {
    ...resolver,
    resolveFunc: (ref) => {
      if (!calls.some((entry) => preparedIrDataMismatch(entry.ref, ref) === undefined))
        emissionFailed("formatter support called a foreign function");
      return resolver.resolveFunc(ref);
    },
    resolveType: (ref) => {
      if (preparedIrDataMismatch(ref, declarations.scratch.type.ref) !== undefined)
        emissionFailed("formatter support used a foreign type");
      if (!resolver.resolveType) emissionFailed("formatter support has no type resolver");
      return resolver.resolveType(ref);
    },
    resolveGlobal: () => emissionFailed("formatter support has no global authority"),
    emitStringConst: (value, alloc, storage, materializer) => {
      if (storage !== undefined || materializer !== undefined) emissionFailed("formatter literal is not inline");
      const uses = requirements.literals.filter(
        (use) =>
          use.instruction.value === value &&
          use.allocation === alloc &&
          requirements.supportBuffers[use.bufferIndex]?.ownerUnitId === body.unitId,
      );
      if (uses.length !== 1) emissionFailed("formatter literal has no unique original allocation owner");
      const instruction = uses[0]!.instruction;
      if (Object.hasOwn(instruction, "storage") || Object.hasOwn(instruction, "materializer") || value.length > 10000)
        emissionFailed("formatter inline literal exceeds its accepted construction contract");
      return buildInlineNativeStringLiteral(pack.strings.layout, value);
    },
  };
  const lowered = lowerIrFunctionBody<LoweredInstr[], ValType>(
    body,
    supportResolver,
    new NeutralEmitter(supportResolver),
    wasmValueTypeConverter("wasmgc", supportResolver, body.name),
  );
  const reserved = pack.functions["radix-body"];
  const signature = physicalTypeDefinition(module.types, reserved.object.typeIdx);
  if (
    !signature ||
    signature.kind !== "func" ||
    !sameValTypes(
      lowered.params.flatMap((param) => [...param.slots]),
      signature.params,
    ) ||
    !sameValTypes(
      lowered.results.flatMap((result) => [...result]),
      signature.results,
    )
  )
    emissionFailed("formatter support signature contradicts the actual reserved function type");
  reservations.fillFunction(reserved, {
    locals: lowered.locals.flatMap((local) =>
      local.slots.map((type, slot) => ({
        name: slot === 0 ? local.name : `${local.name}$${slot}`,
        type,
      })),
    ),
    body: lowered.body,
  });
}

/** Lower one actual primary owner without extending its resolver authority. */
function fillPrimaryBody(
  accepted: AcceptedPreparedIrProgram,
  declared: PhysicalSetupPlan["functions"][number],
  fn: IrFunction,
  reserved: FunctionReservation,
  resolver: IrLowerResolver,
  nativePack: ReturnType<typeof reserveNativeStringValueResources> | undefined,
  reservations: PhysicalModuleReservations,
  physicalSignature: ReturnType<typeof physicalSignatureConverter>,
  sourceClosures?: NativeSourceClosureEmission,
): void {
  const { backend, target } = accepted.options;
  try {
    const scopedResolver: IrLowerResolver = declared.dynamicCarrier
      ? { ...resolver, resolveDynamic: () => declared.dynamicCarrier! }
      : resolver;
    const ownerResolver: IrLowerResolver = nativePack
      ? {
          ...scopedResolver,
          ...preparedNativeStringResolver(reservations, nativePack, fn.unitId),
          ...(accepted.options.mapTruthinessSites ? { truthProfileUnit: fn.unitId } : {}),
          ...(accepted.options.mapCallTargetSites ? { callTargetProfileUnit: fn.unitId } : {}),
        }
      : scopedResolver;
    fillPreparedPrimaryUnit(reservations, fn, reserved, physicalSignature(declared), ownerResolver, sourceClosures);
  } catch (error) {
    emissionFailed(
      `${backend}:${target} accepted body ${declared.unitId} and then failed to lower it: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** Bind the already sealed ABI to the exact reservations of this transaction. */
function reserveF64Leaves(
  plan: PhysicalSetupPlan,
  context: NativeReconciliationContext,
  supportFunctions: Map<WasmFunction, FunctionReservation>,
): ReturnType<typeof reserveF64LeafStorage> {
  const { reservations, functionsByKey, resourcesByBinding } = context;
  for (const resource of plan.f64Leaves) {
    const token = reservations.reserveFunction(
      resource.entry.structuralReferenceKey,
      resource.symbol,
      { params: [...resource.params], results: [...resource.results] },
      "program",
    );
    if (functionsByKey.has(resource.entry.structuralReferenceKey) || resourcesByBinding.has(resource.entry.id))
      emissionFailed("f64 leaf has competing physical owners");
    functionsByKey.set(resource.entry.structuralReferenceKey, token);
    resourcesByBinding.set(resource.entry.id, token);
    supportFunctions.set(token.object, token);
  }
  return reserveF64LeafStorage(plan.f64Leaves, reservations);
}

function bindPhysicalAbi(
  abi: ProgramAbiMap,
  plan: PhysicalSetupPlan,
  context: NativeReconciliationContext & {
    readonly slots: ReadonlyMap<IrUnitId, FunctionReservation>;
    readonly vectorHelpers: ReturnType<typeof reserveNativeVectorHelpers>;
    readonly classes: SealedClassTypes | undefined;
  },
): void {
  const { reservations, functionsByKey, globalsByKey, resourcesByBinding, slots, vectorHelpers, classes } = context;
  const native = plan.nativeStrings;
  const formatter = plan.nativeNumberFormat;
  for (const imported of plan.importedFunctions) {
    abi.bindFinalIndex(imported.bindingId, {
      space: "function",
      index: reservations.physicalIndex(functionsByKey.get(imported.referenceKey)!),
    });
  }
  for (const declared of plan.functions) {
    abi.bindFinalIndex(declared.bindingId, {
      space: "function",
      index: reservations.physicalIndex(slots.get(declared.unitId)!),
    });
  }
  for (const helper of vectorHelpers) {
    abi.bindFinalIndex(helper.plan.bindingId, {
      space: "function",
      index: reservations.physicalIndex(helper.function),
    });
  }
  for (const leaf of plan.f64Leaves) {
    const token = resourcesByBinding.get(leaf.entry.id);
    if (!token || token.kind !== "function" || functionsByKey.get(leaf.entry.structuralReferenceKey) !== token)
      emissionFailed("f64 leaf lost its exact reserved ABI owner");
    abi.bindFinalIndex(leaf.entry.id, { space: "function", index: reservations.physicalIndex(token) });
  }
  for (const global of [...plan.importedGlobals, ...plan.definedGlobals]) {
    abi.bindFinalIndex(global.bindingId, {
      space: "global",
      index: reservations.physicalIndex(globalsByKey.get(global.referenceKey)!),
    });
  }
  for (const [bindingId, index] of classes?.indices ?? []) abi.bindFinalIndex(bindingId, { space: "type", index });
  if (native) {
    const bound = new Set<IrBindingId>();
    for (const binding of [...native.bindings, ...(formatter?.bindings ?? []), ...plannedNativeCallBindings(plan)]) {
      if (bound.has(binding.entry.id)) continue;
      const resource = resourcesByBinding.get(binding.entry.id);
      if (!resource || binding.entry.slotPolicy !== "required") emissionFailed("native ABI resource vanished");
      abi.bindFinalIndex(binding.entry.id, {
        space: binding.entry.slotSpace,
        index: reservations.physicalIndex(resource),
      });
      bound.add(binding.entry.id);
    }
  }
  const alreadyBound = new Set([
    ...plan.importedFunctions.map((row) => row.bindingId),
    ...plan.functions.map((row) => row.bindingId),
  ]);
  for (const row of plan.asyncFrames?.entries ?? []) {
    if (row.slotPolicy !== "required" || alreadyBound.has(row.id)) continue;
    const token = resourcesByBinding.get(row.id);
    if (!token) emissionFailed("async ABI resource was not reserved");
    abi.bindFinalIndex(row.id, { space: row.slotSpace, index: reservations.physicalIndex(token) });
    alreadyBound.add(row.id);
  }
  abi.finishBinding();
}

/** No observation or reusable capability escapes the physical transaction. */
function indexSupportFunctions(
  rows: readonly NativeNumberFormatResourceRow[],
  nativeFunctions: Set<WasmFunction>,
  additional: readonly FunctionReservation[],
): Map<WasmFunction, FunctionReservation> {
  const functions = new Map<WasmFunction, FunctionReservation>();
  for (const row of rows) {
    if (row.space !== "function") continue;
    const previous = functions.get(row.reservation.object);
    if (previous && previous !== row.reservation) emissionFailed("support function has competing reservation owners");
    functions.set(row.reservation.object, row.reservation);
  }
  for (const token of additional) {
    if (nativeFunctions.has(token.object)) emissionFailed("invocation function has competing native owners");
    nativeFunctions.add(token.object);
    functions.set(token.object, token);
  }
  return functions;
}

/** Resolve body references only through this transaction's reserved resources. */
function physicalBodyResolver(
  context: NativeReconciliationContext,
  vectorTypes: NativeVectorTypeReservations,
  stringTypes: NativeStringLiteralTypeReservations | undefined,
  exnTagIdx: number | undefined,
  sourceClosures: NativeSourceClosureEmission | undefined,
  classes: SealedClassTypes | undefined,
): IrLowerResolver {
  const { functionsByKey, globalsByKey, typesByKey, reservations } = context;
  // Resource validation authenticates this exact shared two-field layout.
  const vectorLowering = (layout: ReturnType<typeof resolveNativeVector>) =>
    layout ? { ...layout, lengthFieldIdx: 0, dataFieldIdx: 1 } : null;
  return {
    resolveFunc: (ref: IrFuncRef) => {
      const reserved = functionsByKey.get(irCallableBindingKey(ref.binding));
      if (!reserved) emissionFailed(`callable ${ref.name} (${ref.binding.kind}) was not reserved`);
      return reserved.handle;
    },
    resolveGlobal: (ref: IrGlobalRef) => {
      const reserved = globalsByKey.get(irGlobalBindingKey(ref.binding));
      if (!reserved) emissionFailed(`global ${ref.name} (${ref.binding.kind}) was not reserved`);
      return reservations.physicalIndex(reserved);
    },
    ...(classes && { resolveClassRecord: classes.resolveClassRecord }),
    resolveType: (ref) => {
      if (classes && ref.binding.kind === "class") return classes.structOf(ref.binding.classId);
      const reserved = typesByKey.get(irTypeBindingKey(ref.binding));
      if (!reserved) emissionFailed(`type ${ref.name} was not reserved`);
      return reservations.physicalIndex(reserved);
    },
    ...(stringTypes
      ? {
          resolveString: (): ValType => ({ kind: "ref", typeIdx: stringTypes.layout.anyStrTypeIdx }),
          nativeStrings: () => true,
        }
      : {}),
    ...(sourceClosures ? nativeSourceClosureResolver(reservations, sourceClosures) : {}),
    resolveVec: (type) => vectorLowering(resolveNativeVector(vectorTypes, type)),
    resolveVecForElement: (element) => vectorLowering(resolveNativeVectorForElement(vectorTypes, element)),
    internFuncType: (type) => reservations.internFunctionType(type.params, type.results),
    ensureExnTag: () => {
      if (exnTagIdx === undefined) emissionFailed("a body requires the __exn tag but the plan reserved none");
      return exnTagIdx;
    },
  };
}

/** Preserve global-before-unit reservation in the consumer's sole slot allocator. */
function reservePhysicalProgramSlots(
  plan: PhysicalSetupPlan,
  context: NativeReconciliationContext,
  physicalSignature: ReturnType<typeof physicalSignatureConverter>,
) {
  const { reservations, globalsByKey, resourcesByBinding, functionsByKey } = context;
  for (const global of plan.definedGlobals) {
    const reserved = reservations.reserveGlobal(global.bindingId, global.name, global.type, global.mutable, "program");
    globalsByKey.set(global.referenceKey, reserved);
    resourcesByBinding.set(global.bindingId, reserved);
  }

  const slots = new Map<IrUnitId, FunctionReservation>();
  const slotOwners = new Map<WasmFunction, IrUnitId>();
  for (const declared of plan.functions) {
    const reserved = reservations.reserveFunction(
      declared.bindingId,
      declared.name,
      physicalSignature(declared),
      "program",
    );
    slots.set(declared.unitId, reserved);
    slotOwners.set(reserved.object, declared.unitId);
    functionsByKey.set(irCallableBindingKey({ kind: "unit", unitId: declared.unitId }), reserved);
    resourcesByBinding.set(declared.bindingId, reserved);
  }
  return { slots, slotOwners };
}

/** Publish only the exact canonical reservations after their physical bodies are filled. */
function publishPhysicalExports(
  plan: PhysicalSetupPlan,
  abi: ProgramAbiMap,
  context: NativeReconciliationContext,
  boundary: ModuleBoundary | undefined,
): void {
  const { module, reservations, resourcesByBinding } = context;
  const exportNames = new Set<string>(module.exports.map((entry) => entry.name));
  for (const exported of plan.exports) {
    const final = abi.resolveFinalIndex(exported.targetBindingId);
    if (!final || final.space !== exported.space) {
      emissionFailed(`export ${exported.externalName} does not resolve to a bound ${exported.space}`);
    }
    const reserved = resourcesByBinding.get(exported.canonicalBindingId);
    if (
      !reserved ||
      abi.canonicalId(exported.targetBindingId) !== exported.canonicalBindingId ||
      reserved.kind === "type" ||
      reservations.physicalIndex(reserved) !== final.index ||
      (reserved.kind === "function" || reserved.kind === "function-import" ? "function" : "global") !== final.space
    ) {
      emissionFailed(`export ${exported.externalName} contradicts its canonical physical reservation`);
    }
    if (exportNames.has(exported.externalName)) emissionFailed(`export ${exported.externalName} is declared twice`);
    exportNames.add(exported.externalName);
    const published = exportedThrough(boundary, reserved);
    if (!published) emissionFailed(`guarded export ${exported.externalName} has no entry`);
    reservations.defineExport(`publication:export:${exported.externalName}`, exported.externalName, published);
  }
}

/** Fill the reserved globals only after the physical index space is frozen. */
function fillPhysicalScalarResources(
  plan: PhysicalSetupPlan,
  context: NativeReconciliationContext,
  leafStorage: ReturnType<typeof reserveF64LeafStorage>,
): void {
  const { reservations, globalsByKey } = context;
  for (const global of plan.definedGlobals) {
    const reserved = globalsByKey.get(global.referenceKey);
    if (!reserved || reserved.kind !== "global") emissionFailed(`global ${global.name} has no defined reservation`);
    reservations.fillGlobal(reserved, defaultInit(global.type));
  }
  const reservedLeaf = (leaf: (typeof plan.f64Leaves)[number]): FunctionReservation => {
    const token = context.resourcesByBinding.get(leaf.entry.id);
    return token?.kind === "function" ? token : emissionFailed("f64 leaf reservation vanished before fill");
  };
  fillF64Leaves(plan.f64Leaves, reservations, reservedLeaf, leafStorage);
}

/**
 * Bind each native call row to the one reserved function its key names: invocation rows to the invocation pack's
 * functions, (#7354 O1) source-object rows to the functions the realm serves its contracts with.
 */
function reconcileNativeCallBindings(
  plan: PhysicalSetupPlan,
  invocation: readonly FunctionReservation[],
  sourceObjects: readonly NativeSourceObjectFunction[],
  { functionsByKey, resourcesByBinding }: NativeReconciliationContext,
): void {
  const families = [
    [plan.nativeInvocation?.bindings ?? [], new Map(invocation.map((token) => [token.key, token]))],
    [plan.nativeSourceObjects?.bindings ?? [], new Map(sourceObjects.map((row) => [row.key, row.token]))],
  ] as const;
  for (const [bindings, functions] of families)
    for (const binding of bindings) {
      const token = functions.get(binding.resourceKey);
      if (
        !token ||
        functionsByKey.has(irCallableBindingKey(binding.reference.binding)) ||
        resourcesByBinding.has(binding.entry.id)
      )
        emissionFailed("native call binding lacks its unique actual resource");
      functionsByKey.set(irCallableBindingKey(binding.reference.binding), token);
      resourcesByBinding.set(binding.entry.id, token);
    }
}

/** What a program shows to its host. A library shows nothing: the program on it does. */
function publishProgram(
  plan: PhysicalSetupPlan,
  abi: ProgramAbiMap,
  context: NativeReconciliationContext,
  boundary: ModuleBoundary | undefined,
  nativePack: Parameters<typeof publishNativeStringValueOutput>[1] | undefined,
): void {
  publishPhysicalExports(plan, abi, context, boundary);
  if (nativePack) publishNativeStringValueOutput(context.reservations, nativePack);
}

/** The units whose bodies `module` holds, in the order the plan reserved them. Any other function is `isSupport`. */
function emittedUnits(
  plan: PhysicalSetupPlan,
  module: WasmModule,
  slotOwners: ReadonlyMap<WasmFunction, IrUnitId>,
  isSupport: (fn: WasmFunction) => boolean,
): readonly IrUnitId[] {
  const emitted: IrUnitId[] = [];
  for (const fn of module.functions) {
    const unitId = slotOwners.get(fn);
    if (unitId !== undefined) emitted.push(unitId);
    else if (!isSupport(fn)) emissionFailed(`module carries an unowned function ${fn.name}`);
  }
  if (emitted.length !== plan.functions.length)
    emissionFailed(`module holds ${emitted.length} owned bodies but the plan reserved ${plan.functions.length}`);
  if (emitted.some((unitId, index) => unitId !== plan.functions[index]!.unitId))
    emissionFailed("module function ownership order contradicts the reserved program projection");
  return emitted;
}

function materializePhysicalProgram(
  accepted: AcceptedPreparedIrProgram,
  plan: PhysicalSetupPlan,
  link: LibraryLink | undefined,
): EmittedPreparedIrProgram {
  const { program, runtime } = accepted;
  const { record, native, abi: plannedAbi } = prepareNativeEmission(accepted, plan);
  if ((link !== undefined) !== (program.wholeRuntime === true))
    emissionFailed("only a library and a program on one hold the whole runtime");
  const library = link === "library" ? undefined : link;
  const role = libraryRole(link);
  let abi = plannedAbi;

  // 1. Reserve every physical resource before any body is lowered.
  const module = createEmptyModule();
  const reservations = new PhysicalModuleReservations(module, "neutral", library);
  const functionsByKey = new Map<string, CallableReservation>();
  const globalsByKey = new Map<string, GlobalReservation | GlobalImportReservation>();
  const resourcesByBinding = new Map<IrBindingId, ConsumerReservation>();
  const typesByKey = new Map<string, TypeReservation>();
  const exceptionTag = plan.exceptionTag.required
    ? reservations.reserveTag(
        "physical:exception-tag",
        { params: [{ kind: "externref" }], results: [] },
        plan.exceptionTag.shared
          ? { kind: "import", module: "env", name: "__exn" }
          : { kind: "defined", name: "__exn" },
      )
    : undefined;

  const { vectorTypes, stringTypes, earlyStrings, realm } = reserveNativeProgramFoundation(
    reservations,
    plan.vectors,
    native?.resources.literalRequirements,
    record.nativeStrings,
  );
  const sourceClosures = record.sourceClosures
    ? beginNativeSourceClosureEmission(
        reservations,
        record.sourceClosures,
        {
          vectors: vectorTypes,
          vectorPlan: plan.vectors,
          ...(record.sourceClosures.refCells.length
            ? { refCells: reserveNativeRefCells(reservations, record.sourceClosures) }
            : {}),
          ...(stringTypes
            ? { strings: { types: stringTypes, key: stringTypes.key, utf8Storage: stringTypes.utf8Storage } }
            : {}),
        },
        realm?.requests,
      )
    : undefined;
  const physicalSignature = physicalSignatureConverter(
    vectorTypes,
    stringTypes,
    native?.formatterScratch,
    reservations,
    (classId) => classes!.structOf(classId),
    sourceClosures,
  );

  for (const imported of plan.importedFunctions) {
    const reserved = reservations.reserveFunctionImport(
      imported.bindingId,
      imported.module,
      imported.field,
      physicalSignature(imported),
    );
    functionsByKey.set(imported.referenceKey, reserved);
    resourcesByBinding.set(imported.bindingId, reserved);
  }
  for (const imported of plan.importedGlobals) {
    const reserved = reservations.reserveGlobalImport(
      imported.bindingId,
      imported.module,
      imported.field,
      imported.type,
      imported.mutable,
    );
    globalsByKey.set(imported.referenceKey, reserved);
    resourcesByBinding.set(imported.bindingId, reserved);
  }
  const nativePack =
    earlyStrings ??
    (native && stringTypes && record.nativeStrings
      ? reserveNativeStringValueResources(reservations, record.nativeStrings, stringTypes)
      : undefined);
  const strings =
    nativePack?.strings ??
    (native?.resources.mode === "formatter-layout" && stringTypes
      ? reserveNativeStringLiteralResources(reservations, native.resources.literalRequirements, stringTypes)
      : undefined);
  const nativeRows = nativePack
    ? nativeStringValueReservationInventory(reservations, nativePack)
    : strings
      ? emptyLayoutRows(reservations, strings)
      : [];
  const reconciliation = {
    module,
    reservations,
    functionsByKey,
    globalsByKey,
    resourcesByBinding,
    typesByKey,
  };
  const nativeFunctions = reconcileNativeEmission(native, nativeRows, reconciliation);
  const formatter = plan.nativeNumberFormat;
  const formatterPack =
    formatter && strings
      ? reserveNativeNumberFormatResources(reservations, formatter.resources.input, strings)
      : undefined;
  const formatterRows = formatterPack ? nativeNumberFormatReservationInventory(reservations, formatterPack) : [];
  if (formatter) {
    if (!formatterPack || !strings) emissionFailed("formatter resources were not reserved");
    requireNativeNumberFormatReservations(reservations, formatterPack, formatter.resources.input, strings);
    const sharedTypes = new Map(
      nativeRows.flatMap((row) => (row.space === "type" ? [[row.key, row.reservation] as const] : [])),
    );
    const owned = reconcileNativeEmission(formatter, formatterRows, reconciliation, sharedTypes);
    for (const fn of owned) {
      if (nativeFunctions.has(fn)) emissionFailed("formatter and source resource function owners overlap");
      nativeFunctions.add(fn);
    }
  }
  const classes = reserveSealedClasses(
    reservations,
    module.types,
    plan.sealedClasses ?? [],
    stringTypes && { kind: "ref", typeIdx: stringTypes.layout.anyStrTypeIdx },
    (type) => vectorTypes && nativeVectorPhysicalType(vectorTypes, type),
  );
  const { slots, slotOwners } = reservePhysicalProgramSlots(plan, reconciliation, physicalSignature);
  const invocationPack =
    record.nativeInvocation && sourceClosures && nativePack?.number && record.nativeStrings?.valueRequirements
      ? reserveNativeInvocationResources(reservations, record.nativeInvocation, {
          source: sourceClosures.types,
          values: nativePack.number.values,
          valuePlan: record.nativeStrings.valueRequirements,
          valueDependencies: nativePack.number.dependencies,
          ...(nativePack.number.booleanBoxes ? { booleanBoxes: nativePack.number.booleanBoxes } : {}),
          strings: nativePack.strings,
          vectors: vectorTypes,
          vectorPlan: plan.vectors,
          ...(realm ? { substrate: realm.substrate } : {}),
          builtinMethods: (record.nativeRealm?.description.intrinsics.length ?? 0) > 0,
        })
      : undefined;
  if (Boolean(invocationPack) !== Boolean(plan.nativeInvocation))
    emissionFailed("native invocation prerequisites were not reserved");
  const invocationFunctions = invocationPack ? nativeInvocationFunctions(reservations, invocationPack) : [];
  const kernel =
    realm && reserveNativeRealmKernel(reservations, realm, exceptionTag, sourceClosures?.types, invocationPack);
  const realmInventory = realm ? nativeRealmReservationInventory(reservations, realm) : undefined;
  const inspection =
    accepted.options.exceptionKindExport && role !== "library"
      ? reserveExceptionReader(reservations, realm, kernel, exceptionTag)
      : undefined;
  const supportFunctions = indexSupportFunctions([...nativeRows, ...formatterRows], nativeFunctions, [
    ...invocationFunctions,
    ...(realmInventory?.functions ?? []),
    ...(inspection?.functions ?? []),
  ]);
  reconcileNativeCallBindings(plan, invocationFunctions, realmInventory?.sourceObjects ?? [], reconciliation);
  const frames = reservePreparedFrames(plan.asyncFrames, slots, reconciliation, supportFunctions);
  const vectorHelpers = reserveNativeVectorHelpers(reservations, plan.vectors, vectorTypes, exceptionTag);
  for (const helper of vectorHelpers) {
    supportFunctions.set(helper.function.object, helper.function);
    functionsByKey.set(helper.plan.referenceKey, helper.function);
    resourcesByBinding.set(helper.plan.bindingId, helper.function);
  }
  const leafStorage = reserveF64Leaves(plan, reconciliation, supportFunctions);
  const vectorOf = (element: ValType) => resolveNativeVectorForElement(vectorTypes, element);
  const buffers = reserveNumberBuffers(reservations, runtime.prepared.functions, vectorOf, role);
  const start = reserveProgramStart(plan, slots, physicalSignature, reservations, role);
  const { boundary } = start;

  // 2. Freeze the index space: nothing below may add an import or a slot.
  reservations.freezeReservations();
  if (sourceClosures) bindNativeSourceClosureUnits(reservations, sourceClosures, slots);
  const exnTagIdx = exceptionTag === undefined ? undefined : reservations.physicalIndex(exceptionTag);
  fillPhysicalScalarResources(plan, reconciliation, leafStorage);

  // 3. A's authoritative ABI over the program's entries, bound to the reserved indices.
  if (!abi) {
    abi = new ProgramAbiMap(program.inventory, program.derivedUnits);
    for (const entry of program.abi.entries) abi.plan(entry.plan);
    abi.sealPlan();
  }
  bindPhysicalAbi(abi, plan, { ...reconciliation, slots, vectorHelpers, classes });
  if (nativePack) fillNativeStringValueResources(reservations, nativePack, realmInventory, module, accepted.options);
  else if (strings) fillNativeStringLiteralResources(reservations, strings);
  const toText = numberToStringFunction(reservations, formatterPack);
  const realmValues = realm && fillNativeRealmResources(reservations, realm, lowerLibraryFunction, toText);
  if (formatterPack) fillNativeNumberFormatResources(reservations, formatterPack);
  for (const helper of vectorHelpers) fillNativeVectorHelper(reservations, helper);
  if (invocationPack) {
    if (!sourceClosures || !exceptionTag || !record.nativeInvocation)
      emissionFailed("native invocation lost its source or exception owner");
    module.invocationContext = fillNativeInvocationResources(
      reservations,
      invocationPack,
      nativeSourceClosureCallableBindings(reservations, sourceClosures, record.nativeInvocation),
      exceptionTag,
      realmInventory?.proxies,
    );
    const box = nativePack?.number?.booleanBoxes;
    const check = nativePack?.number?.dynamicValues?.toBoolean;
    if (box?.mode === "interned" && check)
      module.invocationContext.booleanDemand = { check: check.handle, box: box.boxBoolean.handle };
  }

  // (#8781) The functions that run in their callee's realm, where the program makes realms.
  const routed = runtime.prepared.functions.flatMap(({ unitId, realmOfParameter: callee }) =>
    callee === undefined ? [] : [{ handle: slots.get(unitId)!.handle, callee }],
  );
  if (realmInventory && record.nativeRealm)
    module.realmCopies = realmCopySlots(reservations, realmInventory, record.nativeRealm.access.uses, routed);
  if (link !== undefined && module.realmCopies) emissionFailed("a library's realm has no copies");

  // 4. Lower every physical body into its reserved slot.
  const resolver = physicalBodyResolver(reconciliation, vectorTypes, stringTypes, exnTagIdx, sourceClosures, classes);
  resolver.resolveNumberBuffer = fillNumberBuffers(reservations, buffers);
  resolver.constantRealmIntrinsic = bindRealmReads(plan.nativeSourceObjects, record.nativeRealm, realmValues);
  const bodies = new Map<IrUnitId, IrFunction>(runtime.prepared.functions.map((fn) => [fn.unitId, fn] as const));
  if (formatterPack) {
    if (!record.nativeNumberFormat) emissionFailed("formatter support authority vanished");
    if (!formatter || resourcesByBinding.get(formatter.support.bindingId) !== formatterPack.functions["radix-body"])
      emissionFailed("formatter support slot differs from its accepted ABI owner");
    fillFormatterSupport(record.nativeNumberFormat, formatterPack, resolver, reservations, module);
    if (!nativeFunctions.delete(formatterPack.functions["radix-body"].object))
      emissionFailed("formatter support body is missing from its producer census");
  }
  for (const declared of plan.functions) {
    const fn = bodies.get(declared.unitId);
    const reserved = slots.get(declared.unitId);
    if (!fn || !reserved) emissionFailed(`physical body ${declared.unitId} vanished between acceptance and emission`);
    const frameContext = {
      reservations,
      functionsByKey,
      exceptionTag,
      lane: nativePack,
      errors: nativeErrorOwner(realm?.substrate, invocationPack)?.errors,
      generators: realmInventory?.generators,
      assertAccepted: (): void => {
        if (
          acceptances.get(accepted) !== record ||
          record.physical !== plan ||
          !runtime.prepared.functions.includes(fn)
        )
          emissionFailed("frame belongs to a different acceptance");
      },
    };
    if (!fillOwnedFrame(frames, fn, frameContext))
      fillPrimaryBody(
        accepted,
        declared,
        fn,
        reserved,
        resolver,
        nativePack,
        reservations,
        physicalSignature,
        sourceClosures,
      );
  }

  // 5. The module boundary and ABI export aliases (by their planned index space).
  fillProgramStart(reservations, start, role);
  if (role !== "library") publishProgram(plan, abi, reconciliation, boundary, nativePack);
  if (inspection) module.javaScriptExports = inspection.fill();
  reservations.seal();
  if (sourceClosures) requireCompletedNativeSourceClosures(reservations, sourceClosures);
  const slotsWithoutInspection = requireCompletedNativeRuntimeSlots(reservations, realm, invocationPack);
  const realmSlots =
    inspection && slotsWithoutInspection ? inspection.complete(slotsWithoutInspection) : slotsWithoutInspection;
  if (nativePack) requireCompletedNativeStringValues(reservations, nativePack);
  else if (strings) requireCompletedNativeStringLiterals(reservations, strings);
  if (formatterPack) requireCompletedNativeNumberFormat(reservations, formatterPack);

  // 6. Receipts come from the module itself, never from the loop counter.
  const starts = new Set(start.functions.map(({ object }) => object));
  const unusedFunctions = reservations
    .libraryFunctions()
    .filter(({ object }) => !supportFunctions.has(object) && !starts.has(object));
  const unused = new Set(unusedFunctions.map(({ object }) => object));
  const isSupport = (fn: WasmFunction): boolean =>
    starts.has(fn) ||
    fn === formatterPack?.functions["radix-body"].object ||
    nativeFunctions.has(fn) ||
    supportFunctions.has(fn) ||
    unused.has(fn);
  const emittedUnitIds = emittedUnits(plan, module, slotOwners, isSupport);
  return recordEmissionObservation(
    Object.freeze({ module, emittedUnitIds: Object.freeze(emittedUnitIds) }),
    plan,
    abi,
    reservations,
    start,
    [...slots.values()],
    [...supportFunctions.values()],
    unusedFunctions,
    realmSlots,
    vectorTypes,
  );
}
