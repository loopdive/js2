// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8054) The one compile step of every CI benchmark: the Prepared whole-program path, the path the IR migration is
 * measured on. Each harness builds a program, asks this module for a binary, and records a failed row with `error`
 * when it gets a refusal instead. No harness passes compile options of its own.
 *
 * The Prepared path refuses `optimize` (no complete presentation contract for it yet) and `runtimeEvalProvider:
 * false`, so wasm-opt runs here on the emitted binary, and the eval provider stays at its default. The import check
 * runs on the final binary: a benchmark module needs no JS host.
 */
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import type { AbortSiteRow } from "../ir/control-flow/abort-bodies.js";
import {
  optimizeBinaryAsync,
  type OptimizeOptions,
  requestedOptimization,
  type WasmBranchProfile,
} from "../optimize.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedAbortSites,
} from "../test262/test262-prepared-entry.js";
import type { ForcedMisses } from "../shared/contracts/forced-misses.js";
import type { CompileResult } from "../index.js";
import { ts } from "../ts-api.js";

/** Recorded on every row a benchmark publishes, so a reader can tell where a series switched paths. */
export const PREPARED_COMPILER_PATH = "prepared-ir";

export type PreparedBenchmarkTarget = "standalone" | "linear" | "wasi";

/** A source graph and its entry file, as `compileMulti` takes them. */
export interface PreparedBenchmarkProgram {
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  /** A package graph resolved on disk keeps its import edges (`keyedProjectGraph`): bare specifiers need them. */
  readonly projectResolutions?: ProjectModuleResolutions;
}

/** One numeric export of a typed entry: its name and how many number parameters it takes. */
export interface TypedEntryExport {
  readonly name: string;
  readonly arity: number;
}

export interface PreparedBenchmarkOptions {
  readonly target: PreparedBenchmarkTarget;
  /** wasm-opt level; omitted, the binary ships as emitted. */
  readonly optimizeLevel?: 1 | 2 | 3 | 4;
  /** (#9027) `CompileOptions.prefer`, for the compiler and for wasm-opt. It does not turn wasm-opt on here. */
  readonly prefer?: OptimizeOptions["prefer"];
  /** Re-run wasm-opt until the binary stops changing, at most this many times (default 1). */
  readonly optimizePasses?: number;
  /** The run-time checks that miss, so that a test runs their slow paths. */
  readonly forcedMisses?: ForcedMisses;
  /** Offline profile for a standalone benchmark's final Wasm. Requires optimizeLevel. */
  readonly wasmBranchProfile?: WasmBranchProfile;
}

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
  return ts.transpileModule(source, {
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
  const wrappers = exports.map(({ name, arity }, index) => {
    const params = Array.from({ length: arity }, (_, i) => `p${i}`);
    const signature = params.map((p) => `${p}: number`).join(", ");
    return `export function ${name}(${signature}): number {\n  return Number(__body${index}(${params.join(", ")}));\n}`;
  });
  const entry = `import { ${imports} } from "./${moduleFile}";\n${wrappers.join("\n")}\n`;
  return {
    files: { [moduleFile]: jsModule, "entry.ts": entry },
    entry: "entry.ts",
  };
}

function firstError(errors: readonly { severity?: string; message: string }[]): string {
  return (errors.find((e) => e.severity === "error") ?? errors[0])?.message ?? "compile returned no binary";
}

/** What the module imports beyond the WASI system interface on the `wasi` target and the import named `allowed`. */
function hostImports(binary: Uint8Array, target: PreparedBenchmarkTarget, allowed: string | undefined): string[] {
  return WebAssembly.Module.imports(new WebAssembly.Module(binary as BufferSource))
    .filter((i) => !(target === "wasi" && i.module === "wasi_snapshot_preview1") && i.name !== allowed)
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

export const compilePreparedBenchmark = (
  { files, entry, projectResolutions }: PreparedBenchmarkProgram,
  options: PreparedBenchmarkOptions,
): Promise<PreparedBenchmarkBuild> =>
  buildBenchmark(options, () =>
    compileMulti({ ...files }, entry, {
      allowJs: true,
      target: options.target,
      prefer: options.prefer,
      ...(projectResolutions ? { projectResolutions } : {}),
      ...(options.forcedMisses ? { forcedMisses: options.forcedMisses } : {}),
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    }),
  );

/**
 * What `compile` answers, optimized and checked; `allowedImport` names the one host import it may have. Never rejects:
 * whatever goes wrong comes back as a refusal the harness records (#3904).
 */
export async function buildBenchmark(
  options: PreparedBenchmarkOptions,
  compile: () => Promise<CompileResult>,
  allowedImport?: string,
): Promise<PreparedBenchmarkBuild> {
  const started = performance.now();
  try {
    return await buildPrepared(options, await compile(), performance.now() - started, allowedImport);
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

async function buildPrepared(
  options: PreparedBenchmarkOptions,
  result: CompileResult,
  compileMs: number,
  allowedImport: string | undefined,
): Promise<PreparedBenchmarkBuild> {
  const { target, prefer, optimizeLevel: level } = options;
  const base = {
    compilerPath: PREPARED_COMPILER_PATH,
    target,
    compileMs,
  } as const;
  if (!result.success || !result.binary?.length)
    return {
      ...base,
      ok: false,
      stage: "refused",
      error: firstError(result.errors),
    };
  const aborts = requiredPreparedAbortBodies(result) ?? [];
  if (aborts.length > 0) {
    const listed = aborts.slice(0, 3).map((a) => `${a.name}: ${a.code}: ${a.detail}`);
    return {
      ...base,
      ok: false,
      stage: "abort-body",
      error: `${aborts.length} abort body(ies): ${listed.join("; ")}`,
    };
  }
  const optimizeStarted = performance.now();
  const requested = options.wasmBranchProfile;
  const optimized = level
    ? await optimize(result.binary, {
        ...requestedOptimization({ optimize: level, prefer, target }),
        passes: options.optimizePasses,
        wasmBranchProfile: target === "standalone" ? requested : undefined,
      })
    : { binary: result.binary, optimized: false, warning: undefined, branchHints: undefined };
  const profileWarning =
    requested &&
    (!level
      ? "Wasm branch profile was not applied because optimizeLevel was not requested."
      : target !== "standalone"
        ? "Wasm branch profiles require the standalone benchmark target."
        : undefined);
  const warning = [optimized.warning, profileWarning].filter(Boolean).join("\n");
  const optimizeMs = performance.now() - optimizeStarted;
  const leaked = hostImports(optimized.binary, target, allowedImport);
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
    ...(warning ? { optimizeWarning: warning } : {}),
    ...(optimized.branchHints === undefined ? {} : { branchHints: optimized.branchHints }),
    abortSites: requiredPreparedAbortSites(result) ?? [],
  };
}
