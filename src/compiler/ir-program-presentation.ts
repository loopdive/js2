// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isInstanceViewed } from "../ir/core/frame-forms.js";
import { isAsyncFunction } from "../ir/async/generator-selection.js";
import {
  createsFunctionObjects,
  exportCarrierProjection,
  keepsTypedAsyncContract,
  nativeDynamicLane,
} from "../ir/dynamic/source-dynamic-contracts.js";
import {
  exportLeavesProgram,
  exportsAsValue,
  isClassValueDeclaration,
  valueBindingName,
} from "../ir/functions/function-declaration-values.js";
import { moduleBindingDeclarationOrder } from "../ir/modules/module-init-vars.js";
import { isClassMemberDeclaration } from "../ir/classes/class-values.js";
import { runsInitializer } from "../shared/class-syntax.js";
import { takesFunctionObject } from "../ir/functions/arguments-object.js";
import { newTargetParameter } from "../ir/functions/this-binding.js";
import { primitiveKind, primitiveSignature, type PrimitiveSignature } from "../frontend/function-export-signature.js";
import { ts } from "../ts-api.js";
import { checkPreparedPresentationProfile } from "./prepared-pipeline-boundary.js";
import type { PipelineOutputContext } from "../compiler.js";
import type { CompileOptions, CompileResult } from "../index.js";
import type { IrWholeProgramPreparationInput } from "../ir/prepared-program/program-preparation.js";
import {
  freezePreparedIrValue,
  preparedIrDataMismatch,
  type PreparedIrBackendOptions,
  type PreparedIrProgram,
  type EmittedPreparedIrProgram,
} from "../ir/prepared-program/program.js";
import {
  emittedLibraryStart,
  emittedModuleBoundary,
  emittedNativeRealmSlots,
  emittedPhysicalSetupPlan,
  emittedProgramBindingIndex,
  emittedSupportFunctionReceipts,
} from "../ir/prepared-program/program-consumer.js";
import { irUnitCallableBindingId } from "../ir/core/callable-bindings.js";
import type { IrUnitId, IrBindingId, IrSyntheticUnitRole } from "../shared/contracts/ir-identity.js";
import { exportSignatureForSlots, type ValType, type TypeDef, type Instr, type ExportSignature } from "../ir/types.js";
import { sealedAllocations } from "../ir/prepared-program/program-sealed-classes.js";
import type { PhysicalSetupPlan } from "../ir/prepared-program/program-physical-plan.js";
import { rowsByKey } from "../shared/contracts/rows-by-key.js";
import { abiEntryIndex } from "../shared/contracts/abi-entry-index.js";
import { numberProof } from "../ir/prepared-program/numeric-declarations.js";
import type { LinearOnlyStep } from "../ir/prepared-program/linear-only-steps.js";
import { hasStartupWork, moduleEnforcesStartup, opensAtStart, runsAtStartup } from "../ir/program/startup.js";
import { regExpEngineSlots } from "./regexp-link.js";
import { preparedValidationEnabled } from "../shared/contracts/prepared-validation.js";
import { importCount } from "../wasm/physical/validate-module.js";
import type { WasmModule } from "../ir/types.js";
import type { PreparedIrFunction } from "../ir/runtime/contracts/prepared.js";
import type { IrType } from "../ir/core/types.js";
import { runIrProgramDriver } from "./ir-program-driver.js";
import type { PhysicalModulePrefix } from "../wasm/physical/module-prefix.js";
import type { IrProgramDriverResult } from "./ir-program-result.js";
import type { PreparedWitExport, PreparedWitView } from "../wit-generator.js";
import { releaseOwnedFunctions } from "../wasm/physical/owned-function-data.js";
import { lookAtBody } from "../wasm/physical/stored-body.js";
import { defersTopLevelInit, isWasiCommand } from "../target-profile.js";
import {
  preparedNumberFormatOptions,
  callableCarried,
  runtimeCensus,
  unjoinedSupport,
  type NativeSetupSlots,
} from "./prepared-provider-census.js";
import {
  finalizationFailure,
  observedWideningMembership,
  observeModuleData,
  verifyDataObservation,
  type DataObservation,
} from "./prepared-finalization-observations.js";
import { copyNumberSlots, registerNumberSlots } from "../backend/wasmgc/program/number-projection.js";
import { copyPropertyReadSlots, registerPropertyReadSlots } from "../backend/wasmgc/program/fused-property-read.js";
import {
  copyBuiltinSingletonReads,
  registerBuiltinSingletonReads,
} from "../backend/wasmgc/program/builtin-singleton-reads.js";
import { nativePublishedExportNames } from "../backend/wasmgc/program/native-string-values.js";
import { copyTruthinessProfile, registerTruthinessProfile } from "../backend/wasmgc/program/truthiness-profile.js";
import { artifactHash } from "./artifact-hash.js";
import {
  copyCallTargetProfile,
  guardedCallFacts,
  registerCallTargetProfile,
} from "../backend/wasmgc/program/call-target-profile.js";
import { preparedCallPlan } from "../ir/analysis/prepared-call-plan.js";
import { type ReportedProgram, reportedProgram } from "./program-performance-report.js";
import { loweringTrace } from "../ir/lowering/lowering-trace.js";
import {
  boundaryEntryTarget,
  moduleGuardHolds,
  startupAdapterCalls,
  type ModuleBoundaryReceipt,
} from "../backend/wasmgc/program/module-boundary.js";

export interface PreparedProfileOptions {
  /** Keep the interpreter in the same binary (default) or emit it separately when needed. */
  regExpLink?: "static" | "separate";
  /** Map final Prepared ToBoolean sites or consume native Boolean training counts. */
  truthinessProfiling?: import("../backend/wasmgc/program/truthiness-profile.js").TruthinessProfiling;
  /** Profiled source targets for the guarded native Function.prototype.call path. */
  callTargetProfiling?: import("../backend/wasmgc/program/call-target-profile.js").CallTargetProfile;
  /** Train or consume a profile of guarded own data reads of a Prepared program without WASI. */
  propertyReadProfiling?: import("../backend/wasmgc/program/property-read-profile.js").PropertyReadProfiling;
  /** Outline closed arms observed cold in every replay of an exact raw Prepared WasmGC build. */
  coldRegionProfile?: import("../backend/wasmgc/program/outline-cold-regions.js").ColdRegionProfile;
  /** Order private fields after cold outlining in closed Prepared executables without WASI. */
  fieldOrderProfile?: import("../backend/wasmgc/program/profiled-field-order.js").FieldOrderProfile;
  /** Attach an offline Wasm branch profile after async optimization. Requires `optimize`.
   * Compilation does not train the profile or instantiate the module. */
  wasmBranchProfile?: import("../emit/branch-hints.js").WasmBranchProfile;
  /**
   * (#10701) Runs the finished program on sample data, as V8 watches JavaScript run: what runs often stays together,
   * and what never runs moves away. Requires `optimize`. The program runs several times while it is compiled, with new
   * `exports` each time. `wrapCompiledExports(result, exports)` makes them take and return plain JavaScript values.
   */
  train?: (exports: WebAssembly.Exports, result: import("../index.js").CompileResult) => void;
  /**
   * Enable the two-prototype absence cache for eligible records of a Prepared program without WASI.
   * Enabled by default. Set to false to compile without the cache.
   */
  experimentalCompactRecordParentCache?: boolean;
  /**
   * Import the embedder's services where requested. True yields to the host for timers. "random" asks only for
   * random bits, keeping the program's own clock and synchronous timer drain.
   */
  hostServices?: boolean | "random";
  /** Use externref strings at JavaScript imports and exports on either backend.
   * Requires a JS engine with wasm:js-string (instantiateWasm enables the builtins).
   * Leave off for portable modules and native hosts. Internal strings keep their native layout. */
  jsStringBuiltins?: boolean;
  /** One slot per private Intl constructor in declaration order. */
  intlReceivers?: readonly import("../shared/contracts/direct-intl.js").IntlKind[];
  /** Compiler-owned specialization of the page service. */
  directPage?: import("../shared/contracts/direct-dom.js").DirectDom;
  /**
   * (#9503) On the IR path: the program cannot measure how long its own code runs (default: false). Its clocks stand
   * still while it runs, and a program that needs its page or other JavaScript code of its host is an error. This makes
   * attacks such as Spectre harder and does not prevent them: whoever sees from outside how long the program runs can
   * still measure. Keep secrets in another process. See docs/untrusted-code.md.
   */
  hideTime?: boolean;
  /**
   * (#10738) Run all top-level code while compiling, for minutes if it takes them, and keep what it leaves behind whatever
   * its size, as an engine's snapshot does (default: false). Without it, code that takes some seconds or leaves more than
   * 1 MB runs at each start. `CompileResult.startedWhileCompiling` says whether it worked, and a warning if it did not.
   * (#10749) Of a command for linear memory, the modules run before the first that asks the host for something.
   */
  evaluateStart?: boolean;
  /** (#10123) A WASI command that another program starts on a thread: the exception that ends it is for that program. */
  isThread?: boolean;
}

