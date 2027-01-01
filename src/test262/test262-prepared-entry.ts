// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LinearOnlyStep } from "../ir/prepared-program/linear-only-steps.js";
import type { IrWholeProgramPreparationInput } from "../ir/prepared-program/program-preparation.js";
import { ConsoleAborts, consoleLibrary, holdsNodeLibrary } from "../compiler/console-library.js";
import { GLOBAL_LIBRARIES } from "../compiler/global-libraries.js";
import { intlLibrary } from "../compiler/intl-library.js";
import { imageOf, type LibraryImage } from "../compiler/library-image.js";
import { joinWebLibrary } from "../compiler/web-library.js";
import { libraryConflict } from "../ir/realm-library/demand.js";
import {
  type DemandedLibraries,
  demandedLibraries,
  parsedDynamicCode,
  markSuppliedSource,
  missesCompiledGlobal,
  missesLibraryName,
  type RealmLibrarySupply,
  type SourceSupply,
  withLibrarySources,
} from "../compiler/realm-library-supply.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import type { CompileError, CompileOptions, CompileResult } from "../index.js";
import { virtualFilename, type VirtualLocation } from "../shared/contracts/virtual-filename.js";
import { type AnalyzeOptions, analyzeMultiSource, type MultiTypedAST } from "../checker/index.js";
import {
  multiFileScriptKind,
  normalizeMultiFileName,
  type ProjectModuleResolutions,
} from "../checker/multi-file-paths.js";
import { ts } from "../ts-api.js";
import { makesRealms, realmCopyCount } from "../ir/realm/realm-entry.js";
import { SHADOW_REALM_LIBRARY } from "../compiler/shadow-realm-library.js";
import { withEveryRealmLibrary } from "../ir/realm/realm-library-text.js";
import { deferredModulesFile, isDeferredModulesFile } from "../shared/contracts/deferred-modules.js";
import { withDeferredModules } from "./deferred-modules.js";
import { sloppyScriptOrError } from "../frontend/eval/script.js";
import { realmCodeHolder, withRealmTexts } from "./realm-texts-in-files.js";
import { REALM_CODE_FILE } from "../shared/contracts/realm-code-file.js";
import { elideDeadCode } from "./prepared-dead-bindings.js";
import { withRuntimeEval } from "./runtime-eval.js";
import type { LaneWidth } from "../shared/contracts/build-preference.js";
import type { WrittenOver } from "../shared/written-over-source.js";
import { type Graph, markedAsWritten, withWrittenForms } from "./prepared-inlined-evals.js";
import { type ForcedMisses, withForcedMisses } from "../shared/contracts/forced-misses.js";
import { KeptAnalysis } from "./kept-analysis.js";
import { importableNames, linkedGraph, retainElidedImports } from "./prepared-importable-modules.js";
import { linkError } from "./prepared-module-linking.js";
import { sameBytes } from "./same-bytes.js";
import {
  preparedFrontendRejectionObservation,
  runPreparedIrPipelinePresentation,
  sourceFailsCompileGates,
  type PipelineInput,
} from "../compiler.js";
import type { PreparedIrPipelinePresentationResult } from "../compiler/ir-program-presentation.js";
import type { JavaScriptAdapterManifestV1 } from "../adapter-manifest.js";
import { emittedPhysicalSetupPlan } from "../ir/prepared-program/program-consumer.js";
import { freezePreparedIrValue } from "../ir/prepared-program/program.js";
import {
  type LiteralDynamicCodeSource,
  type LiteralDynamicCodeText,
  isLiteralDynamicCodeFile,
  literalDynamicCodeTexts,
  pairLiteralDynamicCodeSources,
  sourcesBesideEntry,
} from "../ir/eval/literal-dynamic-code.js";
import { literalFunctionDeclaration, usesReservedDynamicFunctionPrefix } from "../ir/eval/function-site-texts.js";
import { failResult } from "../compiler/output.js";
import { relocateSourceMap, type SourceMapV3 } from "../emit/sourcemap.js";
import { keepSourcePlaces, readableScript } from "../compiler/readable-script.js";
import { type UnknownsOfSources, unknownsOfSources } from "../compiler/program-unknowns.js";
import { type ProgramSpeed, programSpeed } from "../compiler/program-performance-report.js";
import type { PerformanceReport } from "../ir/text/performance-report.js";
import type { ProvenOperation } from "../ir/text/type-proofs.js";
import { GivenUp } from "../ir/analysis/object-flow/given-up.js";
import { standaloneSourceAnalysis } from "../compiler/prepared-source-analysis.js";
import {
  type CompileBackend,
  type CompileTarget,
  preparedBackendTarget,
  requestedCompileTarget,
  resolveCompileTargetProfile,
} from "../target-profile.js";
import { AbortBodies, type AbortBodyRow, type AbortSiteRow } from "../ir/control-flow/abort-bodies.js";
import { type LocatePlace, type UnsupportedCode, UnsupportedThrows } from "../ir/control-flow/unsupported-throws.js";

type DeadCodeElision = typeof elideDeadCode;
type Pipeline = typeof runPreparedIrPipelinePresentation;
type UnlowerableBodies = "abort" | "refuse" | "throw";

export interface RequiredPreparedRequest {
  readonly kind: "prepared-program-required";
  readonly version: 1;
}
export interface Test262CompileOptions extends CompileOptions {
  readonly wholeProgram?: RequiredPreparedRequest;
  readonly linearPropertyReadProfiling?: CompileOptions["propertyReadProfiling"];
  readonly backend?: "wasmgc" | "linear";
  /** (#8054) A Prepared compile of a package graph resolved on disk: the import edges `keyedProjectGraph` found. */
  readonly projectResolutions?: ProjectModuleResolutions;
  readonly guestFiles?: Readonly<Record<string, VirtualLocation>>;
  /** Candidate argument lists for dynamic Function calls in imported modules. */
  readonly observedFunctionTexts?: readonly (readonly string[])[];
  /** (#8373) The realm libraries a single-source program that names one of their keys gets. */
  readonly realmLibraries?: readonly RealmLibrarySupply[];
  /** (#9482) For a build whose size does not count: a program goes on one of them where it holds what the program needs. */
  readonly libraryImages?: readonly LibraryImage[];
  /** (#9294) The program stands on such an image alone: where it does not fit, the compile fails. */
  readonly needsImage?: boolean;
  /** (#8722) The sources have the Module goal by their metadata, even those that import and export nothing. */
  readonly moduleGoal?: boolean;
  /** (#8894) The modules only an `import()` loads, by file name: startup does not run them. */
  readonly importableModules?: Record<string, string>;
  /** (#8635) The sources are a library, or a program on one. */
  readonly sharesRealm?: true;
  /** (#9912) `ProgramGoal.globalNames`. */
  readonly globalNames?: readonly string[];
  /** (#9504) `IrWholeProgramPreparationInput.joinSources`. */
  readonly joinSources?: IrWholeProgramPreparationInput["joinSources"];
  readonly completeModule?: PipelineInput["completeModule"];
  /** The run-time checks that miss, so that their slow paths run. */
  readonly forcedMisses?: ForcedMisses;
  /**
   * (#9021) `"throw"`: code that cannot be compiled throws a catchable Error when it is reached, and
   * {@link requiredPreparedUnsupportedCode} lists it. Omitted, it ends the program, so that no test262 or benchmark
   * verdict counts it as compiled.
   */
  readonly unsupportedCode?: "throw";
}
export interface RequiredPreparedEmissionObservation {
  readonly schema: "test262-required-prepared-emission-v1";
  readonly backend: "wasmgc" | "linear";
  readonly target: ReturnType<typeof preparedBackendTarget>;
  readonly requestedTarget: "gc" | "linear" | "standalone" | "wasi";
  readonly units: {
    readonly sources: readonly { readonly id: string; readonly file: string }[];
    readonly original: readonly string[];
    readonly emitted: readonly string[];
    readonly physical: readonly string[];
    readonly abi: readonly string[];
  };
}
export interface RequiredPreparedFrontendFailure {
  readonly schema: "test262-required-prepared-frontend-failure-v1";
  /** `resolution` (#9199): the entry parses, and it cannot be linked. */
  readonly phase: "syntax" | "early" | "resolution";
  readonly backend: "wasmgc" | "linear";
  readonly target: "gc" | "linear" | "standalone" | "wasi";
  readonly diagnostics: readonly CompileError[];
  readonly sources: readonly { readonly file: string; readonly text: string }[];
}
type PipelineFailure =
  | Exclude<PreparedIrPipelinePresentationResult, { kind: "artifacts" }>
  | { readonly kind: "adapter-unsupported"; readonly detail: string };
