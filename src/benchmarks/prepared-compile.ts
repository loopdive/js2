// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8054) The one compile step of every CI benchmark: the Prepared whole-program path, the path the IR migration is
 * measured on. Each harness builds a program, asks this module for a binary, and records a failed row with `error`
 * when it gets a refusal instead. No harness passes compile options of its own.
 *
 * The Prepared path refuses `optimize` (no complete presentation contract for it yet) and `runtimeEvalProvider:
 * false`, so wasm-opt runs here on the emitted binary, and the eval provider stays at its default. The import check
 * runs on the final binary: a benchmark module needs no JS host, except for its page (`usesPage`).
 */
import { usesLinearTruthinessProfile } from "../compiler/ir-program-presentation.js";
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { compileMulti as compileProject, type CompileOptions } from "../index.js";
import type { AbortSiteRow } from "../ir/control-flow/abort-bodies.js";
import {
  optimizeBinaryAsync,
  type OptimizeOptions,
  requestedOptimization,
  type WasmBranchProfile,
} from "../optimize.js";
import {
  compileMulti,
  sharedLinearEmission,
  requiredPreparedAbortBodies,
  requiredPreparedAbortSites,
  requiredPreparedPerformanceReport,
  requiredPreparedTypedOperations,
} from "../test262/test262-prepared-entry.js";
import { optimizeModule } from "../native/webassembly/optimize-module.js";
import type { PerformanceReport } from "../ir/text/performance-report.js";
import type { ProvenOperation } from "../ir/text/type-proofs.js";
import type { ForcedMisses } from "../shared/contracts/forced-misses.js";
import type { LaneWidth, ModuleOptimizer } from "../shared/contracts/build-preference.js";
import { DOM_CALLS, DOM_LITERALS } from "../shared/contracts/direct-dom.js";
import { RUN_REALM_JOBS } from "../shared/contracts/value-bridge-abi.js";
import { EMBEDDER_PAGE } from "../shared/contracts/page-abi.js";
import { transpileModule } from "../type-checker.js";
import { ts } from "../ts-api.js";

/** Recorded on every row a benchmark publishes, so a reader can tell where a series switched paths. */
export const PREPARED_COMPILER_PATH = "prepared-ir";

export type PreparedBenchmarkTarget = "standalone" | "linear" | "wasi";

/** A source graph and its entry file, as `compileMulti` takes them. */
export interface PreparedBenchmarkProgram {
  /** The source graph has already installed its private files. Give its modules guest URLs. */
  readonly privateFs?: boolean;
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  /** A package graph resolved on disk keeps its import edges (`keyedProjectGraph`): bare specifiers need them. */
  readonly projectResolutions?: ProjectModuleResolutions;
  readonly guestFiles?: Readonly<Record<string, string>>;
  /** Argument strings observed in a training run, never the result of a call. */
  readonly observedFunctionTexts?: readonly (readonly string[])[];
}

/** One numeric export of a typed entry: its name and how many number parameters it takes. */
export interface TypedEntryExport {
  readonly name: string;
  readonly arity: number;
  /** The call first runs the promise jobs that earlier calls queued, as the program's host would between two calls. */
  readonly runsJobs?: boolean;
}

/** Collect on raw standalone Wasm, then apply on a separate compile before optimization. */
type BenchmarkProfiles = Readonly<
  Pick<CompileOptions, "truthinessProfiling" | "callTargetProfiling" | "propertyReadProfiling" | "fieldOrderProfile">
>;

export interface PreparedBenchmarkOptions extends BenchmarkProfiles {
  readonly target: PreparedBenchmarkTarget;
  /**
   * (#9449) The program uses `document`. What joins its page to it is in the package's own compile, which takes the
   * same path. Closed DOM operations use direct imports. Other requests use the page exchange.
   */
  readonly usesPage?: boolean;
  /** Compare direct method imports with synchronous DOM batching. */
  readonly domBatching?: boolean;
  readonly domCommandBuffer?: boolean;
  /** (#10176) `CompileOptions.optimizer`. A page's module keeps js2's own code: LLVM refuses its import. */
  readonly optimizer?: ModuleOptimizer;
  /**
   * `"throw"`: a package's code that cannot be compiled throws when it is reached, as in the package's own compile,
   * and does not refuse the program. For a harness that checks the program's answers.
   */
  readonly unsupportedCode?: "throw";
  /** A standalone comparison reads the guest error while the instance still owns its payload. */
  readonly exceptionKindExport?: boolean;
  /** wasm-opt level; omitted, wasm-opt does not run. */
  readonly optimizeLevel?: 1 | 2 | 3 | 4;
  /** (#9027) `CompileOptions.prefer`, for the compiler and for wasm-opt. It does not turn wasm-opt on here. */
  readonly prefer?: OptimizeOptions["prefer"];
  /** (#8495) `CompileOptions.laneWidth`. */
  readonly laneWidth?: LaneWidth;
  /** Re-run wasm-opt until the binary stops changing, at most this many times (default 1). */
  readonly optimizePasses?: number;
  /** The run-time checks that miss, so that a test runs their slow paths. */
  readonly forcedMisses?: ForcedMisses;
  /** Keep function names in the optimized module for offline profile collection. */
  readonly preserveNames?: boolean;
  /** Offline profile for a standalone benchmark's final Wasm. Requires optimizeLevel. */
  readonly wasmBranchProfile?: WasmBranchProfile;
  /** (#9476) Asks for `reported`. */
  readonly performanceReport?: boolean;
}