/** Only the standalone collector emits probes. Linear builds can reuse its guarded value counts. */
export function usesLinearTruthinessProfile(options: PreparedProfileOptions): boolean {
  return options.truthinessProfiling?.mode === "use" && !options.callTargetProfiling && !options.directPage;
}

export function preparedBackendOptions(
  options: CompileOptions,
  backend: PreparedIrBackendOptions["backend"],
  target: PreparedIrBackendOptions["target"],
): PreparedIrBackendOptions {
  const standalone = target === "standalone";
  const gc = standalone && backend === "wasmgc";
  const linear = standalone && backend === "linear" && usesLinearTruthinessProfile(options) && !isWasiCommand(options);
  return {
    ...(options.exceptionKindExport === true && standalone ? { exceptionKindExport: true as const } : {}),
    backend,
    target,
    sharedExceptionTag: options.sharedExceptionTag === true,
    utf8Storage: options.utf8Storage === true,
    sourceMap: options.sourceMap === true,
    moduleName: options.moduleName ?? "module",
    ...((gc && options.truthinessProfiling) || linear ? { mapTruthinessSites: true as const } : {}),
    ...(gc && options.callTargetProfiling ? { mapCallTargetSites: true as const } : {}),
    ...preparedNumberFormatOptions(target),
  };
}

export interface IrProgramPresentationRequest {
  readonly preparation: IrWholeProgramPreparationInput;
  readonly backendOptions: PreparedIrBackendOptions;
  readonly output: PipelineOutputContext;
  /** (#8635) The compiled library the program is on top of. */
  readonly library?: PhysicalModulePrefix;
}
export interface IrProgramPresentationGap {
  readonly field: string;
  readonly code: string;
  readonly detail: string;
  readonly sourceFile?: string;
  readonly unitId?: IrUnitId;
  readonly bindingId?: IrBindingId;
}
export type IrProgramPresentationStartup =
  | { readonly kind: "none"; readonly hasTopLevelStatements: false }
  | {
      readonly kind: "wasm-start";
      /** False for a program that only starts its library. */
      readonly hasTopLevelStatements: boolean;
      readonly adapterIndex: number;
      readonly unitIds: readonly IrUnitId[];
    }
  | {
      readonly kind: "deferred-export";
      readonly hasTopLevelStatements: true;
      readonly adapterIndex: number;
      readonly unitIds: readonly IrUnitId[];
      readonly exportName: "__module_init";
    };
/**
 * What a presented program still says about its source. (#9290) It has no bodies: the analyses of the acceptance live
 * as long as they do, and the stages behind the presentation read only the module.
 */
export type PresentedIrProgram = Pick<PreparedIrProgram, "inventory" | "units" | "derivedUnits" | "abi"> & {
  /** (#9476) What the performance report needs of the bodies, for a compile that asks for one. */
  readonly reported?: ReportedProgram;
};
export type IrProgramPresentationResult =
  | {
      readonly kind: "prepared-presentation";
      readonly program: PresentedIrProgram;
      readonly emission: EmittedPreparedIrProgram;
      readonly output: PipelineOutputContext;
      readonly startup: IrProgramPresentationStartup;
      readonly requiresDetachedFinalization?: true;
    }
  | Extract<IrProgramDriverResult, { kind: "unsupported" }>
  | { readonly kind: "presentation-unsupported"; readonly gaps: readonly IrProgramPresentationGap[] };
/** Actual finalizer products; deliberately excludes route/fallback telemetry. */
export type PreparedIrPresentationArtifacts = Pick<
  CompileResult,
  | "binary"
  | "regExpModule"
  | "libraryModule"
  | "programPart"
  | "wat"
  | "dts"
  | "importsHelper"
  | "success"
  | "errors"
  | "stringPool"
  | "sourceMap"
  | "imports"
  | "runtimeRecGroupFingerprint"
  | "targetProfile"
  | "hostImportInventory"
  | "hostImportSummary"
  | "capabilityRequirements"
  | "capabilityProviderDiagnostics"
  | "explanation"
  | "wit"
  | "hasMain"
  | "hasTopLevelStatements"
  | "startedWhileCompiling"
  | "exportSignatures"
  | "adapterManifest"
>;
export type PreparedIrPipelinePresentationResult =
  | {
      readonly kind: "artifacts";
      readonly program: PresentedIrProgram;
      readonly emission: EmittedPreparedIrProgram;
      readonly startup: IrProgramPresentationStartup;
      readonly artifacts: PreparedIrPresentationArtifacts;
      /** (#9668) The same program in linear memory, for a compile that asks for it. */
      readonly linearArtifacts?: PreparedIrPresentationArtifacts;
      /** What a compile for linear memory alone would have done to it as well. */
      readonly linearLacks: ReadonlySet<LinearOnlyStep>;
      readonly finalization?: PreparedPresentationFinalizationReceipt;
    }
  | {
      readonly kind: "output-failed";
      readonly errors: CompileResult["errors"];
      readonly artifacts: PreparedIrPresentationArtifacts;
    }
  | Exclude<IrProgramPresentationResult, { kind: "prepared-presentation" }>;