type UnsupportedFailure = Extract<PipelineFailure, { kind: "unsupported" }>;
/** Detached diagnostic DATA, never a raw output artifact or opaque thrown cause. */
export type RequiredPreparedFailure =
  | { readonly kind: "output-failed"; readonly errors: readonly CompileError[] }
  | {
      readonly kind: "unsupported";
      readonly phase: UnsupportedFailure["phase"];
      readonly failure: Omit<UnsupportedFailure["failure"], "cause">;
    }
  | Extract<PipelineFailure, { kind: "presentation-unsupported" | "adapter-unsupported" }>;

function invalidRequest(detail: string): never {
  throw new TypeError(`test262 prepared entry: ${detail}`);
}
function ownData(value: object, key: PropertyKey): PropertyDescriptor {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !Object.hasOwn(descriptor, "value")) invalidRequest(`own DATA field required: ${String(key)}`);
  return descriptor;
}
/** This check runs before any options merge, spread or getter. */
function requireRequest(options: Test262CompileOptions): void {
  if (options === null || typeof options !== "object") invalidRequest("options must be an object");
  const request: unknown = ownData(options, "wholeProgram").value;
  if (request === null || typeof request !== "object") invalidRequest("malformed wholeProgram request");
  if (Object.getPrototypeOf(request) !== Object.prototype && Object.getPrototypeOf(request) !== null)
    invalidRequest("request must be a plain DATA record");
  const keys = Reflect.ownKeys(request);
  if (keys.length !== 2 || !keys.includes("kind") || !keys.includes("version"))
    invalidRequest("closed request fields required");
  if (ownData(request, "kind").value !== "prepared-program-required" || ownData(request, "version").value !== 1)
    invalidRequest("unsupported wholeProgram request");
}
/** Options are DATA-only. */
function strictOptions(options: Test262CompileOptions): Test262CompileOptions {
  requireRequest(options);
  if (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null)
    invalidRequest("options require a plain DATA record");
  const copy: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(options)) {
    const descriptor = ownData(options, key);
    if (key === "wholeProgram") continue;
    if (typeof key !== "string") invalidRequest("symbol option");
    Object.defineProperty(copy, key, {
      value: descriptor.value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  // These are explicit strict-wrapper defaults, never a waiver for true.
  if (copy.sourceMap === undefined) copy.sourceMap = false;
  if (copy.optimize === undefined) copy.optimize = false;
  // (#8759, #9504) No data: a library supply reads its library when a program names it, and the last two are code.
  const { realmLibraries, libraryImages, joinSources, completeModule, ...data } = copy;
  const code = { realmLibraries, libraryImages, joinSources, completeModule };
  return Object.freeze({ ...(freezePreparedIrValue(data) as Test262CompileOptions), ...code } as Test262CompileOptions);
}
function sourceGraph(files: Record<string, string>, entryFile: string): Record<string, string> {
  if (files === null || typeof files !== "object" || typeof entryFile !== "string")
    invalidRequest("invalid source graph");
  if (Object.getPrototypeOf(files) !== Object.prototype && Object.getPrototypeOf(files) !== null)
    invalidRequest("source graph requires a plain DATA record");
  const copy: Record<string, string> = Object.create(null);
  const names = new Set<string>();
  for (const key of Reflect.ownKeys(files)) {
    if (typeof key !== "string") invalidRequest("symbol source name");
    const value: unknown = ownData(files, key).value;
    if (typeof value !== "string") invalidRequest(`source must be a string: ${key}`);
    const normalized = normalizeMultiFileName(key);
    if (names.has(normalized)) invalidRequest("duplicate normalized source name");
    if (isDeferredModulesFile(normalized)) invalidRequest(`source name ${key} is reserved for deferred modules`);
    names.add(normalized);
    Object.defineProperty(copy, key, { value, enumerable: true });
  }
  if (!names.has(normalizeMultiFileName(entryFile))) invalidRequest("entry absent from source graph");
  return copy;
}
/** (#8054) Every import edge joins two supplied sources: an importer or target outside the graph is a malformed request. */
function checkProjectResolutions(resolutions: unknown, files: Record<string, string>): void {
  if (resolutions === undefined) return;
  const names = new Set(Object.keys(files).map(normalizeMultiFileName));
  const supplied = (name: unknown): boolean => typeof name === "string" && names.has(normalizeMultiFileName(name));
  if (resolutions === null || typeof resolutions !== "object") invalidRequest("projectResolutions must be a record");
  for (const [importer, targets] of Object.entries(resolutions)) {
    if (!supplied(importer)) invalidRequest(`projectResolutions importer is not a supplied source: ${importer}`);
    if (targets === null || typeof targets !== "object")
      invalidRequest(`projectResolutions of ${importer} must be a record`);
    for (const [specifier, target] of Object.entries(targets)) {
      if (!supplied(target))
        invalidRequest(`projectResolutions target of ${importer} -> ${specifier} is not a supplied source`);
    }
  }
}

/** The frontend must retain EVERY supplied root, including unreachable fixtures. */
function completeAnalyzedGraph(
  files: Record<string, string>,
  entryFile: string,
  ast: ReturnType<typeof analyzeMultiSource>,
): boolean {
  const expected = new Map(Object.entries(files).map(([file, text]) => [normalizeMultiFileName(file), text]));
  if (
    ast.sourceFiles.length !== expected.size ||
    !ast.entryFile ||
    !ast.sourceFiles.includes(ast.entryFile) ||
    normalizeMultiFileName(ast.entryFile.fileName) !== normalizeMultiFileName(entryFile)
  )
    return false;
  for (const source of ast.sourceFiles) {
    const file = normalizeMultiFileName(source.fileName);
    if (!expected.has(file) || expected.get(file) !== source.text) return false;
    expected.delete(file);
  }
  return expected.size === 0;
}

interface DataRow {
  readonly object: object;
  readonly prototype: object | null;
  readonly extensible: boolean;
  readonly fields: readonly (readonly [PropertyKey, PropertyDescriptor])[];
  readonly bytes?: Uint8Array;
  readonly buffer?: ArrayBufferLike;
  readonly byteOffset?: number;
}

const byteArrayPrototype = Uint8Array.prototype;
const typedArrayPrototype: object = Object.getPrototypeOf(byteArrayPrototype);
const isBinaryView = ArrayBuffer.isView;
function typedArrayGetter<T>(key: PropertyKey): (view: object) => T {
  return Function.prototype.call.bind(Object.getOwnPropertyDescriptor(typedArrayPrototype, key)!.get!);
}
const typedArrayTag = typedArrayGetter<string | undefined>(Symbol.toStringTag);
const typedArrayBuffer = typedArrayGetter<ArrayBufferLike>("buffer");
const typedArrayOffset = typedArrayGetter<number>("byteOffset");
const arrayBufferMode = Function.prototype.call.bind(
  (Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "resizable") ??
    Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength"))!.get!,
) as (buffer: ArrayBufferLike) => boolean | number;

function fixedBinaryBuffer(view: object): ArrayBufferLike {
  const buffer = typedArrayBuffer(view);
  try {
    if (arrayBufferMode(buffer) !== true) return buffer;
  } catch {
    // Shared buffers do not have the ordinary ArrayBuffer slots.
  }
  return invalidRequest("unsupported binary buffer");
}
// Creating the intrinsic iterator validates attachment and bounds without reading bytes or metadata.
const validateTypedArray = Function.prototype.call.bind(byteArrayPrototype.values) as (view: object) => void;

/** Result metadata only, never frontend/Program/provider certification. */
function observeResult(value: object): readonly DataRow[] {
  const rows: DataRow[] = [];
  const seen = new Set<object>();
  const visit = (item: unknown): void => {
    if (item === null || typeof item !== "object") {
      if (typeof item === "function" || typeof item === "symbol") invalidRequest("non-DATA result metadata");
      return;
    }
    if (seen.has(item)) return;
    seen.add(item);
    const prototype = Object.getPrototypeOf(item);
    if (isBinaryView(item) || prototype === byteArrayPrototype) {
      if (prototype !== byteArrayPrototype || typedArrayTag(item) !== "Uint8Array")
        invalidRequest("unsupported binary prototype or brand");
      const buffer = fixedBinaryBuffer(item);
      // (#8793) Nothing can add a key to it from here on. Listing its keys, one per byte, took 3 s for a 6 MB module.
      Object.preventExtensions(item);
      rows.push({
        object: item,
        prototype,
        extensible: false,
        fields: [],
        bytes: new Uint8Array(item as Uint8Array),
        buffer,
        byteOffset: typedArrayOffset(item),
      });
      return;
    }
    if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null)
      invalidRequest("unsupported result metadata prototype");
    const fields = Reflect.ownKeys(item).map((key) => [key, ownData(item, key)] as const);
    rows.push({ object: item, prototype, extensible: Object.isExtensible(item), fields });
    for (const [, descriptor] of fields) visit(descriptor.value);
  };
  visit(value);
  return rows;
}
function unchanged(rows: readonly DataRow[]): boolean {
  for (const row of rows) {
    if (Object.getPrototypeOf(row.object) !== row.prototype || Object.isExtensible(row.object) !== row.extensible)
      return false;
    if (row.bytes) {
      validateTypedArray(row.object);
      if (typedArrayBuffer(row.object) !== row.buffer || typedArrayOffset(row.object) !== row.byteOffset) return false;
      if (!sameBytes(row.object as Uint8Array, row.bytes)) return false;
      continue;
    }
    const keys = Reflect.ownKeys(row.object);
    if (keys.length !== row.fields.length) return false;
    for (let index = 0; index < row.fields.length; index++) {
      const [key, previous] = row.fields[index]!;
      if (keys[index] !== key) return false;
      const current = Object.getOwnPropertyDescriptor(row.object, key);
      if (
        !current ||
        !Object.hasOwn(current, "value") ||
        !Object.is(current.value, previous.value) ||
        current.enumerable !== previous.enumerable ||
        current.configurable !== previous.configurable ||
        current.writable !== previous.writable
      )
        return false;
    }
  }
  return true;
}

type Artifacts = Extract<PreparedIrPipelinePresentationResult, { kind: "artifacts" }>;
interface ResultRecord extends Partial<ProgramSpeed> {
  readonly rows: readonly DataRow[];
  readonly outcome?: RequiredPreparedFailure;
  readonly frontendFailure?: RequiredPreparedFrontendFailure;
  readonly emission?: Artifacts["emission"];
  readonly base?: RequiredPreparedEmissionObservation;
  readonly binary?: Uint8Array;
  readonly adapterManifest?: JavaScriptAdapterManifestV1;
  readonly hostImportInventory?: NonNullable<CompileResult["hostImportInventory"]>;
  readonly abortBodies?: readonly AbortBodyRow[];
  readonly abortSites?: readonly AbortSiteRow[];
  readonly unsupportedCode?: readonly UnsupportedCode[];
}
const results = new WeakMap<CompileResult, ResultRecord>();
const linearResults = new WeakMap<
  CompileResult,
  { readonly linear: CompileResult; readonly lacks: ReadonlySet<LinearOnlyStep> }
>();
/** The shared emission for comparisons of the same IR. Keep track of any independent-build optimizations it lacks. */
export function sharedLinearEmission(result: CompileResult) {
  const paired = linearResults.get(result);
  return paired && { result: paired.linear, omittedSteps: [...paired.lacks] };
}
/**
 * (#9668) The program of `result`, compiled with `besideLinear`, for linear memory: what a compile with
 * `target: "linear"` and `laneWidth` answers. Undefined where such a compile goes another way, so it has to be made.
 */
export function linearResult(result: CompileResult, laneWidth: LaneWidth = 128): CompileResult | undefined {
  const { linear, lacks } = linearResults.get(result) ?? {};
  const isLacking = lacks && [...lacks].some((step) => !(step === "wide loops" && laneWidth === "open"));
  return isLacking || !linear?.success ? undefined : linear;
}
function current(result: CompileResult): ResultRecord | undefined {
  const record = results.get(result);
  if (!record) return undefined;
  try {
    if (!unchanged(record.rows)) throw new Error("result changed");
    if (record.emission) emittedPhysicalSetupPlan(record.emission);
    return record;
  } catch {
    results.delete(result); // Restoring changed result fields cannot reissue evidence.
    return undefined;
  }
}
/** Compiler emission observation only; never an execution or native-target receipt. */
export function requiredPreparedEmission(result: CompileResult): RequiredPreparedEmissionObservation | undefined {
  return current(result)?.base;
}
/** No registration API: only this adapter's genuine finalized result can report. */
export function requiredPreparedFinalArtifactObservation(result: CompileResult):
  | {
      readonly base: RequiredPreparedEmissionObservation;
      readonly binary: Uint8Array;
      readonly adapterManifest: JavaScriptAdapterManifestV1;
      readonly hostImportInventory: NonNullable<CompileResult["hostImportInventory"]>;
    }
  | undefined {
  const record = current(result);
  if (!record?.base || !record.binary || !record.adapterManifest || !record.hostImportInventory) return undefined;
  return Object.freeze({
    base: record.base,
    binary: new Uint8Array(record.binary),
    adapterManifest: record.adapterManifest,
    hostImportInventory: record.hostImportInventory,
  });
}
/** Located refusal stays separate from frontend diagnostics and execution proof. */
export function requiredPreparedFailure(result: CompileResult): RequiredPreparedFailure | undefined {
  return current(result)?.outcome;
}
/**
 * (#7354 U) The functions of a compiled program whose body is the run-time abort, in source order. A trap whose top
 * frame is one of their names is that abort.
 */
export function requiredPreparedAbortBodies(result: CompileResult): readonly AbortBodyRow[] | undefined {
  return current(result)?.abortBodies;
}
/**
 * (#7486) The run-time abort sites of a compiled program, by id. A trap that left an id in the exported global
 * `__js_value_unsupported_site` is that site's abort.
 */
export function requiredPreparedAbortSites(result: CompileResult): readonly AbortSiteRow[] | undefined {
  return current(result)?.abortSites;
}
/** (#9021) The places of a program compiled with `unsupportedCode: "throw"` that throw because they are not supported. */
export function requiredPreparedUnsupportedCode(result: CompileResult): readonly UnsupportedCode[] | undefined {
  return current(result)?.unsupportedCode;
}
/** (#9476) The report of a program compiled with `performanceReport: true`. */
export function requiredPreparedPerformanceReport(result: CompileResult): PerformanceReport | undefined {
  return current(result)?.performanceReport;
}
/** (#9513) The operations that the report counts by what is known of their types. */
export function requiredPreparedTypedOperations(result: CompileResult): readonly ProvenOperation[] | undefined {
  return current(result)?.typedOperations;
}
/** Only the shared compiler's real syntax/early branch can supply this observation. */
export function requiredPreparedFrontendFailure(result: CompileResult): RequiredPreparedFrontendFailure | undefined {
  return current(result)?.frontendFailure;
}
function detachedFailure(outcome: PipelineFailure): RequiredPreparedFailure {
  if (outcome.kind === "output-failed")
    return freezePreparedIrValue({ kind: outcome.kind, errors: outcome.errors }) as RequiredPreparedFailure;
  if (outcome.kind === "unsupported") {
    const diagnostic: Record<string, unknown> = Object.create(null);
    // Opaque exceptions remain internal; located diagnostic DATA is preserved.
    for (const key of Reflect.ownKeys(outcome.failure)) {
      if (key === "cause") continue;
      if (typeof key !== "string") invalidRequest("symbol refusal field");
      Object.defineProperty(diagnostic, key, { value: ownData(outcome.failure, key).value, enumerable: true });
    }
    return freezePreparedIrValue({
      kind: outcome.kind,
      phase: outcome.phase,
      failure: diagnostic,
    }) as RequiredPreparedFailure;
  }
  return freezePreparedIrValue(outcome) as RequiredPreparedFailure;
}
function failed(
  outcome: PipelineFailure,
  errors: CompileError[],
  frontendFailure?: RequiredPreparedFrontendFailure,
): CompileResult {
  const result = outcome.kind === "output-failed" ? outcome.artifacts : failResult(errors);
  const diagnostic = detachedFailure(outcome);
  results.set(result, { rows: observeResult(result), outcome: diagnostic, frontendFailure });
  return result;
}
/** What the frontend rejects the program of `sources` for, with the text each was supplied as in `files`. */
function frontendFailure(
  phase: RequiredPreparedFrontendFailure["phase"],
  diagnostics: readonly CompileError[],
  { backend, target }: ReturnType<typeof resolveCompileTargetProfile>,
  sources: readonly ts.SourceFile[],
  files: Record<string, string>,
): RequiredPreparedFrontendFailure {
  const supplied = new Map(Object.entries(files).map(([file, text]) => [normalizeMultiFileName(file), text]));
  return freezePreparedIrValue({
    schema: "test262-required-prepared-frontend-failure-v1",
    phase,
    backend,
    target,
    diagnostics,
    sources: sources.map(({ fileName }) => ({
      file: fileName,
      text: supplied.get(normalizeMultiFileName(fileName))!,
    })),
  }) as RequiredPreparedFrontendFailure;
}
/** A named refusal of the adapter itself, located at the entry's first line. */
function adapterRefusal(entryFile: string, code: string, detail: string, message = detail): CompileResult {
  return failed({ kind: "adapter-unsupported", detail }, [
    { severity: "error", code, message, file: entryFile, line: 1, column: 1 },
  ]);
}
/** (#8930) The places a fixed-width number type cannot be given to. */
function fixedWidthRefusal(refusals: readonly ts.Diagnostic[]): CompileResult {
  const errors = refusals.map(({ file, start, messageText }): CompileError => {
    const { line, character } = file!.getLineAndCharacterOfPosition(start!);
    const message = ts.flattenDiagnosticMessageText(messageText, "\n");
    const place = { file: file!.fileName, line: line + 1, column: character + 1 };
    return { severity: "error", code: "prepared-fixed-width-type", message, ...place };
  });
  return failed({ kind: "adapter-unsupported", detail: errors[0]!.message }, errors);
}
/** Compile a source graph with its analysis; `added` are the entry's literal dynamic-code texts it holds. */
type GraphCompile = (
  graph: Record<string, string>,
  ast: MultiTypedAST,
  added: readonly LiteralDynamicCodeText[],
) => CompileResult;
/**
 * (#7363, #7487) The compile of `files` plus one script per qualifying literal dynamic-code site of the entry
 * (`literalDynamicCodeFileName`) that succeeds, trying every text first, then the ones that are no candidates
 * (#8907), and then the eval texts alone; otherwise the compile of `files` with `without`, its analysis, where every
 * site keeps its refusal at select. A candidate is a guess, so it takes no other text with it. The last try keeps a failing `Function` text from taking the eval texts with it: a program never fares worse than with its eval
 * texts alone (#7363). A failure with texts falls back this way, whatever its cause: a text the IR cannot lower fails
 * the program even where its site never runs, and so does (#7363 A4, #7487) a site refused at select for a global
 * `eval` or `Function` that may not be pristine, which a site in dead code must not do either. When every try fails,
 * the first failure with texts is the answer: it names the site's own refusal.
 */
function withLiteralDynamicCodeSources(
  files: Record<string, string>,
  without: KeptAnalysis,
  texts: readonly LiteralDynamicCodeText[],
  analyze: (graph: Record<string, string>) => MultiTypedAST,
  options: Test262CompileOptions,
  compileGraph: GraphCompile,
): CompileResult {
  const literalTexts = texts.filter(({ pieces }) => !pieces);
  const evalTexts = literalTexts.filter(({ kind }) => kind !== "function");
  const tries = [texts, literalTexts, evalTexts].filter(
    (tried, index, all) => tried.length > 0 && tried.length !== all[index - 1]?.length,
  );
  if (tries.length === 0) return compileGraph(files, without.ast, []);
  const failures: CompileResult[] = [];
  const reportWithout = reportOf(without);
  without.release();
  for (const added of tries) {
    const joined = joinLiteralDynamicCodeSources(files, reportWithout, added, analyze, options, compileGraph);
    if (joined?.success) return joined;
    if (joined) failures.push(joined);
  }
  const alone = compileGraph(files, without.ast, []);
  return alone.success ? alone : (failures[0] ?? alone);
}

const diagnosticsReport = (diagnostics: readonly ts.Diagnostic[]): string =>
  diagnostics
    .map(({ file, start, code, messageText }) =>
      [file?.fileName, start, code, ts.flattenDiagnosticMessageText(messageText, "\n")].join(":"),
    )
    .sort()
    .join("\n");
/** Of a function's own, because the frame of the caller would keep the analysis through the whole compile. */
const reportOf = ({ ast }: KeptAnalysis): string => diagnosticsReport(ast.diagnostics);

/**
 * The compile of `files` plus the `added` texts' scripts, or undefined when they fail the compile's gates or change
 * another source's diagnostics. A script fails the gates exactly as a JavaScript entry does: a syntax error outside
 * the tolerated list, a hard type error or an ES early error. Any other diagnostic of a text, such as a read of an
 * undeclared global, is tolerated as in an entry. A text reaches another source's diagnostics when a member store in
 * it declares a JS expando property of a caller binding; such a change names no text, so then none joins.
 */
function joinLiteralDynamicCodeSources(
  files: Record<string, string>,
  reportWithout: string,
  added: readonly LiteralDynamicCodeText[],
  analyze: (graph: Record<string, string>) => MultiTypedAST,
  options: Test262CompileOptions,
  compileGraph: GraphCompile,
): CompileResult | undefined {
  const supplied = new Set(Object.keys(files).map(normalizeMultiFileName));
  const codeNames = new Set(added.map(({ name }) => normalizeMultiFileName(name)));
  const graph: Record<string, string> = Object.create(null);
  Object.assign(graph, files);
  for (const { kind, name, text } of added) {
    if (supplied.has(normalizeMultiFileName(name)))
      invalidRequest(`source name ${name} is reserved for a literal ${kind} source`);
    Object.defineProperty(graph, name, { value: text, enumerable: true });
  }
  const ast = analyze(graph);
  const isCodeSource = (file: ts.SourceFile | undefined) =>
    file !== undefined && codeNames.has(normalizeMultiFileName(file.fileName));
  const quiet =
    !ast.sourceFiles.some((source) => isCodeSource(source) && sourceFailsCompileGates(source, ast, options)) &&
    diagnosticsReport(ast.diagnostics.filter(({ file }) => !isCodeSource(file))) === reportWithout;
  return quiet ? compileGraph(graph, ast, added) : undefined;
}
function present(
  files: Record<string, string>,
  entryFile: string,
  options: Test262CompileOptions,
  singleSource = false,
  elide: DeadCodeElision = elideDeadCode,
  unlowerableBodies: UnlowerableBodies = options.unsupportedCode ?? "abort",
  pipeline: Pipeline = runPreparedIrPipelinePresentation,
  located?: LocatePlace,
): CompileResult {
  const importable = new Set(importableNames(options.importableModules));
  const exactFiles = sourceGraph({ ...files, ...options.importableModules }, entryFile);
  checkProjectResolutions(options.projectResolutions, exactFiles);
  const profile = resolveCompileTargetProfile(options);
  if (options.backend !== undefined && options.backend !== profile.backend)
    return adapterRefusal(entryFile, "prepared-backend-target-mismatch", "explicit backend contradicts resolved target");
  if (options.runtimeEvalProvider === false)
    return adapterRefusal(
      entryFile,
      "prepared-runtime-eval-option-unsupported",
      "strict compilation cannot disable demanded runtime eval providers",
      "runtimeEvalProvider:false cannot certify a strict prepared compile",
    );
  if (options.define !== undefined)
    return adapterRefusal(
      entryFile,
      "prepared-input-transform-unsupported",
      "strict compilation does not rewrite source with define substitutions",
      "strict compilation preserves exact source text",
    );
  const standalone = preparedBackendTarget(profile.target) === "standalone";
  // The parser sees a text it can read. Frontend receipts keep the original input graph.
  const scriptGoal = options.scriptGoal === true || options.inferModuleStrictArguments === false;
  const mayRewriteScript =
    singleSource &&
    standalone &&
    scriptGoal &&
    multiFileScriptKind(normalizeMultiFileName(entryFile)) === ts.ScriptKind.JS;
  const source = exactFiles[entryFile]!;
  const readable = mayRewriteScript ? readableScript(source) : undefined;
  // What stands in the graph under analysis besides its supplied texts.
  const analysis: { libraries: readonly SourceSupply[]; writtenOver: ReadonlyMap<string, WrittenOver> } = {
    libraries: [],
    writtenOver: new Map(),
  };
  const givenUp = new GivenUp(options.prefer);
  const analyze = (graph: Record<string, string>, holdsEvals = analysis.writtenOver.size > 0) => {
    const ofTarget: AnalyzeOptions = standalone
      ? standaloneSourceAnalysis(
          {
            isScript: scriptGoal,
            sharesRealm: options.sharesRealm,
            guardsKeys: options.guardKeys,
            globalNames: options.globalNames,
          },
          givenUp,
        )
      : {};
    const ast = analyzeMultiSource(
      graph,
      entryFile,
      undefined,
      {
        allowJs: options.allowJs,
        indexedGlobals: true,
        skipSemanticDiagnostics: options.skipSemanticDiagnostics || "of-javascript",
        moduleGoal: options.moduleGoal ? modulesOf(graph) : importable,
        entryIsScript: scriptGoal,
        ...ofTarget,
        prepareSource: (source, isEntry) => {
          markSuppliedSource(source, analysis.libraries);
          ofTarget.prepareSource?.(source, isEntry);
        },
        ...(options.platform === undefined ? {} : { platform: options.platform }),
      },
      options.projectResolutions,
    );
    // The places of a text that evals were written into are its own.
    if (readable && !holdsEvals) keepSourcePlaces(ast.entryFile, source, readable);
    return withoutDiagnostics(
      markedAsWritten(ast, analysis.writtenOver),
      (diagnostic) => isPrivateChainDiagnostic(diagnostic) || missesLibraryName(analysis.libraries, diagnostic),
    );
  };
  // Module code is strict, so no direct eval in it runs as a sloppy Script, but a `Function` text is one everywhere.
  // A text is a JavaScript root, which only an allowJs program holds.
  const isolatedEval = singleSource && scriptGoal && standalone && !options.standaloneScriptVarBindings;
  // The gates and elision need the original graph. When they change its texts, finish with that
  // checker before analyzing the replacement. The fallback for written forms uses the elided graph.
  const selectSources = (): CompileResult | SelectedSources => {
    // #7354 F0 decides on the unelided graph's diagnostics; a graph it changes is analyzed again.
    const { files: parserFiles, ast: suppliedAst } = linkedGraph(
      readable ? { ...exactFiles, [entryFile]: readable.source } : exactFiles,
      importable,
      analyze,
      options,
    );
    const unlinked = linkError(suppliedAst, options);
    if (unlinked)
      return failed(
        { kind: "adapter-unsupported", detail: unlinked.message },
        [unlinked],
        frontendFailure("resolution", [unlinked], profile, suppliedAst.sourceFiles, exactFiles),
      );
    const deferringFiles = withDeferredModules(parserFiles, suppliedAst);
    if (deferringFiles !== parserFiles) importable.add(deferredModulesFile(suppliedAst.entryFile.fileName));
    const deferringAst = deferringFiles === parserFiles ? suppliedAst : analyze(deferringFiles);
    // (#9218) The texts a Script gives other realms join it at its end, where no place of its own moves.
    const givesTexts = standalone && options.allowJs === true;
    const retained = elide(deferringFiles, deferringAst, profile, options, importable);
    if (retained !== deferringFiles && !importable.size) retainElidedImports(deferringAst, retained, importable);
    const elidedFiles = givesTexts ? withRealmTexts(retained, entryKeyOf(retained, entryFile), importable, scriptGoal) : retained;
    const unknowns =
      options.performanceReport === "unknowns"
        ? unknownsOfSources(deferringAst.sourceFiles, deferringAst.entryFile, importable.size > 0)
        : undefined;
    return { files: elidedFiles, checked: elidedFiles === deferringFiles ? deferringAst : undefined, unknowns };
  };
  let unknowns: UnknownsOfSources | undefined;
  const joinsOver = (writtenOver: Graph["writtenOver"]): LibraryPlan["joins"] => (libraries) => {
    Object.assign(analysis, { libraries, writtenOver });
  };
  const plan = (graph: Graph): LibraryPlan | CompileResult => {
    const joins = joinsOver(graph.writtenOver);
    joins([]);
    const request: PresentRequest = { exactFiles, entryFile, options, scriptGoal, singleSource, profile, unlowerableBodies, pipeline, located, isolatedEval, importable, unknowns };
    return planWithTexts(request, graph, analyze, joins);
  };
  // (#10027) End the selection frame before building a new graph. Only overwritten texts need the old graph for retry.
  let fallback: { readonly files: Record<string, string>; readonly original: KeptAnalysis } | undefined;
  const select = (): LibraryPlan | CompileResult => {
    const selected = selectSources();
    if ("success" in selected) return selected;
    const { files, checked } = selected;
    unknowns = selected.unknowns;
    const ast = checked ?? analyze(files);
    if (!standalone || options.allowJs !== true) return plan({ files, ast, writtenOver: new Map() });
    // (#9075) A text of an eval that may never run can refuse the program, a guessed one above all.
    const inlined = withWrittenForms(files, ast, (graph) => analyze(graph, true), options, importable);
    if (inlined.writtenOver.size) {
      fallback = { files, original: keptAnalysis({ files, analyze, joins: joinsOver(new Map()) }, ast) };
      fallback.original.release();
    }
    return plan(inlined);
  };
  const planAsGiven = ({ files, original }: NonNullable<typeof fallback>) =>
    plan({ files, ast: original.ast, writtenOver: new Map() });
  const run = (choice: LibraryPlan | CompileResult) => "success" in choice ? choice : compileLibraries(choice);
  const result = run(select());
  if (result.success || !fallback) return result;
  const supplied = planAsGiven(fallback);
  fallback = undefined;
  const retry = run(supplied);
  return retry.success ? retry : result;
}

const entryKeyOf = (files: Record<string, string>, entryFile: string): string =>
  Object.keys(files).find((key) => normalizeMultiFileName(key) === normalizeMultiFileName(entryFile))!;

interface LibraryPlan {
  readonly request: PresentRequest;
  readonly files: Record<string, string>;
  readonly original?: KeptAnalysis;
  readonly analyze: (graph: Record<string, string>) => MultiTypedAST;
  readonly joins: (libraries: readonly SourceSupply[]) => void;
  readonly codeTexts: readonly LiteralDynamicCodeText[];
  readonly demanded: DemandedLibraries;
  readonly makesOthers: boolean;
  readonly inspection?: SourceSupply;
  readonly aborts?: ConsoleAborts;
}

/** Outside of the functions that see the analysis, since its second making would keep what they hold. */
const keptAnalysis = ({ files, analyze, joins }: Pick<LibraryPlan, "files" | "analyze" | "joins">, ast: MultiTypedAST) =>
  new KeptAnalysis(() => {
    joins([]);
    return analyze(files);
  }, ast);

// (#8759, #9338) On a compiled library a program that needs another must have its sources.
const sourcesBeside = (demanded: DemandedLibraries) => demanded.compiled ? demanded.asSources : demanded.sources;

/** Find the scripts and realm libraries of one written graph, including console retries. */
function planWithTexts(
  request: PresentRequest,
  { files: analyzedFiles, ast: analyzedAst, writtenOver }: Graph,
  analyze: LibraryPlan["analyze"],
  joins: LibraryPlan["joins"],
): LibraryPlan | CompileResult {
  const { entryFile, options, scriptGoal, isolatedEval, profile } = request;
  // (#7363) The dynamic-code sources join after F0, which elides only a one-source graph and keeps every name a
  // literal eval or Function text mentions; so the sites are the elided entry's.
  const entryKey = entryKeyOf(analyzedFiles, entryFile);
  const codeTexts =
    options.allowJs !== true
      ? []
      : literalDynamicCodeTexts(
          normalizeMultiFileName(entryKey),
          analyzedFiles[entryKey]!,
          isolatedEval,
          sourcesBesideEntry(analyzedAst.sourceFiles, analyzedAst.entryFile),
          options.observedFunctionTexts,
        ).filter(({ kind }) => kind === "function" || options.inferModuleStrictArguments !== true);
  // (#7487) A dynamic function's synthesized name must be no name the program's own code can spell.
  if (
    codeTexts.some(({ kind }) => kind === "function") &&
    analyzedAst.sourceFiles.some(usesReservedDynamicFunctionPrefix)
  )
    return adapterRefusal(
      entryFile,
      "prepared-reserved-dynamic-function-prefix",
      "identifier uses the reserved dynamic-function prefix",
    );
  // (#8373) The realm libraries join after F0 too, and before the dynamic-code sources, whose texts may name one.
  // The libraries are JavaScript.
  const dynamicCode = parsedDynamicCode(codeTexts);
  const makesOthers = makesRealms([analyzedAst.entryFile]);
  const codes = dynamicCode.map(({ code }) => code);
  const intl = options.allowJs ? intlLibrary(analyzedAst, codes) : undefined;
  const supplies = intl ? suppliesOf(options, intl, makesOthers) : [];
  const demanded = demandedLibraries(supplies, analyzedAst, scriptGoal, dynamicCode);
  const beside = sourcesBeside(demanded);
  const joined = options.allowJs && makesOthers && beside ? withLibraryInScript(analyzedFiles, analyzedAst.entryFile, realmCodeHolder(analyzedFiles, entryKey), beside) : undefined;
  if (joined) {
    const { files, named } = joined;
    const next = { ...request, options: { ...options, realmLibraries: [...(options.realmLibraries ?? []), named] } };
    return planWithTexts(next, { files, ast: analyze(files), writtenOver }, analyze, joins);
  }
  const inspection = options.allowJs && beside ? consoleLibrary(analyzedAst) : undefined;
  const aborts = inspection && !holdsNodeLibrary(analyzedAst)
    ? new ConsoleAborts(analyzedAst, options.deferTopLevelInit === true || profile.environment === "wasi")
    : undefined;
  const plan = { request, files: analyzedFiles, analyze, joins, codeTexts, makesOthers, inspection, aborts };
  // An image can still use the original graph. Without one, a nonempty source list always gets a new checker.
  if (!demanded.sources.length || demanded.compiled || options.libraryImages?.length || options.needsImage )
    return { ...plan, original: keptAnalysis(plan, analyzedAst), demanded };
  // Intl's lazy text and realm factory close over the old checker. Keep web parts by identity for joinWebLibrary.
  const sources = demanded.sources.map((supply): SourceSupply =>
    supply === intl ? { kind: "source", library: intl.library, text: intl.text } : supply,
  );
  return { ...plan, demanded: { sources } };
}

function compileLibraries({
  request, files: analyzedFiles, original, analyze, joins, codeTexts, demanded, makesOthers, inspection, aborts,
}: LibraryPlan): CompileResult {
  const { options, entryFile, scriptGoal } = request;
  let misfit: CompileError | undefined;
  const analysisWith = (files: Record<string, string>, libraries: readonly SourceSupply[], compiled?: CompiledLibrary): KeptAnalysis => {
    if (original && !libraries.length && !compiled) return original;
    const onImage =
      compiled && !libraries.length
        ? original?.changed((ast) => withoutDiagnostics(ast, (diagnostic) => missesCompiledGlobal(compiled, diagnostic)))
        : undefined;
    original?.release();
    return onImage ?? new KeptAnalysis(() => analyze(files));
  };
  const compileWith = ({ sources, compiled }: DemandedLibraries, meetAbort?: PresentRequest["meetAbort"]): CompileResult => {
    const libraries = joinWebLibrary(sources, analyzedFiles);
    joins(libraries);
    // A library is finished Wasm, so a module on one has no text form.
    const target = compiled ? { ...request, options: { ...options, emitWat: false } } : request;
    const programFiles = libraries.length
      ? withLibrarySources(analyzedFiles, libraries, options.freezeBuiltIns)
      : analyzedFiles;
    return withLiteralDynamicCodeSources(programFiles, analysisWith(programFiles, libraries, compiled), codeTexts, analyze, options, (graph, ast, added) =>
      presentAnalyzed({ ...target, meetAbort, misfit }, graph, ast, added, compiled),
    );
  };
  // As in `reportOf`, the frame that goes on to compile must not have seen the analysis.
  const imageWith = (sources: readonly SourceSupply[]) =>
    original && imageOf(options.libraryImages ?? [], sources, original.ast, scriptGoal);
  const beside = sourcesBeside(demanded);
  if (!options.allowJs || !beside) return compileWith(demanded);
  // (#9482) On an image that holds `sources`, or with their texts where there is none or the program does not fit on it.
  const compileWithSources = (sources: readonly SourceSupply[], meetAbort?: PresentRequest["meetAbort"]): CompileResult => {
    try {
      // What did not fit once does not fit with one library more.
      const compiled = misfit || makesOthers ? undefined : imageWith(sources);
      const onImage = compiled && compileWith({ sources: [], compiled });
      if (onImage?.success) return onImage;
      if (onImage) misfit = imageMisfit(entryFile, onImage.errors[0]?.message);
    } catch (error) {
      misfit = imageMisfit(entryFile, error instanceof Error ? error.message : String(error));
    }
    if (options.needsImage) return failResult([misfit ?? imageMisfit(entryFile, "no compiled library holds all it needs")]);
    return compileWith({ sources }, meetAbort);
  };
  const compileDemanded = (meetAbort?: PresentRequest["meetAbort"]): CompileResult =>
    demanded.compiled ? compileWith(demanded, meetAbort) : compileWithSources(beside, meetAbort);
  if (!inspection) return compileDemanded();
  const inspected = [...beside, inspection];
  if (!aborts) return compileWithSources(inspected);
  if (aborts.trialPays) {
    try {
      const result = compileDemanded(aborts.meet);
      if (result.startedWhileCompiling || !aborts.met) return result;
    } catch (error) {
      if (!aborts.met) throw error;
    }
  }
  const inspecting = compileWithSources(inspected);
  return inspecting.success ? inspecting : compileWith(demanded);
}
const imageMisfit = (file: string, reason = "unknown"): CompileError => ({
  message: `The program does not use the compiled libraries, so this build takes longer (${reason}).`,
  line: 1,
  column: 1,
  severity: "warning",
  file,
});

/**
 * (#9753) `files` whose Script holds the library of `sources` that every realm has, and that library without code, whose
 * names the program still has. None without one, or where the Script cannot hold it.
 */
function withLibraryInScript(files: Record<string, string>, entry: ts.SourceFile, holder: string, sources: readonly SourceSupply[]) {
  const supply = sources.find(({ inEveryRealm }) => inEveryRealm !== undefined);
  if (!supply) return undefined;
  const { library, inEveryRealm } = supply;
  const realms = holder === REALM_CODE_FILE ? realmCopyCount(entry) : undefined;
  const script = withEveryRealmLibrary(holder, files[holder]!, { name: library.name, ...inEveryRealm!() }, realms);
  const named: SourceSupply = { library, kind: "source", text: "export {};\n" };
  return script === undefined ? undefined : { files: { ...files, [holder]: script }, named };
}

/**
 * The libraries that the program of `ast` may name. (#9390) One that the caller brings takes the place of the compiler's
 * own with the same name or globals, (#9594) also for a program that names only a member of that one. (#9753) A program that
 * `makesOthers`, more realms, has the compiler's own instead of a compiled one, whose realm has no copies.
 */
export function suppliesOf(
  { realmLibraries = [] }: Pick<Test262CompileOptions, "realmLibraries">,
  intl: SourceSupply,
  makesOthers: boolean,
): readonly RealmLibrarySupply[] {
  const own = [...GLOBAL_LIBRARIES, SHADOW_REALM_LIBRARY, intl];
  const takesPlaceOf = (one: RealmLibrarySupply, { library }: RealmLibrarySupply): boolean =>
    one.library.name === library.name || one.library.globals.some((name) => library.globals.includes(name));
  const given = realmLibraries.filter(
    (supply) => !makesOthers || supply.kind === "source" || !own.some((one) => takesPlaceOf(one, supply)),
  );
  const isOwn = (supply: RealmLibrarySupply): boolean => !given.some((one) => takesPlaceOf(one, supply));
  const brought = given.map((supply) => {
    const replaced = own.filter((one) => takesPlaceOf(one, supply));
    const members = [...supply.library.members, ...replaced.flatMap(({ library }) => library.members)];
    const library = { ...supply.library, members };
    if (supply.kind === "source" || replaced.length === 0) return { ...supply, library };
    // (#9704) The compiler's own have only what the program reaches, for one that cannot be on the compiled library.
    return { sources: replaced, ...supply, library };
  });
  // (#9549) Intl is the last: it writes methods of Temporal.
  return [...GLOBAL_LIBRARIES.filter(isOwn), ...brought, ...[SHADOW_REALM_LIBRARY].filter(isOwn), ...[intl].filter(isOwn)];
}
/** The sources of a graph of Modules but the literal texts, each of which is a Script. */
const modulesOf = (graph: Record<string, string>): ReadonlySet<string> =>
  new Set(Object.keys(graph).map(normalizeMultiFileName).filter((fileName) => fileName !== REALM_CODE_FILE && !isLiteralDynamicCodeFile({ fileName })));

/** The program after the gates and elision. */
interface SelectedSources {
  readonly files: Record<string, string>;
  /** Its checked graph, where that is there already. */
  readonly checked?: MultiTypedAST;
  /** (#9864) What the sources show before unused functions are left out of them, for a report that asks. */
  readonly unknowns?: UnknownsOfSources;
}

/** What `present` was asked, for each graph it compiles. */
interface PresentRequest {
  readonly exactFiles: Record<string, string>;
  readonly entryFile: string;
  readonly options: Test262CompileOptions;
  readonly scriptGoal: boolean;
  readonly singleSource: boolean;
  readonly profile: ReturnType<typeof resolveCompileTargetProfile>;
  readonly unlowerableBodies: UnlowerableBodies;
  readonly located?: LocatePlace;
  /** The modules only an `import()` loads. */
  readonly importable: ReadonlySet<string>;
  readonly pipeline: Pipeline;
  /** The discovery's `allowPublication`: pairing numbers the entry's sites by the same rules. */
  readonly isolatedEval: boolean;
  /** (#9864) For a compile that asks for them. */
  readonly unknowns?: UnknownsOfSources;
  /** Hears of the abort sites ({@link AbortBodies}). */
  readonly meetAbort?: (reason: string) => boolean;
  /** Why the program is not on the image it asked for: a warning of the result. */
  readonly misfit?: CompileError;
}
/** `ast`, or a copy without the diagnostics that refuse valid JavaScript. */
function withoutDiagnostics(ast: MultiTypedAST, refusesValidCode: (diagnostic: ts.Diagnostic) => boolean): MultiTypedAST {
  if (![...ast.diagnostics, ...ast.syntacticDiagnostics].some(refusesValidCode)) return ast;
  const kept = <T extends ts.Diagnostic>(diagnostics: readonly T[]): T[] => diagnostics.filter((d) => !refusesValidCode(d));
  return { ...ast, diagnostics: kept(ast.diagnostics), syntacticDiagnostics: kept(ast.syntacticDiagnostics) };
}
/**
 * (#9032) TS18030, "An optional chain cannot contain private identifiers": valid since ES2022 (§13.3). The direct
 * AST path has no lowering for it and keeps the refusal.
 */
const isPrivateChainDiagnostic = (diagnostic: ts.Diagnostic): boolean => diagnostic.code === 18030;
/**
 * (#7487) `ast` without TypeScript's TS2300 on a repeated parameter name of a `function` source: sloppy duplicate
 * parameters are valid JavaScript (`Function("a,a", "return a")`), and a strict body's are no source at all.
 */
function withoutSloppyDuplicateParameters(ast: MultiTypedAST, rows: readonly LiteralDynamicCodeSource[]): MultiTypedAST {
  const functionSources = new Set(rows.filter((row) => row.kind === "function").map((row) => row.source));
  const duplicate = (diagnostic: ts.Diagnostic) =>
    diagnostic.code === 2300 &&
    diagnostic.file !== undefined &&
    functionSources.has(diagnostic.file) &&
    literalFunctionDeclaration(diagnostic.file).parameters.some(
      (parameter) => parameter.name.getStart(diagnostic.file) === diagnostic.start,
    );
  return withoutDiagnostics(ast, duplicate);
}
/** The source map for the files the caller supplied: a library or a dynamic-code text has no place in them. */
function suppliedSourceMap(json: string, files: Record<string, string>): string {
  const texts = new Map(Object.entries(files).map(([file, text]) => [normalizeMultiFileName(file), text]));
  const map = JSON.parse(json) as SourceMapV3;
  const supplied = map.sources.flatMap((source) => {
    const text = texts.get(normalizeMultiFileName(source));
    return text === undefined ? [] : [[source, text] as const];
  });
  const contents = new Map(supplied);
  return JSON.stringify(relocateSourceMap(map, (place) => (contents.has(place.file) ? place : undefined), contents));
}
/** `present`'s compile of one analyzed graph, which holds the scripts of the entry's literal dynamic-code texts `added`. */
function presentAnalyzed(
  { exactFiles, entryFile, options, scriptGoal, singleSource, profile, unlowerableBodies, pipeline, located, isolatedEval, importable, unknowns, meetAbort, misfit }: PresentRequest,
  graph: Record<string, string>,
  analyzed: MultiTypedAST,
  added: readonly LiteralDynamicCodeText[],
  library: CompiledLibrary | undefined,
): CompileResult {
  if (!completeAnalyzedGraph(graph, entryFile, analyzed))
    return adapterRefusal(
      entryFile,
      "prepared-source-graph-incomplete",
      "frontend did not retain the complete supplied name/text graph",
    );
  const conflict = libraryConflict(analyzed.checker, analyzed.sourceFiles, analyzed.entryFile, scriptGoal);
  if (conflict !== undefined) return adapterRefusal(entryFile, "prepared-realm-library-global-redeclared", conflict);
  if (analyzed.fixedWidthRefusals?.length) return fixedWidthRefusal(analyzed.fixedWidthRefusals);
  const literalDynamicCodeSources =
    added.length === 0
      ? []
      : pairLiteralDynamicCodeSources(analyzed.entryFile, analyzed.sourceFiles, added, isolatedEval);
  // (#7487) The one place a dynamic-code source's diagnostics enter the result.
  const ast = withoutSloppyDuplicateParameters(analyzed, literalDynamicCodeSources);
  // The public single-source compiler always applies its parser-syntax gate,
  // including allowJs. Multi-source calls retain their captured option policy, (#8722) except that a grammar error in
  // a source that is a Module by its metadata is one.
  const {
    realmLibraries: _supplied,
    libraryImages: _images,
    joinSources,
    completeModule,
    besideLinear,
    linearPropertyReadProfiling,
    ...own
  } = options;
  const strictSyntax = singleSource || options.moduleGoal === true ? { strictJsSyntax: true } : {};
  const pipelineOptions = freezePreparedIrValue({ ...own, ...strictSyntax }) as Test262CompileOptions;
  const importableModules = ast.sourceFiles.filter(({ fileName }) => importable.has(normalizeMultiFileName(fileName)));
  const errors: CompileError[] = [];
  // This entry measures how far the path reaches: a body it cannot lower aborts when run instead of refusing all.
  const throws = unlowerableBodies === "throw" ? new UnsupportedThrows(located, meetAbort) : undefined;
  const abortBodies = throws ?? (unlowerableBodies === "abort" ? new AbortBodies(meetAbort) : undefined);
  const outcome = withForcedMisses(options.forcedMisses, () => pipeline(
    {
    // The gates run under the entry's goal. The modules have passed them under their own (`linkedGraph`).
    userSourceFiles: ast.sourceFiles.filter((source) => !importableModules.includes(source)),
    entryAst: {
      sourceFile: ast.entryFile,
      checker: ast.checker,
      program: ast.program,
      diagnostics: ast.diagnostics,
      syntacticDiagnostics: ast.syntacticDiagnostics,
    },
    // Single-source: the public single-source compiler's type gate refuses hard TypeScript diagnostics, allowJs
    // included; a graph exempts allowJs input from it.
    multiAst: singleSource ? null : ast,
    errors,
    sourcesContent: new Map(ast.sourceFiles.map((source) => [source.fileName, source.text])),
    ...((options.guestFiles || options.privateFs) && { virtualFilenames: new Map(Object.keys(exactFiles).flatMap(name => {
      const guest = options.guestFiles ? options.guestFiles[name] : virtualFilename(name);
      return guest ? [[normalizeMultiFileName(name), guest] as const] : [];
    })) }),
    diagnosticAnchor: ast.entryFile,
    runEarlyErrorsOnAllowJs: singleSource || options.enforceJsEarlyErrors === true,
    options: pipelineOptions,
    literalDynamicCodeSources,
    importableModules,
    joinSources,
    completeModule,
    besideLinear,
    ...(linearPropertyReadProfiling && { linearPropertyReadProfiling }),
    },
    abortBodies,
    library,
  ));
  if (outcome.kind === "output-failed") {
    // Query immediately for this call's actual outcome. No duplicate early-error
    // detection, text/name inference, registration API or decoded certificate.
    const observed = preparedFrontendRejectionObservation(outcome);
    // (#7363) A dynamic-code source's supplied text is its own; the entry's is the unelided one.
    const rejection = observed
      ? frontendFailure(observed.phase, observed.diagnostics, profile, ast.sourceFiles, { ...graph, ...exactFiles })
      : undefined;
    return failed(outcome, outcome.errors, rejection);
  }
  if (outcome.kind === "unsupported") {
    const failure = outcome.failure;
    return failed(outcome, [
      ...errors,
      {
        severity: "error",
        code: failure.code,
        message: failure.detail,
        file: failure.sourceFile,
        line: failure.location.line,
        column: failure.location.column,
      },
    ]);
  }
  if (outcome.kind === "presentation-unsupported")
    return failed(outcome, [
      ...errors,
      ...outcome.gaps.map(
        (gap): CompileError => ({
          severity: "error",
          code: gap.code,
          message: gap.detail,
          file: gap.sourceFile ?? ast.entryFile.fileName,
          line: 1,
          column: 1,
        }),
      ),
    ]);
  const plan = emittedPhysicalSetupPlan(outcome.emission);
  const { inventory, abi, reported } = outcome.program;
  const units = {
    sources: inventory.sources.map((source) => ({ id: source.id, file: source.originalFileName })),
    original: inventory.terminalUnits.map((unit) => unit.id),
    emitted: [...outcome.emission.emittedUnitIds],
    physical: plan.functions.map((fn) => fn.unitId),
    abi: abi.entries.map((entry) => entry.plan.id),
  };
  const withEvidence = (artifacts: Artifacts["artifacts"], requestedTarget: CompileTarget, backend: CompileBackend): CompileResult => {
    const result: CompileResult = {
      ...artifacts,
      errors: [...(misfit ? [misfit] : []), ...artifacts.errors],
      sourceMap: artifacts.sourceMap && suppliedSourceMap(artifacts.sourceMap, exactFiles),
    };
    if (!result.success || !result.adapterManifest || !result.targetProfile || !result.hostImportInventory)
      throw new Error("prepared artifacts lack finalized adapter/target metadata");
    if (
      plan.target !== preparedBackendTarget(requestedTarget) ||
      backend !== result.targetProfile.backend ||
      result.targetProfile.target !== requestedTarget
    )
      throw new Error("prepared final target association differs");
    results.set(result, {
      rows: observeResult(result),
      emission: outcome.emission,
      base: freezePreparedIrValue({
        schema: "test262-required-prepared-emission-v1",
        backend,
        target: plan.target,
        requestedTarget,
        units,
      }) as RequiredPreparedEmissionObservation,
      binary: new Uint8Array(result.binary),
      adapterManifest: freezePreparedIrValue(result.adapterManifest) as JavaScriptAdapterManifestV1,
      hostImportInventory: freezePreparedIrValue(result.hostImportInventory) as NonNullable<
        CompileResult["hostImportInventory"]
      >,
      ...(abortBodies
        ? {
            abortBodies: freezePreparedIrValue(abortBodies.rows()) as readonly AbortBodyRow[],
            abortSites: freezePreparedIrValue(abortBodies.sites()) as readonly AbortSiteRow[],
          }
        : {}),
      ...(reported &&
        programSpeed(reported, exactFiles, located, { emission: outcome.emission, binary: library ? undefined : result.binary }, unknowns)),
      ...(throws && {
        unsupportedCode: freezePreparedIrValue(throws.unsupported()) as readonly UnsupportedCode[],
      }),
    });
    return result;
  };
  if (plan.backend !== profile.backend) throw new Error("prepared final target association differs");
  const result = withEvidence(outcome.artifacts, requestedCompileTarget(options), profile.backend);
  // What a compile does next, such as joining the console library, depends on these two.
  const linear = outcome.linearArtifacts;
  if (linear && !linear.success && linearPropertyReadProfiling)
    linearResults.set(result, { linear: { ...linear, errors: [...linear.errors], sourceMap: undefined }, lacks: outcome.linearLacks });
  else if (linear?.success && linear.startedWhileCompiling === result.startedWhileCompiling)
    linearResults.set(result, { linear: withEvidence(linear, "linear", "linear"), lacks: outcome.linearLacks });
  return result;
}

/**
 * Tests can disable elision, refuse abort bodies or supply a pipeline for a library or its program (#8635).
 * A program picks `"throw"` with the option `unsupportedCode`.
 */
export async function compile(
  source: string,
  options: Test262CompileOptions,
  elide: DeadCodeElision = elideDeadCode,
  unlowerableBodies?: UnlowerableBodies,
  pipeline: Pipeline = runPreparedIrPipelinePresentation,
): Promise<CompileResult> {
  const captured = strictOptions(options);
  if (captured.fileName !== undefined && typeof captured.fileName !== "string")
    invalidRequest("fileName must be a string");
  const file = captured.fileName ?? "input.ts";
  if (typeof source !== "string") invalidRequest(`source must be a string: ${file}`);
  const prepared = await withRuntimeEval(source, file, captured);
  return present({ [file]: source }, file, prepared, true, elide, unlowerableBodies, pipeline);
}
/** Options are data only. Pass source locations for `unsupportedCode` and a test library pipeline separately. */
export async function compileMulti(
  files: Record<string, string>,
  entryFile: string,
  options: Test262CompileOptions,
  located?: LocatePlace,
  pipeline?: Pipeline,
): Promise<CompileResult> {
  return present(files, entryFile, strictOptions(options), false, undefined, undefined, pipeline, located);
}