/** (#10176) The linear memory that every published benchmark shows: optimized by LLVM. */
export const LINEAR_COMPILE = { target: "linear", optimizer: "llvm" } as const satisfies PreparedBenchmarkOptions;

interface PreparedBenchmarkBuildBase {
  readonly compilerPath: typeof PREPARED_COMPILER_PATH;
  readonly target: PreparedBenchmarkTarget;
  readonly compileMs: number;
}

export interface PreparedBenchmarkBinary extends PreparedBenchmarkBuildBase {
  readonly ok: true;
  readonly binary: Uint8Array;
  readonly optimizeMs: number;
  /** False when wasm-opt was requested but returned the input (its warning is `optimizeWarning`). */
  readonly optimized: boolean;
  readonly optimizeWarning?: string;
  readonly branchHints?: number;
  /** Names a run-time abort: a trap leaves its index in the exported global `__js_value_unsupported_site`. */
  readonly abortSites: readonly AbortSiteRow[];
  /** The performance report, and the module before wasm-opt: its functions still have the names that the report knows. */
  readonly reported?: {
    readonly report: PerformanceReport;
    readonly binary: Uint8Array;
    readonly operations: readonly ProvenOperation[];
  };
}

export interface PreparedBenchmarkRefusal extends PreparedBenchmarkBuildBase {
  readonly ok: false;
  /**
   * `refused`: the compile failed; `abort-body`: a function body could not be lowered; `host-import`: not host-free;
   * `threw`: the compiler, wasm-opt or the module check threw, which is a failed row like any refusal (#3904).
   */
  readonly stage: "refused" | "abort-body" | "host-import" | "threw";
  readonly error: string;
}

export type PreparedBenchmarkBuild = PreparedBenchmarkBinary | PreparedBenchmarkRefusal;

/** TypeScript to the ECMAScript module it denotes: the workload a benchmark measures is JS. */
export function stripTypes(source: string): string {
  return transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  }).outputText;
}

/**
 * The JS module behind a typed TS entry. JSDoc types nothing on the native lane (#7667) and only a primitive
 * signature is a callable export, so each export is re-declared with number parameters and a number result.
 * `moduleFile` names the JS module beside the entry, so a module from a resolved graph keeps its key.
 */
export function typedEntryProgram(
  jsModule: string,
  exports: readonly TypedEntryExport[],
  moduleFile = "bench.mjs",
): PreparedBenchmarkProgram {
  const imports = exports.map(({ name }, index) => `${name} as __body${index}`).join(", ");
  const wrappers = exports.map(({ name, arity, runsJobs }, index) => {
    const params = Array.from({ length: arity }, (_, i) => `p${i}`);
    const signature = params.map((p) => `${p}: number`).join(", ");
    return `export function ${name}(${signature}): number {\n${runsJobs ? `  ${RUN_REALM_JOBS}();\n` : ""}  return Number(__body${index}(${params.join(", ")}));\n}`;
  });
  // The IR path lowers the call. In JavaScript the host runs the jobs, and the function does nothing.
  const jobs = exports.some(({ runsJobs }) => runsJobs) ? `function ${RUN_REALM_JOBS}(): void {}\n` : "";
  const entry = `import { ${imports} } from "./${moduleFile}";\n${jobs}${wrappers.join("\n")}\n`;
  return {
    files: { [moduleFile]: jsModule, "entry.ts": entry },
    entry: "entry.ts",
  };
}

function firstError(errors: readonly { severity?: string; message: string }[]): string {
  return (errors.find((e) => e.severity === "error") ?? errors[0])?.message ?? "compile returned no binary";
}