type PresentationSlot = "number" | "boolean" | "promise";
/** (#7829) A global's slot: a number in its own Wasm type, or any other value in the dynamic-value carrier. */
type GlobalSlot = "number" | "value";
/** A declaration whose every parameter and result has a number/Boolean/Promise slot capture. */
interface PrimitiveDeclaration {
  readonly slots: "primitive";
  readonly sourceFile: string;
  readonly start: number;
  readonly end: number;
  readonly params: readonly PresentationSlot[];
  readonly witParamNames?: readonly string[];
  readonly results: readonly PresentationSlot[];
  readonly synchronous: boolean;
  readonly name?: string;
  readonly exported: boolean;
  readonly fulfillment?: "number" | "boolean" | "void";
}
/** A non-exported synchronous helper with a non-primitive slot: it has no slot capture, so no export may target it. */
type InternalDeclaration = Pick<PrimitiveDeclaration, "sourceFile" | "start" | "end" | "name"> & {
  readonly slots: "none";
};
type DeclarationCapture = PrimitiveDeclaration | InternalDeclaration;
const promiseResult = (row: DeclarationCapture) => row.slots === "primitive" && row.results.includes("promise");
const numeric = (type: ValType): boolean => ["i32", "i64", "f32", "f64"].includes(type.kind);
function booleanCarrier(type: ValType): boolean {
  return type.kind === "i32" && type.boolean === true && type.symbol === undefined && type.int32 === undefined;
}
/** A slot held in an `externref`: a Promise, or (#7829) the dynamic-value carrier. */
const externSlot = (slot: PresentationSlot | GlobalSlot): boolean => slot === "promise" || slot === "value";
function sourceSlotMatches(slot: PresentationSlot | GlobalSlot, type: IrType | undefined): boolean {
  if (externSlot(slot))
    return type?.kind === "val" && preparedIrDataMismatch(type.val, { kind: "externref" }) === undefined;
  if (!type || type.kind !== "val") return false;
  if (slot === "boolean") return type.typeRef === undefined && booleanCarrier(type.val);
  return numeric(type.val) && (type.val.kind !== "i32" || type.val.boolean !== true);
}
function physicalSlotMatches(
  slot: PresentationSlot | GlobalSlot,
  physical: ValType,
  logical: IrType | undefined,
): boolean {
  return (
    sourceSlotMatches(slot, logical) &&
    (externSlot(slot)
      ? physical.kind === "externref"
      : logical?.kind === "val" && physical.kind === logical.val.kind) &&
    (slot !== "boolean" || booleanCarrier(physical))
  );
}
/** A value a reference widening must treat: a non-defaultable reference, or one outside the native setup. */
type ReferenceDemand = (value: ValType) => boolean;
const nondefaultable: ReferenceDemand = (value) => value.kind === "ref";
function typeNeedsWidening(type: TypeDef, demand: ReferenceDemand): boolean {
  switch (type.kind) {
    case "func":
      return [...type.params, ...type.results].some(demand);
    case "struct":
      return type.fields.some((field) => demand(field.type));
    case "array":
      return demand(type.element);
    case "rec":
      return type.types.some((row) => typeNeedsWidening(row, demand));
    case "sub":
      return typeNeedsWidening(type.type, demand);
  }
}
function bodyNeedsWidening(
  body: readonly Instr[],
  demand: ReferenceDemand,
  visited = new Set<readonly Instr[]>(),
): boolean {
  if (visited.has(body)) return false;
  visited.add(body);
  for (const instruction of body) {
    if ("blockType" in instruction && instruction.blockType.kind === "val" && demand(instruction.blockType.type))
      return true;
    switch (instruction.op) {
      case "block":
      case "loop":
      case "try_table":
        if (bodyNeedsWidening(instruction.body, demand, visited)) return true;
        break;
      case "if":
        if (
          bodyNeedsWidening(instruction.then, demand, visited) ||
          (instruction.else && bodyNeedsWidening(instruction.else, demand, visited))
        )
          return true;
        break;
      case "try":
        if (
          bodyNeedsWidening(instruction.body, demand, visited) ||
          instruction.catches.some((row) => bodyNeedsWidening(row.body, demand, visited)) ||
          (instruction.catchAll && bodyNeedsWidening(instruction.catchAll, demand, visited))
        )
          return true;
        break;
    }
  }
  return false;
}
/** (#8635) What a library carries was compiled with it, so the program does not have to answer for it. */
function withLibrarySlots(native: NativeSetupSlots, library: PhysicalModulePrefix | undefined): NativeSetupSlots {
  if (!library) return native;
  const globals = library.resources.filter(({ kind }) => kind === "global");
  return {
    types: new Set([...native.types, ...library.types.keys()]),
    globals: new Set([...native.globals, ...globals.keys()]),
  };
}
/**
 * Whether the module carries a reference value the presentation cannot authenticate. Without a native setup that is
 * any non-defaultable reference. With one, the setup's own type and global slots are exempt and every other
 * reference must name a native type slot: function types are interned signatures and may, while a struct/array
 * type or global outside the setup is the program's own, and the numeric program owns no reference-carrying ones.
 */
function referenceDemand(mod: WasmModule, setup: NativeSetupSlots | undefined): boolean {
  const demand: ReferenceDemand = setup
    ? (value) => value.kind === "ref" && !setup.types.has(value.typeIdx)
    : nondefaultable;
  return (
    mod.functions.some(
      (fn) => fn.locals.some((local) => demand(local.type)) || bodyNeedsWidening(lookAtBody(fn), demand),
    ) ||
    mod.types.some(
      (type, index) =>
        !setup?.types.has(index) && typeNeedsWidening(type, type.kind === "func" ? demand : nondefaultable),
    ) ||
    mod.globals.some((global, index) => !setup?.globals.has(index) && nondefaultable(global.type))
  );
}
const unsupported = (gaps: readonly IrProgramPresentationGap[]): IrProgramPresentationResult =>
  Object.freeze({ kind: "presentation-unsupported", gaps: Object.freeze([...gaps]) });

/** One synchronous source-capture/driver transaction, never an emitted-packet input. */
type GapRecorder = (
  field: string,
  code: string,
  detail: string,
  association?: Partial<IrProgramPresentationGap>,
) => void;
interface GlobalCapture {
  sourceFile: string;
  start: number;
  end: number;
  name: string;
  /** Absent: the binding has no slot an export may present. */
  slot?: GlobalSlot;
}
interface PresentationCapture {
  input: IrWholeProgramPreparationInput;
  backend: PreparedIrBackendOptions;
  context: PipelineOutputContext;
  names: Set<string>;
  declarations: DeclarationCapture[];
  globals: GlobalCapture[];
}
// (#9375) Previous capture checked every parameter and return slot. The
// signature is independent of literal values, but the declaration is fresh.
function numberSignature(node: ts.FunctionDeclaration): PrimitiveSignature {
  return { params: node.parameters.map(() => "number"), result: "number", synchronous: true };
}

function capturePresentation(request: IrProgramPresentationRequest, gap: GapRecorder): PresentationCapture {
  const { preparation, output } = request;
  // Only plain option data is copied. Compiler-owned AST/checker/link identities stay intact.
  const backend = freezePreparedIrValue(request.backendOptions) as PreparedIrBackendOptions;
  const options = freezePreparedIrValue(output.options) as PipelineOutputContext["options"];
  const policy = freezePreparedIrValue(preparation.policy) as IrWholeProgramPreparationInput["policy"];
  const input = { ...preparation, policy, sourceFiles: Object.freeze([...preparation.sourceFiles]) };
  const context: PipelineOutputContext = {
    ...output,
    options,
  };
  if (
    output.entryAst.sourceFile !== input.entrySource ||
    output.entryAst.checker !== input.checker ||
    output.diagnosticAnchor !== input.entrySource ||
    !input.sourceFiles.includes(input.entrySource)
  )
    gap(
      "source",
      "source-association",
      "entry AST, checker, diagnostic anchor and preparation source must be identical",
    );
  const names = new Set<string>();
  const analyzed = new Set(output.entryAst.program.getSourceFiles());
  for (const source of input.sourceFiles) {
    if (names.has(source.fileName) || !analyzed.has(source))
      gap("source", "source-association", "source graph contains a duplicate or foreign source", {
        sourceFile: source.fileName,
      });
    names.add(source.fileName);
    if (output.sourcesContent.get(source.fileName) !== source.text)
      gap("sourcesContent", "source-content", "captured source text does not match the analyzed source", {
        sourceFile: source.fileName,
      });
  }
  // (#7829) The preparation's carrier-export projection, which must be the one these options ask for.
  const values = input.exportCarrierProjection !== undefined;
  checkPreparedPresentationProfile(options, backend, policy, gap);
  if (
    (options.target === "linear" ? "linear" : "wasmgc") !== backend.backend ||
    (options.moduleName ?? "module") !== backend.moduleName ||
    (options.exceptionKindExport === true && backend.target === "standalone") !==
      (backend.exceptionKindExport === true) ||
    (options.sharedExceptionTag === true) !== backend.sharedExceptionTag ||
    (options.utf8Storage === true) !== backend.utf8Storage ||
    defersTopLevelInit(options) !== input.deferTopLevelInit ||
    (values && input.exportCarrierProjection !== exportCarrierProjection(backend, options.wit))
  )
    gap(
      "options",
      "option-association",
      "resolved backend/module/storage/startup options disagree with presentation options",
    );
  if (options.optimize)
    gap("options", "unproved-output-option", "optimization requires a separate complete presentation contract");
  const proof =
    input.isCommand && !options.wit && !preparedValidationEnabled()
      ? numberProof(input.sourceFiles, input.entrySource)
      : undefined;
  const reuse = proof?.restored;
  let numericSlots = true;
  const declarations: DeclarationCapture[] = [];
  const globals: GlobalCapture[] = [];
  for (const source of input.sourceFiles) {
    const span = (node: ts.Node) => ({ sourceFile: source.fileName, start: node.getStart(source), end: node.end });
    for (const statement of source.statements)
      // (#7829) A function declaration is a global witness for its home, if it has one: the join finds the witness only
      // through the home's startup binding, which shares its span and name. (#7840) So is a class declaration.
      if (values && ((ts.isFunctionDeclaration(statement) && statement.body) || isClassValueDeclaration(statement)))
        globals.push({ ...span(statement), name: valueBindingName(statement), slot: "value" });
    // (#7354 G) Only an exported global has a host contract; any other is the IR's own storage (#7188 S1). An
    // `export { name }` of one is refused at the export join, whose witness must have a slot.
    // (#8162) Another source's export is internal linkage, as a function's is.
    for (const declaration of moduleBindingDeclarationOrder(source, "with-for-in-of-heads")) {
      if (!ts.isIdentifier(declaration.name)) continue;
      // A Boolean global keeps its own `i32` storage, which no global export presents. (#9041) A pattern leaf is a
      // carrier whatever its type.
      const kind = reuse
        ? "number"
        : ts.isBindingElement(declaration)
          ? undefined
          : primitiveKind(input.checker.getTypeAtLocation(declaration));
      const slot = kind === "number" ? "number" : kind !== "boolean" && values ? "value" : undefined;
      if (kind !== "number") numericSlots = false;
      const modified = (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export) !== 0;
      if (modified && exportLeavesProgram(declaration, input) && !slot)
        gap(
          "declaration",
          "non-numeric-boundary",
          "top-level global storage needs a number or, on the carrier-export projection, a non-Boolean slot",
          { sourceFile: source.fileName },
        );
      globals.push({ ...span(declaration), name: declaration.name.text, ...(slot ? { slot } : {}) });
    }
    const visit = (node: ts.Node): void => {
      // (#7840) A class member's unit presents no slot: only its function object's trampoline calls it. (#8336) Nor do
      // the units that define a class's fields, which its own span names.
      if (
        isClassMemberDeclaration(node) ||
        (ts.isClassLike(node) && (runsInitializer(node, "instance") || runsInitializer(node, "static")))
      )
        declarations.push(
          Object.freeze({ sourceFile: source.fileName, start: node.getStart(source), end: node.end, slots: "none" }),
        );
      if (ts.isFunctionDeclaration(node) && node.body) {
        const exported = node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;
        // (#7844) A unit that leads with `new.target` presents no slot: its value's trampoline or a direct call fills it.
        // (#9348) Nor does one that leads with its function object.
        const lane = createsFunctionObjects(input.policy);
        const leads =
          !reuse && (newTargetParameter(node, lane) || takesFunctionObject(node, lane ? input.checker : undefined));
        const signature = reuse ? numberSignature(node) : leads ? undefined : primitiveSignature(input.checker, node);
        if (node.parent !== source) numericSlots = false;
        const loc = { ...span(node), name: node.name?.text };
        // (#7833) An export of a function value presents no slot of its own: the export is its home (`exportsAsValue`).
        // (#8050) Another source's export is internal linkage: its declaration follows the unexported rule.
        const hostExport = exported && exportLeavesProgram(node, input);
        // (#8330) A Promise result is a host export's presentation: inside the program its declaration is a function
        // value whose call answers the promise object.
        const typedAsync = keepsTypedAsyncContract(input.policy, node);
        const exportsValue = hostExport && exportsAsValue(input.checker, node, input);
        const presented =
          signature?.result === "promise" && !typedAsync && (!hostExport || exportsValue) ? undefined : signature;
        // (#8038, #8386) A generator is a function value too: its call answers a generator object; (#8330) so is an
        // async function where the lane makes function objects.
        const value = createsFunctionObjects(input.policy) ? !typedAsync : !isAsyncFunction(node);
        if (!presented && (hostExport ? exportsValue : value))
          declarations.push(Object.freeze({ ...loc, slots: "none" }));
        else if (!presented)
          gap(
            "declaration",
            "non-numeric-boundary",
            leads
              ? "an exported function that reads new.target or its function object has no slot for it in its export's signature (#7844)"
              : "complete synchronous numeric or Boolean function declarations are required",
            { sourceFile: source.fileName },
          );
        else
          declarations.push(
            Object.freeze({
              ...loc,
              slots: "primitive",
              params: Object.freeze([...presented.params]),
              ...(options.wit
                ? {
                    witParamNames: Object.freeze(
                      node.parameters.map((param) => (ts.isIdentifier(param.name) ? param.name.text : "")),
                    ),
                  }
                : {}),
              results: Object.freeze(presented.result === "void" ? [] : [presented.result]),
              synchronous: presented.synchronous,
              exported,
              ...(presented.fulfillment ? { fulfillment: presented.fulfillment } : {}),
            }),
          );
      }
      if (!reuse) ts.forEachChild(node, visit);
    };
    // Numeric replay checked all source texts and every editable operand.
    // Positions still come from the current parse, including after width changes.
    if (reuse) source.statements.forEach(visit);
    else visit(source);
  }
  if (proof && !reuse)
    proof.presented =
      numericSlots &&
      declarations.every(
        (row) =>
          row.slots === "primitive" &&
          row.synchronous &&
          row.results.length === 1 &&
          row.results[0] === "number" &&
          row.params.every((slot) => slot === "number"),
      );
  return { input, backend, context, names, declarations, globals };
}
function joinDeclarations(
  program: PreparedIrProgram,
  capture: PresentationCapture,
  gap: GapRecorder,
): Map<IrUnitId, DeclarationCapture> {
  const { input, names, declarations } = capture;
  if (
    program.inventory.sources.length !== input.sourceFiles.length ||
    program.inventory.sources.some((source) => !names.has(source.originalFileName))
  )
    gap("inventory.sources", "source-census", "prepared source population differs from captured analyzed graph");
  const captures = new Map<IrUnitId, DeclarationCapture>();
  const files = new Map(program.inventory.sources.map((row) => [row.id, row.originalFileName]));
  const key = (file: string, start: number, end: number) => `${start}:${end}:${file}`;
  const atSpan = rowsByKey(declarations, (row) => key(row.sourceFile, row.start, row.end));
  for (const unit of program.inventory.terminalUnits) {
    if (unit.kind === "module-init") continue;
    const sourceFile = files.get(unit.sourceId);
    const matches =
      sourceFile === undefined ? undefined : atSpan.get(key(sourceFile, unit.declarationStart, unit.declarationEnd));
    if (matches?.length !== 1)
      gap(
        "inventory.terminalUnits",
        "declaration-join",
        "terminal unit has no unique exact source/declaration capture",
        { unitId: unit.id, sourceFile },
      );
    else captures.set(unit.id, matches[0]!);
  }
  return captures;
}
function checkAbiExports(
  program: PreparedIrProgram,
  emission: EmittedPreparedIrProgram,
  capture: PresentationCapture,
  captures: Map<IrUnitId, DeclarationCapture>,
  gap: GapRecorder,
  signatures: Record<string, ExportSignature>,
  witExports?: PreparedWitExport[],
): Set<string> {
  const mod = emission.module;
  const { globals } = capture;
  const guard = emittedModuleBoundary(emission)?.guard;
  const entries = abiEntryIndex(program.abi.entries).byId;
  if (entries.size !== program.abi.entries.length)
    gap("abi", "duplicate-binding", "prepared ABI binding identities are not unique");
  const joinedExports = new Set<string>(nativePublishedExportNames(emittedPhysicalSetupPlan(emission).nativeStrings));
  // (#7354 D1, H, Str) Internal callables and unexported globals may carry the dynamic externref; callables a string,
  // and (#9091) a typed array.
  const native = nativeDynamicLane(capture.backend);
  const dynamic = (type: IrType | undefined) => native && type?.kind === "val" && type.val.kind === "externref";
  const carried = (type: IrType) => (type.kind === "val" && numeric(type.val)) || dynamic(type);
  // (#9045) A direct call passes a sealed instance as the reference it is; the function object's entry never does.
  const inCall = (type: IrType) =>
    type.kind === "string" || carried(type) || (native && (type.kind === "vec" || isInstanceViewed(type)));
  const closureBodies = new Set<IrUnitId | undefined>(
    native ? program.ir.functions.filter((fn) => fn.closureSubtype).map((fn) => fn.unitId) : [],
  );
  // (#9569) Only bodies call the versions of a function, so one gets whatever the function holds: a closure's captures.
  const versions = new Set<IrUnitId | undefined>(
    program.derivedUnits.filter(({ role }) => role === "parameter-guess").map(({ id }) => id),
  );
  for (const entry of program.abi.entries) {
    const { plan, contract } = entry;
    if (contract.kind === "callable") {
      const unitId =
        plan.intent.kind === "callable" && plan.intent.origin === "source" ? plan.intent.unitId : undefined;
      const isCarried = versions.has(unitId) || callableCarried(program, contract, inCall, closureBodies.has(unitId));
      if (contract.promise || !isCarried)
        gap(
          "abi.callable",
          "non-numeric-contract",
          "promise/reference callable contracts require an explicit boundary producer",
          { bindingId: plan.id },
        );
      const declaration = unitId && captures.get(unitId);
      const joins = (slot: PresentationSlot, type: IrType | undefined) =>
        sourceSlotMatches(slot, type) || dynamic(type);
      // (#8300) A void source result may be carried by one dynamic result, for any primitive-slot callable: the
      // checker types `return g()` by g's first declaration, void where that one returns nothing, while a call that
      // reads g's binding (`callReadsBinding`) has a dynamic result.
      const resultsJoin = (results: readonly PresentationSlot[]) =>
        results.length === contract.results.length
          ? results.every((slot, index) => joins(slot, contract.results[index]))
          : results.length === 0 && contract.results.length === 1 && dynamic(contract.results[0]);
      if (
        declaration?.slots === "primitive" &&
        (contract.params.length !== declaration.params.length ||
          declaration.params.some((slot, index) => !joins(slot, contract.params[index])) ||
          !resultsJoin(declaration.results) ||
          !promiseContractMatches(declaration, contract.promise))
      )
        gap("abi.callable", "signature-join", "source declaration and prepared callable slots disagree", {
          unitId,
          bindingId: plan.id,
        });
    }
    if (contract.kind === "global" && !carried(contract.type))
      gap("abi.global", "non-numeric-contract", "globals need a numeric or dynamic contract", { bindingId: plan.id });
    if (contract.kind !== "export") continue;
    if (joinedExports.has(contract.externalName))
      gap("exports", "duplicate-export", "export contract names must be unique", { bindingId: plan.id });
    joinedExports.add(contract.externalName);
    let target = entries.get(contract.targetId);
    const seen = new Set<IrBindingId>();
    while (target?.plan.slotPolicy === "alias") {
      if (seen.has(target.plan.id)) {
        target = undefined;
        break;
      }
      seen.add(target.plan.id);
      target = entries.get(target.plan.aliasOf);
    }
    if (target?.contract.kind === "global") {
      const targetId = target.plan.id;
      const bindings = program.startup.flatMap((row) =>
        row.bindings.filter((binding) => binding.globalBindingId === targetId).map((binding) => ({ row, binding })),
      );
      const slot = emittedProgramBindingIndex(emission, contract.targetId);
      const physical = mod.exports.filter((row) => row.name === contract.externalName);
      const binding = bindings.length === 1 ? bindings[0] : undefined;
      const source = binding && program.inventory.sources.find((row) => row.id === binding.row.sourceId);
      const witnesses =
        binding &&
        globals.filter(
          (row) =>
            row.sourceFile === source?.originalFileName &&
            row.start === binding.binding.start &&
            row.end === binding.binding.end &&
            binding.binding.names.length === 1 &&
            row.name === binding.binding.names[0] &&
            row.slot !== undefined,
        );
      const global = slot?.space === "global" ? mod.globals[slot.index - importCount(mod, "global")] : undefined;
      const type = target.contract.type;
      if (
        !binding ||
        witnesses?.length !== 1 ||
        !slot ||
        slot.space !== "global" ||
        !global ||
        physical.length !== 1 ||
        physical[0]!.desc.kind !== "global" ||
        physical[0]!.desc.index !== slot.index ||
        // (#8569) A binding the checker types a number is exported in the dynamic carrier its reads need.
        !(dynamic(type)
          ? global.type.kind === "externref"
          : physicalSlotMatches(witnesses[0]!.slot!, global.type, type)) ||
        global.mutable !== target.contract.mutable
      )
        gap(
          "exports",
          "global-export-join",
          "source binding slot, global ABI slot and physical export must join exactly",
          { bindingId: plan.id },
        );
      if (witExports)
        gap("wit.exports", "unmapped-wit-export", "public global exports have no scalar WIT callable mapping", {
          bindingId: plan.id,
          sourceFile: source?.originalFileName,
          unitId: binding?.row.unitId ?? undefined,
        });
      continue;
    }
    const unitId = target?.plan.intent.kind === "callable" ? target.plan.intent.unitId : undefined;
    const declaration = unitId && captures.get(unitId);
    const slot = emittedProgramBindingIndex(emission, contract.targetId);
    const exports = mod.exports.filter((row) => row.name === contract.externalName);
    if (
      !target ||
      target.contract.kind !== "callable" ||
      declaration?.slots !== "primitive" ||
      !slot ||
      slot.space !== "function" ||
      exports.length !== 1 ||
      exports[0]!.desc.kind !== "func" ||
      !exportReaches(mod, guard, exports[0]!, slot.index)
    )
      gap(
        "exports",
        "export-binding-join",
        "source unit, export ABI and actual function-space export must join exactly",
        { bindingId: plan.id, unitId },
      );
    else {
      const callable = target.contract;
      const fn = mod.functions[slot.index - importCount(mod, "func")];
      const signature = fn && mod.types[fn.typeIdx];
      if (
        !signature ||
        signature.kind !== "func" ||
        signature.params.length !== declaration.params.length ||
        signature.results.length !== declaration.results.length ||
        [...signature.params, ...signature.results].some((type) => !numeric(type)) ||
        signature.params.some(
          (type, index) => !physicalSlotMatches(declaration.params[index]!, type, callable.params[index]),
        ) ||
        signature.results.some(
          (type, index) => !physicalSlotMatches(declaration.results[index]!, type, callable.results[index]),
        )
      )
        gap(
          "exports",
          "physical-signature",
          "actual physical export signature disagrees with primitive source capture",
          { bindingId: plan.id, unitId },
        );
      else {
        if (witExports) captureWitExport(contract.externalName, plan.id, unitId!, declaration, witExports, gap);
        const signature = exportSignatureForSlots(declaration.params, declaration.results);
        if (signature) signatures[contract.externalName] = signature;
      }
    }
  }
  return joinedExports;
}
function captureWitExport(
  externalName: string,
  bindingId: IrBindingId,
  unitId: IrUnitId,
  declaration: PrimitiveDeclaration,
  exports: PreparedWitExport[],
  gap: GapRecorder,
): void {
  const association = { sourceFile: declaration.sourceFile, unitId, bindingId };
  if (
    !declaration.witParamNames ||
    declaration.witParamNames.length !== declaration.params.length ||
    declaration.witParamNames.some((name) => !name) ||
    declaration.params.some((kind) => kind === "promise") ||
    declaration.results.includes("promise")
  ) {
    gap(
      "wit.exports",
      "unmapped-wit-export",
      "complete source-owned scalar WIT callable signature is required",
      association,
    );
    return;
  }
  const params: PreparedWitExport["params"][number][] = [];
  for (const [index, kind] of declaration.params.entries()) {
    if (kind === "promise") return;
    params.push(Object.freeze({ sourceName: declaration.witParamNames[index]!, kind }));
  }
  const result = declaration.results[0];
  if (result === "promise") return;
  exports.push(Object.freeze({ externalName, params: Object.freeze(params), result: result ?? null, ...association }));
}
/** (#7874) A generator owner's plan and runtime are censused with its native frame; any other is async demand. */
const asyncDemand = (fn: Pick<PreparedIrFunction, "asyncPlan" | "asyncRuntime">): boolean =>
  fn.asyncPlan?.kind !== "generator" && Boolean(fn.asyncPlan || fn.asyncRuntime);