/** Imports beyond those a benchmark may keep: the WASI system interface on the `wasi` target, and its page. */
function hostImports(binary: Uint8Array, { target, usesPage }: PreparedBenchmarkOptions): string[] {
  return WebAssembly.Module.imports(new WebAssembly.Module(binary as BufferSource))
    .filter((i) => !(target === "wasi" && i.module === "wasi_snapshot_preview1"))
    .filter(
      (i) =>
        !(
          usesPage &&
          ((i.module === "env" &&
            i.kind === "function" &&
            (i.name === EMBEDDER_PAGE.name || Object.hasOwn(DOM_CALLS, i.name))) ||
            (i.module === DOM_LITERALS && i.kind === "global") ||
            (i.module === "wasm:js-string" && (i.name === "length" || i.name === "concat") && i.kind === "function"))
        ),
    )
    .map((i) => `${i.module}.${i.name}:${i.kind}`);
}

async function optimize(binary: Uint8Array, options: OptimizeOptions) {
  // Binaryen's Emscripten wrapper sets a sticky exit code when it rejects an input it then reports as a warning.
  const exitCode = process.exitCode;
  try {
    const result = await optimizeBinaryAsync(binary, options);
    // The benchmark reports a refusal only if it got no optimized output.
    return result.optimized && !options.wasmBranchProfile ? { ...result, warning: undefined } : result;
  } finally {
    process.exitCode = exitCode;
  }
}

/** Never rejects: whatever goes wrong comes back as a refusal the harness records (#3904). */
export async function compilePreparedBenchmark(
  program: PreparedBenchmarkProgram,
  options: PreparedBenchmarkOptions,
): Promise<PreparedBenchmarkBuild> {
  const started = performance.now();
  try {
    return await buildPrepared(program, options, started);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      compilerPath: PREPARED_COMPILER_PATH,
      target: options.target,
      compileMs: performance.now() - started,
      ok: false,
      stage: "threw",
      error: message.split("\n")[0] ?? message,
    };
  }
}

interface SharedSettings extends Pick<
  PreparedBenchmarkOptions,
  "unsupportedCode" | "callTargetProfiling" | "truthinessProfiling"
> {
  readonly linearPropertyReadProfiling?: BenchmarkProfiles["propertyReadProfiling"];
}

function compileProgram(program: PreparedBenchmarkProgram, options: PreparedBenchmarkOptions, shared?: SharedSettings) {
  const { target, prefer, laneWidth, forcedMisses, performanceReport } = options;
  const common = {
    allowJs: true,
    // No benchmark reads the text, which takes gigabytes for a program the size of TypeScript.
    emitWat: false,
    target,
    prefer,
    laneWidth,
    ...(program.privateFs ? { privateFs: true, guestFiles: program.guestFiles } : {}),
    ...(program.projectResolutions ? { projectResolutions: program.projectResolutions } : {}),
    ...(forcedMisses ? { forcedMisses } : {}),
    ...(performanceReport ? { performanceReport } : {}),
  };
  if (options.usesPage)
    return compileProject({ ...program.files }, program.entry, {
      ...common,
      ir: true,
      directDom: true,
      domBatching: options.domBatching,
      domCommandBuffer: options.domCommandBuffer,
    });
  const wholeProgram = { kind: "prepared-program-required", version: 1 } as const;
  return compileMulti({ ...program.files }, program.entry, {
    ...common,
    wholeProgram,
    ...(options.fieldOrderProfile ? { fieldOrderProfile: options.fieldOrderProfile } : {}),
    ...(options.propertyReadProfiling ? { propertyReadProfiling: options.propertyReadProfiling } : {}),
    ...(options.callTargetProfiling ? { callTargetProfiling: options.callTargetProfiling } : {}),
    ...(options.truthinessProfiling ? { truthinessProfiling: options.truthinessProfiling } : {}),
    ...(program.observedFunctionTexts ? { observedFunctionTexts: program.observedFunctionTexts } : {}),
    ...(options.unsupportedCode ? { unsupportedCode: options.unsupportedCode } : {}),
    ...(options.exceptionKindExport ? { exceptionKindExport: true } : {}),
    ...(shared && { besideLinear: true }),
    ...(shared?.linearPropertyReadProfiling && { linearPropertyReadProfiling: shared.linearPropertyReadProfiling }),
  });
}

/** `emitted` through the optimizers that `options` ask for: LLVM, then wasm-opt. */
export async function optimizeBenchmark(emitted: Uint8Array, options: PreparedBenchmarkOptions) {
  const { target, prefer, optimizeLevel: level } = options;
  const input = options.optimizer && !options.usesPage ? optimizeModule(emitted, "-O2") : emitted;
  const requested = options.wasmBranchProfile;
  const optimized = level
    ? await optimize(input, {
        ...requestedOptimization({ optimize: level, prefer, target }),
        passes: options.optimizePasses,
        preserveNames: options.preserveNames,
        isWholeProgram: target !== "linear",
        wasmBranchProfile: target === "standalone" ? requested : undefined,
      })
    : { binary: input, optimized: false, warning: undefined, branchHints: undefined };
  const profileWarning =
    requested &&
    (!level
      ? "Wasm branch profile was not applied because optimizeLevel was not requested."
      : target !== "standalone"
        ? "Wasm branch profiles require the standalone benchmark target."
        : undefined);
  const warning = [optimized.warning, profileWarning].filter(Boolean).join("\n");
  return { ...optimized, warning };
}