/**
 * The numeric presentation contract. (#7354 R) An authenticated native setup (standalone) owns reference values:
 * it asks for the detached finalization (`beginPreparedPresentationFinalization`), which widens the module and,
 * while the Prepared self-checks are on, authenticates the post-state against a copy, so the emission the receipts check
 * stays the completed one. (#10794) So does a program of numbers that holds references. Answers whether it is
 * needed.
 */
function checkResourceDemand(
  program: PreparedIrProgram,
  emission: EmittedPreparedIrProgram,
  backend: PreparedIrBackendOptions,
  library: PhysicalModulePrefix | undefined,
  gap: GapRecorder,
): boolean {
  const mod = emission.module;
  const runtime = program.runtime.filter((row) => row.backend === backend.backend && row.target === backend.target);
  let native: NativeSetupSlots | undefined;
  if (runtime.length !== 1) gap("runtime", "runtime-projection", "one genuine selected runtime projection is required");
  else {
    const manifest = runtime[0]!.prepared.manifest;
    const census = runtimeCensus(program, emission, backend, manifest.providers);
    native = census?.native;
    if (
      manifest.hostCapabilities.length ||
      manifest.hostCapabilityRecords.length ||
      !census ||
      runtime[0]!.prepared.functions.some(asyncDemand)
    )
      gap("runtime", "runtime-demand", "host provider or async demand is outside this numeric presentation contract");
  }
  if (program.ir.functions.some(asyncDemand) || unjoinedSupport(program, native) || mod.asyncFunctions.size)
    gap("async", "async-demand", "source and prepared runtime must independently prove no async/support demand");
  if (
    mod.imports.length ||
    mod.stringPool.length ||
    mod.stringLiteralValues.size ||
    mod.externClasses.length ||
    mod.nodeBuiltinModules.size ||
    mod.jsxImportSource !== undefined
  )
    gap(
      "resources",
      "resource-demand",
      "live imports/string/extern/JSX resources require an explicit presentation contract",
    );
  if (mod.exportSignatures !== undefined)
    gap(
      "exportSignatures",
      "boundary-metadata",
      "numeric boundary absence must be preserved, not filled with all-other rows",
    );
  if (native && referenceDemand(mod, withLibrarySlots(native, library)))
    gap(
      "physical",
      "widening-demand",
      "nondefaultable reference widening needs a separately authenticated physical post-state",
    );
  return native !== undefined || referenceDemand(mod, undefined);
}
function joinStartup(
  program: PreparedIrProgram,
  emission: EmittedPreparedIrProgram,
  input: IrWholeProgramPreparationInput,
  gap: GapRecorder,
): IrProgramPresentationStartup {
  const mod = emission.module;
  const executable = program.startup.filter(runsAtStartup);
  if (
    program.startup.length !== program.inventory.sources.length ||
    program.startup.some(
      (row, index) =>
        row.sourceId !== program.inventory.sources[index]?.id ||
        row.gaps.length ||
        row.invocation.target !== input.policy.target ||
        row.executable !== hasStartupWork(row),
    )
  )
    gap(
      "startup",
      "startup-census",
      "source order, executable evaluations and startup policy must be complete and consistent",
    );
  const boundary = emittedModuleBoundary(emission);
  const adapterIndex = boundary?.startup;
  const libraryStart = emittedLibraryStart(emission);
  if (Boolean(boundary?.guard) !== executable.some((row) => moduleEnforcesStartup(row.invocation)))
    gap("startup", "startup-guard", "start-up and exports are guarded exactly when the host calls start-up itself");
  if (preparedValidationEnabled() && boundary?.guard && !moduleGuardHolds(mod, boundary))
    gap("startup", "startup-guard", "the module state must be private, start fresh and be set only by start-up");
  let startup: IrProgramPresentationStartup = Object.freeze({ kind: "none", hasTopLevelStatements: false });
  if (executable.length === 0 && libraryStart.length === 0) {
    if (
      adapterIndex !== undefined ||
      mod.startFuncIdx !== undefined ||
      program.startup.some((row) => row.invocation.kind !== "none")
    )
      gap(
        "startup",
        "unexpected-startup",
        "zero executable demand must have no authenticated startup adapter or Wasm start",
      );
  } else {
    const unitIds = Object.freeze(executable.flatMap((row) => (row.unitId ? [row.unitId] : [])));
    if (adapterIndex !== undefined) {
      const adapter = mod.functions[adapterIndex - importCount(mod, "func")];
      const signature = adapter && mod.types[adapter.typeIdx];
      const required = rowsByKey(program.abi.entries, ({ plan }) =>
        plan.intent.kind === "callable" && plan.slotPolicy === "required" ? plan.intent.unitId : undefined,
      );
      const slots = unitIds.map((unitId) => {
        const matches = required.get(unitId);
        return matches?.length === 1 ? emittedProgramBindingIndex(emission, matches[0]!.plan.id) : undefined;
      });
      const calls = adapter && startupAdapterCalls(mod, adapter, boundary?.guard);
      slots.unshift(...libraryStart.map((index) => ({ space: "function" as const, index })));
      if (
        !signature ||
        signature.kind !== "func" ||
        signature.params.length ||
        signature.results.length ||
        calls?.length !== slots.length ||
        calls.some((index, at) => slots[at]?.space !== "function" || index !== slots[at]?.index)
      )
        gap(
          "startup",
          "startup-call-order",
          "completed adapter must call each authenticated startup unit once in semantic order",
        );
    }
    if (
      unitIds.length !== executable.length ||
      adapterIndex === undefined ||
      !mod.functions[adapterIndex - importCount(mod, "func")]
    )
      gap("startup", "startup-adapter", "executable source units require a genuine completed physical startup adapter");
    else if (
      !input.deferTopLevelInit &&
      executable.every((row) => row.invocation.kind === "wasm-start") &&
      mod.startFuncIdx === adapterIndex
    )
      startup = Object.freeze({
        kind: "wasm-start",
        hasTopLevelStatements: executable.length > 0,
        adapterIndex,
        unitIds,
      });
    else if (
      input.deferTopLevelInit &&
      executable.every((row) => row.invocation.kind === "deferred-export") &&
      mod.startFuncIdx === undefined &&
      mod.exports.filter(
        (row) => row.name === "__module_init" && row.desc.kind === "func" && row.desc.index === adapterIndex,
      ).length === 1
    )
      startup = Object.freeze({
        kind: "deferred-export",
        hasTopLevelStatements: true,
        adapterIndex,
        unitIds,
        exportName: "__module_init",
      });
    else
      gap(
        "startup",
        "startup-disposition",
        "authenticated adapter and actual start/export disagree with captured invocation policy",
      );
  }
  return startup;
}
/** One synchronous source-capture/driver transaction, never an emitted-packet input. */
export function prepareIrProgramPresentation(request: IrProgramPresentationRequest): IrProgramPresentationResult {
  const gaps: IrProgramPresentationGap[] = [];
  const gap = (
    field: string,
    code: string,
    detail: string,
    association: Partial<IrProgramPresentationGap> = {},
  ): void => {
    gaps.push(Object.freeze({ ...association, field, code, detail }));
  };
  const capture = capturePresentation(request, gap);
  if (gaps.length) return unsupported(gaps);
  const { callTargetProfiling: callTargets, truthinessProfiling: truthiness } = capture.context.options;
  const hashesByFile = new Map(
    capture.backend.mapCallTargetSites || capture.backend.mapTruthinessSites
      ? [...capture.context.sourcesContent].map(([file, text]) => [file, artifactHash(new TextEncoder().encode(text))])
      : [],
  );
  const input =
    callTargets && capture.backend.mapCallTargetSites && callTargets.sites.some((site) => site.kind === "unit")
      ? { ...capture.input, inlineProfile: { profile: callTargets, hashesByFile } }
      : capture.input;
  const run = () => runIrProgramDriver(input, capture.backend, request.library);
  const { performanceReport } = capture.context.options;
  const isReported = performanceReport === true || performanceReport === "unknowns";
  let stringRoutes: readonly ts.Node[] | undefined = performanceReport === "unknowns" ? [] : undefined;
  const isTraced = capture.backend.sourceMap || isReported;
  const result = isTraced
    ? loweringTrace.record(run, {
        placesCode: capture.backend.sourceMap,
        observeStringMethods: stringRoutes && ((places) => void (stringRoutes = places as readonly ts.Node[])),
      })
    : run();
  if (result.kind !== "emitted") return result;
  const { program, emission } = result;
  const mod = emission.module;
  if ((truthiness && capture.backend.mapTruthinessSites) || (callTargets && capture.backend.mapCallTargetSites)) {
    const sourceHashes = new Map(
      program.inventory.sources.map((source) => [source.id, hashesByFile.get(source.originalFileName)]),
    );
    const sites = new Map(
      [...program.inventory.allUnits, ...program.derivedUnits].flatMap((unit) => {
        const sourceSha256 = sourceHashes.get(unit.sourceId);
        return sourceSha256 === undefined ? [] : [[unit.id, { sourceId: unit.sourceId, sourceSha256 }] as const];
      }),
    );
    if (truthiness && capture.backend.mapTruthinessSites) registerTruthinessProfile(mod.types, truthiness, sites);
    if (callTargets && capture.backend.mapCallTargetSites) {
      const facts = guardedCallFacts(callTargets, () => preparedCallPlan(program.ir.functions).edges.values());
      registerCallTargetProfile(mod.types, callTargets, sites, facts);
    }
  }
  const physical = emittedPhysicalSetupPlan(emission);
  if (physical.backend !== capture.backend.backend || physical.target !== capture.backend.target)
    gap("backend", "physical-profile", "completed physical plan must belong to the selected backend and target");
  emittedSupportFunctionReceipts(emission);
  const captures = joinDeclarations(program, capture, gap);
  const signatures: Record<string, ExportSignature> = Object.create(null);
  const mixed = [...captures.values()].some(promiseResult);
  const witExports: PreparedWitExport[] | undefined = capture.context.options.wit ? [] : undefined;
  const joinedExports = checkAbiExports(program, emission, capture, captures, gap, signatures, witExports);
  if (witExports && (mixed || mod.imports.length)) {
    const promise = [...captures].find(([, declaration]) => promiseResult(declaration));
    gap(
      "wit.resources",
      "unmapped-wit-resources",
      "requested scalar WIT requires no Promise, import or detached reference demand",
      {
        sourceFile: promise?.[1].sourceFile ?? capture.input.entrySource.fileName,
        unitId: promise?.[0],
      },
    );
  }
  // A Promise-returning source callable crosses only into a JS host, whose presentation lane is parked (#8057).
  if (mixed) gap("runtime", "mixed-projection", "a Promise-returning presentation has no projection on this target");
  const detached = checkResourceDemand(program, emission, capture.backend, request.library, gap);
  if (detached && capture.context.options.standaloneAllocationOwnerExport !== undefined)
    gap(
      "options.standaloneAllocationOwnerExport",
      "allocation-owner-demand",
      "allocation owner stamping rewrites the types a detached finalization has already planned",
    );
  const startup = joinStartup(program, emission, capture.input, gap);
  if (!request.library && !mod.functions.length !== !program.inventory.terminalUnits.length)
    gap("emission", "empty-population", "presentation requires an empty module exactly for an empty script");
  for (const entry of emittedNativeRealmSlots(emission)?.inspection ?? []) {
    if (
      joinedExports.has(entry.name) ||
      !mod.exports.some((row) => row.name === entry.name && row.desc.kind === "func" && row.desc.index === entry.index)
    )
      gap("exports", "unjoined-physical-export", "exception reader export mismatch");
    else joinedExports.add(entry.name);
  }
  const physicalExportNames = new Set<string>();
  for (const row of mod.exports) {
    if (row.desc.kind !== "func" && row.desc.kind !== "global") continue;
    const duplicate = physicalExportNames.size === physicalExportNames.add(row.name).size;
    if (
      duplicate ||
      (!joinedExports.has(row.name) &&
        !(
          row.desc.kind === "func" &&
          startup.kind === "deferred-export" &&
          row.name === startup.exportName &&
          row.desc.index === startup.adapterIndex
        ))
    )
      gap(
        "exports",
        "unjoined-physical-export",
        "physical function/global exports require unique authenticated source or startup joins",
      );
  }
  if (gaps.length) return unsupported(gaps);
  if (Object.keys(signatures).length) mod.exportSignatures = Object.freeze(signatures);
  const support = emittedSupportFunctionReceipts(emission);
  if (capture.backend.target === "standalone") {
    const indexOf = (role: IrSyntheticUnitRole) => {
      const unit = program.derivedUnits.find((derived) => derived.role === role);
      return unit && emittedProgramBindingIndex(emission, irUnitCallableBindingId(unit.id));
    };
    const normalize = indexOf("runtime-support:property-read-base");
    mod.stackOverflow = indexOf("runtime-support:stack-overflow")?.index;
    const runtime = emittedNativeRealmSlots(emission);
    if (runtime?.numericCarriers) registerNumberSlots(mod.types, runtime.numericCarriers);
    if (runtime?.builtinSingletons) {
      const nonProgram = new Set(support.map(({ index }) => index));
      const startupAdapter = emittedModuleBoundary(emission)?.startup;
      if (startupAdapter !== undefined) nonProgram.add(startupAdapter);
      const program = new Set(mod.functions.flatMap((_, index) => (nonProgram.has(index) ? [] : [index])));
      registerBuiltinSingletonReads(mod.types, { ...runtime.builtinSingletons, program });
    }
    const slots = runtime?.sourceObjects;
    const get = slots?.find((row) => row.feature === "js.object.get");
    const guard = slots?.find((row) => row.feature === "js.object.is-ordinary-carrier");
    const receiverLayout = runtime?.receiverLayout && {
      ...runtime.receiverLayout,
      ...(emittedPhysicalSetupPlan(emission).sealedClasses && {
        sealedAllocations: sealedAllocations(program.ir.functions),
      }),
    };
    if (get) {
      // Numeric consumers need the read identity even when no compact allocation is possible.
      const probes = slots!
        .filter(
          ({ feature }) =>
            feature === "js.object.get-index" ||
            feature === "js.object.try-element-field-read" ||
            feature === "js.object.try-read-string-prototype-data" ||
            feature === "js.object.try-read-function-prototype-data",
        )
        .map(({ index }) => index);
      const globalVariables = runtime?.globalVariables;
      const reads = { get: get.index, receiverLayout, numbers: runtime?.numericCarriers, probes, globalVariables };
      if (guard && normalize?.space === "function")
        registerPropertyReadSlots(mod.types, { ...reads, guard: guard.index, normalize: normalize.index });
      else if (
        probes.length ||
        globalVariables ||
        (receiverLayout && (!receiverLayout.recordsOnly || receiverLayout.cursor || receiverLayout.hintedLookups))
      )
        registerPropertyReadSlots(mod.types, reads);
    }
  }
  const { inventory, units, derivedUnits, abi } = program;
  const presentation = Object.freeze({
    kind: "prepared-presentation" as const,
    program: Object.freeze({
      inventory,
      units,
      derivedUnits,
      abi,
      ...(isReported && { reported: reportedProgram(program, capture.input, stringRoutes) }),
    }),
    emission,
    output: Object.freeze({
      ...capture.context,
      preparedStartup: startup,
      ...(capture.context.options.regExpLink === "separate" && { regExpSlots: regExpEngineSlots(support) }),
    }),
    startup,
    ...(detached ? { requiresDetachedFinalization: true as const } : {}),
  });
  if (detached)
    detachedPresentations.set(presentation, {
      plan: emittedPhysicalSetupPlan(emission),
      original: observeModuleData(mod),
    });
  if (witExports)
    witPresentations.set(presentation, {
      emission,
      module: mod,
      plan: emittedPhysicalSetupPlan(emission),
      view: Object.freeze({ entryFile: capture.input.entrySource.fileName, exports: Object.freeze(witExports) }),
      original: observeModuleData(mod),
    });
  return presentation;
}

function promiseContractMatches(
  declaration: PrimitiveDeclaration,
  promise: Extract<PreparedIrProgram["abi"]["entries"][number]["contract"], { kind: "callable" }>["promise"],
): boolean {
  if (!declaration.fulfillment) return promise === undefined;
  return Boolean(
    promise &&
    promise.kind === "canonical-promise" &&
    promise.version === 1 &&
    promise.consumerContract === "promise-only" &&
    promise.settlementTiming === "always-async" &&
    promise.rejectionType === "dynamic" &&
    (declaration.fulfillment === "void"
      ? promise.fulfillmentType === null
      : sourceSlotMatches(declaration.fulfillment, promise.fulfillmentType ?? undefined)),
  );
}
/** (#8016) An export names its unit, or, in a module that guards its exports, the unit's entry. */
function exportReaches(
  mod: WasmModule,
  guard: ModuleBoundaryReceipt["guard"],
  { name, desc }: WasmModule["exports"][number],
  unit: number,
): boolean {
  if (!guard) return desc.index === unit;
  const entry = mod.functions[desc.index - importCount(mod, "func")];
  return entry !== undefined && boundaryEntryTarget(mod, entry, guard, opensAtStart(name)) === unit;
}
export interface PreparedPresentationFinalization {
  readonly outputModule: WasmModule;
}
export interface PreparedPresentationFinalizationReceipt {
  readonly kind: "prepared-presentation-finalization";
  readonly phase: "after-reference-widening";
  /** Both are `"unchecked"` when the Prepared self-checks were off at presentation, so nothing was observed to compare. */
  readonly widenedSlots: number | "unchecked";
  readonly originalEmissionUnchanged: true | "unchecked";
}
type DetachedPresentation = Extract<IrProgramPresentationResult, { kind: "prepared-presentation" }>;
const detachedPresentations = new WeakMap<
  DetachedPresentation,
  { readonly plan: PhysicalSetupPlan; readonly original: readonly DataObservation[] }