async function buildPrepared(
  program: PreparedBenchmarkProgram,
  options: PreparedBenchmarkOptions,
  started: number,
): Promise<PreparedBenchmarkBuild> {
  const { target, truthinessProfiling: conditions, callTargetProfiling: calls } = options;
  const linearUse = target === "linear" && usesLinearTruthinessProfile(options);
  const collecting = conditions?.mode === "map" || calls?.instrumentGuardedCalls || calls?.instrumentCallbackCalls;
  if (
    (conditions || calls) &&
    ((target !== "standalone" && !linearUse) ||
      options.usesPage ||
      (collecting && (options.optimizeLevel || options.optimizer)))
  )
    return {
      compilerPath: PREPARED_COMPILER_PATH,
      target,
      compileMs: performance.now() - started,
      ok: false,
      stage: "refused",
      error:
        "Collect call-target and truthiness profiles on unoptimized standalone Wasm without page imports. Linear memory can only consume a truthiness profile.",
    };
  return finishBuild(await compileProgram(program, options), options, started);
}

/** One source preparation, two host-free modules. Native consumes the linear module after optimization. */
export async function compileSharedBenchmark(
  program: PreparedBenchmarkProgram,
  settings: SharedSettings = { unsupportedCode: "throw" },
) {
  const started = performance.now();
  const options = { ...settings, target: "standalone" } as const;
  const result = await compileProgram(program, options, settings);
  const linear = sharedLinearEmission(result);
  const sharedCompileMs = performance.now() - started;
  const finish = async (target: "standalone" | "linear", module?: typeof result): Promise<PreparedBenchmarkBuild> => {
    try {
      if (!module) throw new Error("No linear emission for the shared program");
      return await finishBuild(module, { ...options, target }, started);
    } catch (error) {
      return {
        compilerPath: PREPARED_COMPILER_PATH,
        target,
        compileMs: sharedCompileMs,
        ok: false,
        stage: "threw",
        error: String(error),
      };
    }
  };
  return {
    standalone: await finish("standalone", result),
    linear: await finish("linear", linear?.result),
    omittedSteps: linear?.omittedSteps ?? [],
    sharedCompileMs,
  };
}

async function finishBuild(
  result: Awaited<ReturnType<typeof compileProgram>>,
  options: PreparedBenchmarkOptions,
  started: number,
): Promise<PreparedBenchmarkBuild> {
  const { target } = options;
  const base = {
    compilerPath: PREPARED_COMPILER_PATH,
    target,
    compileMs: performance.now() - started,
  } as const;
  if (!result.success || !result.binary?.length)
    return {
      ...base,
      ok: false,
      stage: "refused",
      error: firstError(result.errors),
    };
  const aborts = options.unsupportedCode ? [] : (requiredPreparedAbortBodies(result) ?? []);
  if (aborts.length > 0) {
    const listed = aborts.slice(0, 3).map((a) => `${a.name}: ${a.code}: ${a.detail}`);
    return {
      ...base,
      ok: false,
      stage: "abort-body",
      error: `${aborts.length} abort body(ies): ${listed.join("; ")}`,
    };
  }
  const report = requiredPreparedPerformanceReport(result);
  const optimizeStarted = performance.now();
  const optimized = await optimizeBenchmark(result.binary, options);
  const optimizeMs = performance.now() - optimizeStarted;
  const leaked = hostImports(optimized.binary, options);
  if (leaked.length > 0)
    return {
      ...base,
      ok: false,
      stage: "host-import",
      error: `${leaked.length} host import(s): ${leaked.join(", ")}`,
    };
  return {
    ...base,
    ok: true,
    binary: optimized.binary,
    optimizeMs,
    optimized: optimized.optimized,
    ...(optimized.warning ? { optimizeWarning: optimized.warning } : {}),
    ...(optimized.branchHints === undefined ? {} : { branchHints: optimized.branchHints }),
    abortSites: requiredPreparedAbortSites(result) ?? [],
    ...(report
      ? {
          reported: { report, binary: result.binary, operations: requiredPreparedTypedOperations(result)! },
        }
      : {}),
  };
}