>();
interface FinalizationObservation {
  readonly presentation: DetachedPresentation;
  readonly plan: PhysicalSetupPlan;
  readonly original: readonly DataObservation[];
  readonly output: readonly DataObservation[];
  readonly widening?: ReadonlyMap<object, ReadonlyMap<PropertyKey, ValType>>;
}
const finalizations = new WeakMap<PreparedPresentationFinalization, FinalizationObservation>();
/** A finite data copy preserves graph identity and property descriptors, never invokes accessors. */
function copyModuleData(module: WasmModule): WasmModule {
  const memo = new Map<object, object>();
  const buffers = new Map<ArrayBuffer, ArrayBuffer>();
  const copy = (value: unknown): unknown => {
    if (typeof value === "function" || typeof value === "symbol") finalizationFailure("unsupported-data");
    if (value === null || typeof value !== "object") return value;
    const prior = memo.get(value);
    if (prior) return prior;
    const prototype = Object.getPrototypeOf(value);
    let result: object;
    if (prototype === Map.prototype) result = new Map();
    else if (prototype === Set.prototype) result = new Set();
    else if (prototype === Uint8Array.prototype) {
      const bytes = value as Uint8Array;
      if (!(bytes.buffer instanceof ArrayBuffer)) return finalizationFailure("unsupported-buffer");
      let buffer = buffers.get(bytes.buffer);
      if (!buffer) {
        buffer = bytes.buffer.slice(0);
        buffers.set(bytes.buffer, buffer);
      }
      result = new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength);
    } else if (Array.isArray(value) && prototype === Array.prototype) result = [];
    else if (prototype === Object.prototype || prototype === null) result = Object.create(prototype);
    else return finalizationFailure("unsupported-prototype");
    memo.set(value, result);
    if (value instanceof Map)
      for (const [key, entry] of Map.prototype.entries.call(value))
        (result as Map<unknown, unknown>).set(copy(key), copy(entry));
    if (value instanceof Set)
      for (const entry of Set.prototype.values.call(value)) (result as Set<unknown>).add(copy(entry));
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!Object.hasOwn(descriptor, "value")) finalizationFailure("unsupported-accessor");
      if (value instanceof Uint8Array && typeof key === "string" && /^\d+$/.test(key)) continue;
      Object.defineProperty(result, key, { ...descriptor, value: copy(descriptor.value) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(result);
    return result;
  };
  const output = copy(module) as WasmModule;
  copyNumberSlots(module.types, output.types);
  copyPropertyReadSlots(module.types, output.types);
  copyBuiltinSingletonReads(module.types, output.types);
  copyTruthinessProfile(module.types, output.types);
  copyCallTargetProfile(module.types, output.types);
  return output;
}
function wideningSlots(mod: WasmModule): ReadonlyMap<object, ReadonlyMap<PropertyKey, ValType>> {
  const result = new Map<object, Map<PropertyKey, ValType>>();
  const add = (parent: object, key: PropertyKey, type: ValType): void => {
    if (type.kind !== "ref") return;
    const slots = result.get(parent) ?? new Map<PropertyKey, ValType>();
    slots.set(key, type);
    result.set(parent, slots);
  };
  const type = (row: TypeDef): void => {
    switch (row.kind) {
      case "func":
        row.params.forEach((val, index) => add(row.params, String(index), val));
        row.results.forEach((val, index) => add(row.results, String(index), val));
        break;
      case "struct":
        row.fields.forEach((field) => add(field, "type", field.type));
        break;
      case "array":
        add(row, "element", row.element);
        break;
      case "rec":
        row.types.forEach(type);
        break;
      case "sub":
        type(row.type);
        break;
    }
  };
  const visited = new Set<Instr[]>();
  const body = (rows: Instr[]): void => {
    if (visited.has(rows)) return;
    visited.add(rows);
    for (const row of rows) {
      if ("blockType" in row && row.blockType.kind === "val") add(row.blockType, "type", row.blockType.type);
      switch (row.op) {
        case "block":
        case "loop":
        case "try_table":
          body(row.body);
          break;
        case "if":
          body(row.then);
          if (row.else) body(row.else);
          break;
        case "try":
          body(row.body);
          row.catches.forEach((entry) => body(entry.body));
          if (row.catchAll) body(row.catchAll);
          break;
      }
    }
  };
  mod.types.forEach(type);
  for (const fn of mod.functions) {
    fn.locals.forEach((local) => add(local, "type", local.type));
    body(fn.body);
  }
  mod.globals.forEach((row) => add(row, "type", row.type));
  for (const row of mod.imports) if (row.desc.kind === "global") add(row.desc, "type", row.desc.type);
  return result;
}
export function beginPreparedPresentationFinalization(
  presentation: DetachedPresentation,
): PreparedPresentationFinalization {
  const record = detachedPresentations.get(presentation);
  if (!record || presentation.requiresDetachedFinalization !== true) finalizationFailure("invalid-presentation");
  detachedPresentations.delete(presentation);
  const { plan, original } = record;
  for (const row of original) verifyDataObservation(row);
  if (emittedPhysicalSetupPlan(presentation.emission) !== plan) finalizationFailure("invalid-presentation");
  const released = releaseOwnedFunctions(presentation.emission.module);
  // (#8794) The copy keeps the original comparable; without observations of it the finalizers rewrite the module itself.
  const outputModule = original.length > 0 ? copyModuleData(released) : released;
  const output = observeModuleData(outputModule);
  const token = Object.freeze({ outputModule });
  finalizations.set(token, {
    presentation,
    plan,
    original,
    output,
    widening: output.length > 0 ? wideningSlots(outputModule) : undefined,
  });
  return token;
}
export function completePreparedPresentationFinalization(
  token: PreparedPresentationFinalization,
): PreparedPresentationFinalizationReceipt {
  const observation = finalizations.get(token);
  if (!observation) finalizationFailure("invalid-token");
  finalizations.delete(token);
  try {
    for (const row of observation.original) verifyDataObservation(row);
  } catch {
    finalizationFailure("original-changed");
  }
  const isObserved = observedWideningMembership(observation.original, observation.output, observation.widening);
  const replacements = new Set<object>();
  for (const row of observation.output)
    verifyDataObservation(row, observation.widening?.get(row.value), isObserved, replacements);
  if (emittedPhysicalSetupPlan(observation.presentation.emission) !== observation.plan)
    finalizationFailure("original-changed");
  return Object.freeze({
    kind: "prepared-presentation-finalization",
    phase: "after-reference-widening",
    widenedSlots: observation.widening
      ? [...observation.widening.values()].reduce((total, slots) => total + slots.size, 0)
      : "unchecked",
    originalEmissionUnchanged: observation.original.length > 0 ? true : "unchecked",
  });
}

interface WitPresentationObservation {
  readonly emission: EmittedPreparedIrProgram;
  readonly module: WasmModule;
  readonly plan: PhysicalSetupPlan;
  readonly view: PreparedWitView;
  readonly original: readonly DataObservation[];
}
const witPresentations = new WeakMap<object, WitPresentationObservation>();
/** Requested-only, authentic completed presentation view; never a caller data capability. */
export function preparedPresentationWitView(
  presentation: Extract<IrProgramPresentationResult, { kind: "prepared-presentation" }>,
  module: WasmModule,
): PreparedWitView {
  const observation = witPresentations.get(presentation);
  if (!observation) throw new Error("prepared presentation WIT: invalid presentation");
  if (module !== observation.module) throw new Error("prepared presentation WIT: foreign module");
  try {
    for (const row of observation.original) verifyDataObservation(row);
    emittedSupportFunctionReceipts(observation.emission);
    if (emittedPhysicalSetupPlan(observation.emission) !== observation.plan)
      throw new Error("prepared presentation WIT: physical plan changed");
  } catch (error) {
    witPresentations.delete(presentation);
    throw error;
  }
  return observation.view;
}
