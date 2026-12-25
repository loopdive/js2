// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Post-processing pass using Binaryen's wasm-opt optimizer.
 *
 * Tries two strategies in order:
 * 1. The `binaryen` npm package (if installed as an optional peer dependency)
 * 2. A system `wasm-opt` binary on PATH
 *
 * If neither is available, returns the original binary unchanged and emits a warning.
 *
 * This is the `/optimize` entry point of `@loopdive/js2`: call
 * {@link optimizeBinaryAsync} with a compiled Wasm binary and
 * {@link OptimizeOptions} to get an {@link OptimizeResult}.
 *
 * @module
 */

import { inlineHintArgs } from "./inline-hints.js";
import { buildLimits, type BuildPreference } from "./shared/contracts/build-preference.js";
import {
  BINARYEN_BASE_FEATURE_FLAGS,
  BINARYEN_COMPACT_IMPORTS_DISABLE_FLAG,
  BINARYEN_PORTABLE_FEATURE_FLAGS,
} from "./binaryen-features.js";
import {
  generateSourceMap,
  shiftSourceMap,
  sourceContents,
  sourceMapEntries,
  type SourceMapV3,
} from "./emit/sourcemap.js";
import { withFullInliningBudget } from "./emit/inlining-budget.js";
import { emittedFunctionBodies } from "./wasm/code-immediates.js";
import { mayContainUnsafeTryTable, reshapeUnsafeTryTables, restoreCustomSections } from "./optimize-try-table-shape.js";
import type { WasmBranchContextProfile, WasmBranchProfile } from "./emit/branch-hints.js";

export type { WasmBranchContextProfile, WasmBranchProfile } from "./emit/branch-hints.js";

// Dynamic imports to avoid vite bundling node-only modules for the browser.
// These are only used by optimizeWithSystemBinary which only runs in Node.js.
interface NodeImports {
  execFileSync: typeof import("node:child_process").execFileSync;
  writeFileSync: typeof import("node:fs").writeFileSync;
  readFileSync: typeof import("node:fs").readFileSync;
  rmSync: typeof import("node:fs").rmSync;
  mkdtempSync: typeof import("node:fs").mkdtempSync;
  join: typeof import("node:path").join;
  tmpdir: typeof import("node:os").tmpdir;
}
let _nodeImports: NodeImports | null = null;

const _wasmOptCompactImportsSupport = new Map<string, boolean>();

// #6478 — resolving the wasm-opt executable costs a `which` spawn plus, when
// that misses, a `--version` spawn of binaryen's bundled `bin/wasm-opt` (a
// 10 MB Node script: ~290 ms measured on a 4-core container). `wasmOptPath`
// used to be a per-call local, so every compile in a pooled process paid it
// again. Memoise it keyed by `process.env.PATH`: the resolution depends on
// nothing else, and a changed PATH (tests swap in a fake wasm-opt; a host may
// install one mid-process) must re-probe rather than serve a stale answer.
// `path: null` = probed under that PATH and no usable binary.
let _resolvedWasmOptPath: { envPath: string | undefined; path: string | null } | undefined;

async function getNodeImports() {
  if (_nodeImports) return _nodeImports;
  const [cp, fs, path, os] = await Promise.all([
    import("node:child_process"),
    import("node:fs"),
    import("node:path"),
    import("node:os"),
  ]);
  _nodeImports = {
    execFileSync: cp.execFileSync,
    writeFileSync: fs.writeFileSync,
    readFileSync: fs.readFileSync,
    rmSync: fs.rmSync,
    mkdtempSync: fs.mkdtempSync,
    join: path.join,
    tmpdir: os.tmpdir,
  };
  return _nodeImports;
}

// Sync fallback for Node.js environments (avoids changing the public API).
// `require` is undefined inside ESM modules, and Vite/Rollup will refuse to
// resolve bare `require("node:child_process")` in browser bundles. Detect a
// Node-like runtime and use `createRequire` to materialize a CJS `require`
// for the four built-in modules we need. #1580: the previous body silently
// returned null in ESM contexts, which made `optimize: true` fall through to
// the "wasm-opt not available" warning even when the binary was on PATH.
function getNodeImportsSync() {
  if (_nodeImports) return _nodeImports;
  // Bail in browser-like contexts. `optimizeBinary` should only be invoked
  // from Node code paths; the async variant handles browser playgrounds.
  if (typeof process === "undefined" || !process.versions || !process.versions.node) {
    return null;
  }
  try {
    // #1580: the previous body used `require("node:child_process")` directly,
    // which is a ReferenceError in ESM. That made `optimize: true` always
    // fall through to the "wasm-opt not available" warning when called from
    // any ESM caller (including `tsx` runs and the scripts/ benchmark
    // generators) even when wasm-opt was on PATH. Use `node:module`'s
    // synchronous `createRequire` via `process.getBuiltinModule` (Node ≥ 22)
    // so the same code path works in CJS hosts, ESM hosts, and esbuild
    // bundles. Vite/Rollup won't statically follow the dynamic getter, so
    // browser bundles still tree-shake this whole function away (it's
    // gated on `process.versions.node` above).
    // Build a synchronous `require` via Node's built-in
    // `node:module#createRequire`. We must reach `node:module` without using
    // `require()` itself (it's a ReferenceError in ESM). Node ≥ 22 exposes
    // `process.getBuiltinModule` for synchronous access to a built-in
    // module — that's the only primitive that works in both CJS and ESM
    // hosts without falling back to `eval`, and it's available in every
    // Node version this project supports.
    let req: NodeRequire | undefined;
    const getBuiltin = (process as unknown as { getBuiltinModule?: (name: string) => unknown }).getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const moduleNs = getBuiltin("node:module") as typeof import("node:module") | undefined;
      if (moduleNs && typeof moduleNs.createRequire === "function") {
        // Anchor the require resolver at the project root (process.cwd).
        // We don't depend on `import.meta.url` here — synchronous code can
        // run in either CJS or ESM, and the resolver only needs a starting
        // directory to walk node_modules from.
        req = moduleNs.createRequire(`file://${process.cwd()}/`);
      }
    }
    if (!req || typeof req !== "function") return null;
    const cp = req("node:child_process") as typeof import("node:child_process");
    const fs = req("node:fs") as typeof import("node:fs");
    const path = req("node:path") as typeof import("node:path");
    const os = req("node:os") as typeof import("node:os");
    _nodeImports = {
      execFileSync: cp.execFileSync,
      writeFileSync: fs.writeFileSync,
      readFileSync: fs.readFileSync,
      rmSync: fs.rmSync,
      mkdtempSync: fs.mkdtempSync,
      join: path.join,
      tmpdir: os.tmpdir,
    };
    return _nodeImports;
  } catch {
    return null;
  }
}

function wasmOptSupportsCompactImports(n: NodeImports, wasmOptPath: string): boolean {
  const cached = _wasmOptCompactImportsSupport.get(wasmOptPath);
  if (cached !== undefined) return cached;

  let supported = false;
  try {
    const help = n.execFileSync(wasmOptPath, ["--help"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    });
    supported = help.includes(BINARYEN_COMPACT_IMPORTS_DISABLE_FLAG);
  } catch {
    // Older Binaryen versions do not advertise compact imports and must not
    // receive a flag they cannot parse. The real optimization call below
    // remains responsible for surfacing an unusable executable.
  }
  _wasmOptCompactImportsSupport.set(wasmOptPath, supported);
  return supported;
}

/** Settings for {@link optimizeBinaryAsync} (Binaryen wasm-opt configuration). */
export interface OptimizeOptions {
  /** Optimization level: 1 (-O1), 2 (-O2), 3 (-O3), 4 (-O4). Default: 3 */
  level?: 1 | 2 | 3 | 4;
  /** (#9027) What to prefer where speed costs size. `"compact"` replaces {@link level} by `-Oz`. */
  prefer?: BuildPreference;
  /** Maximum complete optimizer runs at the same level. Stops on identical bytes or a decline.
   * Positive integer, default 1. Each run has its own timeout and validation. */
  passes?: number;
  /** Enable GC proposal (default: true) */
  gc?: boolean;
  /** Enable reference types (default: true) */
  referenceTypes?: boolean;
  /** Enable exception handling (default: true) */
  exceptionHandling?: boolean;
  /** Preserve function names in the optimized binary for profiling. */
  preserveNames?: boolean;
  /** Optional offline profile for the final optimized Wasm. Preserves function names. */
  wasmBranchProfile?: WasmBranchProfile;
  /** Opcode contexts for standalone Wasm without requiring names. Mutually exclusive with wasmBranchProfile. */
  wasmBranchContexts?: WasmBranchContextProfile;
  /** (#8977) Without a profile that fits, rules about the code itself give the branch hints. {@link prefer} may leave
   * them out. Only linear memory gains from them. */
  staticBranchHints?: boolean;
  /**
   * Wall-clock limit for one `wasm-opt` CLI invocation, in ms (#6742).
   * Default 600000. A caller with its own budget (the npm-compat standalone
   * lane) passes what it can afford; a run that hits the limit reports
   * `timedOut: true` instead of an opaque failure.
   */
  timeoutMs?: number;
  /** (#9194) The source map (JSON) of the binary, and the URL its `sourceMappingURL` section holds. */
  sourceMap?: { readonly text: string; readonly url: string };
}

const COPIED_CALLEE_OPTION = "--flexible-inline-max-function-size";
/**
 * (#9464) Nothing is copied into a function past this many bytes, by Binaryen's estimate, and its own limit is twice as
 * high. Such a function sets something up and runs once, and each copy brings locals, over which some passes take
 * quadratic time: 302 s for the 4 MB of Node's `process` on linear memory.
 */
const ENLARGED_CALLER = ["--inline-max-combined-binary-size", 200_000] as const;

/** What the compile options ask of Binaryen: nothing without a level or a preference. */
export function requestedOptimization({
  prefer,
  optimize = prefer !== undefined,
  target,
}: {
  readonly optimize?: boolean | 1 | 2 | 3 | 4;
  readonly prefer?: BuildPreference;
  readonly target?: string;
}): Pick<OptimizeOptions, "level" | "prefer" | "staticBranchHints"> | undefined {
  return optimize
    ? { level: optimize === true ? 3 : optimize, prefer, staticBranchHints: target === "linear" }
    : undefined;
}

/** One `wasm-opt` pipeline: `-O<level>`, or `-Oz` for a compact build. */
interface OptimizerRun {
  /** The option, as the command line and the messages name it. */
  readonly option: string;
  readonly optimizeLevel: number;
  readonly shrinkLevel: number;
  /** {@link BuildLimits.copiedCallee}. */
  readonly copiedCallee: number;
}

function optimizerRun({ level = 3, prefer }: OptimizeOptions): OptimizerRun {
  const { shrinks, copiedCallee } = buildLimits(prefer);
  return shrinks
    ? { option: "-Oz", optimizeLevel: 2, shrinkLevel: 2, copiedCallee }
    : { option: `-O${level}`, optimizeLevel: level, shrinkLevel: 0, copiedCallee };
}

/**
 * The `wasm-opt` options of a run, for a command line that also has `others`. Binaryen refuses an option it gets twice,
 * and `JS2WASM_INLINE_HINTS` may hold a limit already.
 */
export function optimizerArgs(options: OptimizeOptions, others: readonly string[] = []): readonly string[] {
  const { option, copiedCallee } = optimizerRun(options);
  const isBinaryenDefault = copiedCallee === buildLimits(undefined).copiedCallee;
  const limits = [...(isBinaryenDefault ? [] : [[COPIED_CALLEE_OPTION, copiedCallee] as const]), ENLARGED_CALLER];
  const free = limits.filter(([name]) => !others.some((other) => other.startsWith(name)));
  return [option, ...free.map(([name, limit]) => `${name}=${limit}`)];
}

/** Result of {@link optimizeBinaryAsync}. */
export interface OptimizeResult {
  /** The optimized binary, or the original bytes if optimization was skipped. */
  binary: Uint8Array;
  /** true if optimization was applied */
  optimized: boolean;
  /** The source map of {@link binary}, when {@link OptimizeOptions.sourceMap} gave one. */
  sourceMap?: string;
  /** Warning message if optimization was skipped or an unsupported pass was omitted. */
  warning?: string;
  /** Number of branch hints in {@link binary}, when a profile or {@link OptimizeOptions.staticBranchHints} added some. */
  branchHints?: number;
  /** true when `wasm-opt` was killed at {@link OptimizeOptions.timeoutMs} (#6742). */
  timedOut?: boolean;
}

let _binaryenModulePromise: Promise<any | null> | null = null;

function isBrowserLikeRuntime(): boolean {
  return typeof window !== "undefined" || typeof (globalThis as any).WorkerGlobalScope !== "undefined";
}

/** Outcome of {@link validateEmittedBinary}. */
export interface EmittedBinaryValidation {
  /** `false` only when the engine actively REJECTED the bytes. */
  valid: boolean;
  /** The engine's first validation message, when one could be obtained. */
  detail?: string;
}

/**
 * Ask the host engine whether a Wasm binary is a valid module (#4420).
 *
 * This is the ONE place the "validate, then re-run through `new
 * WebAssembly.Module` to recover the engine's detail string" idiom lives.
 * `WebAssembly.validate` answers a bare boolean; constructing a `Module` is
 * what surfaces the actual complaint (`Compiling function #103:"encodeInstr"
 * failed: struct.get[0] expected type (ref null 2), found local.tee of type
 * f64`) that makes a miscompile diagnosable. Callers: the compiler's opt-in
 * `validate` gate (src/compiler.ts), the CLI's refuse-to-publish check
 * (src/cli.ts, #3338), {@link optimizeBinaryAsync} (#1941), and the
 * dogfood/npm-compat compile probe.
 *
 * Reports `valid: true` when validation cannot be performed at all (no
 * `WebAssembly` global — an exotic embedding). That is deliberate and matches
 * the pre-existing optimizer behavior: an environment that cannot validate
 * must not have every compile fail, and it cannot run the module either.
 */
export function validateEmittedBinary(binary: Uint8Array): EmittedBinaryValidation {
  const WA = (
    globalThis as {
      WebAssembly?: {
        validate?: (b: BufferSource) => boolean;
        Module?: new (b: BufferSource) => unknown;
      };
    }
  ).WebAssembly;
  if (!WA || typeof WA.validate !== "function") return { valid: true };
  // Cast to BufferSource: under TS 5.7+ the typed-array generic types this as
  // `Uint8Array<ArrayBufferLike>`, which the lib `validate`/`Module` overloads
  // (param: BufferSource) don't structurally accept without the widening.
  const bytes = binary as unknown as BufferSource;
  let ok = false;
  try {
    ok = WA.validate(bytes);
  } catch {
    // A throw from validate means the bytes are structurally broken — treat
    // as invalid rather than letting a malformed binary through.
    ok = false;
  }
  if (ok) return { valid: true };
  let detail: string | undefined;
  if (typeof WA.Module === "function") {
    try {
      new WA.Module(bytes);
      // Module construction accepting bytes `validate` rejected would be an
      // engine inconsistency; trust the stricter answer and stay invalid.
    } catch (err) {
      detail = err instanceof Error ? err.message : String(err);
    }
  }
  return detail === undefined ? { valid: false } : { valid: false, detail };
}

/**
 * Validate optimizer output before trusting it (#1941).
 *
 * Preserve the engine's validation detail while applying the fail-loud gate
 * to optimizer output. If validation cannot be performed, the shared helper
 * deliberately returns `valid: true` and we conservatively trust the result.
 */
function invalidCliBinaryWarning(validation: EmittedBinaryValidation): string {
  const detail = validation.detail ? ` Runtime validation: ${validation.detail.slice(0, 500)}` : "";
  return (
    "wasm-opt produced an invalid binary (it failed WebAssembly.validate); shipping unoptimized output instead." +
    detail
  );
}

/**
 * Optimize a Wasm binary using Binaryen.
 *
 * This is the only public optimizer entry point (#1763). The previous
 * synchronous `optimizeBinary` was removed: after the #1757 async-compile
 * migration every live caller goes through this async path, and the sync
 * variant only kept alive a dead `createRequire("binaryen")` branch — the
 * exact bundler hazard #986/#1756 set out to remove. The `binaryen` package
 * is loaded lazily at runtime (see `getBinaryenModule`) without making
 * bundlers embed it in standalone artifacts; the system `wasm-opt` CLI
 * fallback still uses the dynamic node-builtin shim that bundlers
 * intentionally cannot statically resolve.
 *
 * Backend preference + correctness gate (#1941):
 *   1. Try the **system / bundled `wasm-opt` CLI first**, then the in-process
 *      binaryen module as a fallback (the reverse of the pre-#1941 order).
 *      The binaryen-123 JS module emits a stale GC ref-type encoding
 *      (`0x62` legacy non-null ref) for our closure-dispatch trampolines
 *      that V8 and wasmtime reject, while the bundled native CLI emits the
 *      correct `0x64` encoding. The CLI is the trustworthy backend; the
 *      module is the no-CLI fallback (e.g. browser playgrounds).
 *   2. **Validate every optimizer result** with `WebAssembly.validate`. If
 *      the optimized bytes don't validate, the pass miscompiled the module:
 *      discard them, keep the input of that round, and emit a fail-loud
 *      warning. We never ship a binary that doesn't validate, regardless of
 *      which backend produced it or which binaryen version is installed.
 */
export async function optimizeBinaryAsync(binary: Uint8Array, options: OptimizeOptions = {}): Promise<OptimizeResult> {
  if (options.wasmBranchProfile !== undefined && options.wasmBranchContexts !== undefined)
    throw new TypeError("wasmBranchProfile and wasmBranchContexts are mutually exclusive");
  const result = await withBranchHints(await optimizeRounds(binary, options), options);
  if (!result.optimized || !buildLimits(options.prefer).fillsInliningBudget) return result;
  const enlarged = withFullInliningBudget(result.binary);
  return withMovedCode(result, enlarged.binary, enlarged.moved);
}

async function withBranchHints(result: OptimizeResult, options: OptimizeOptions): Promise<OptimizeResult> {
  const { wasmBranchProfile: profile, wasmBranchContexts: contexts } = options;
  if (profile === undefined && contexts === undefined) return withUntrainedHints(result, options);

  // A profile that fits nowhere is no reason to ship less than without one.
  const warn = async (message: string): Promise<OptimizeResult> => ({
    ...(await withUntrainedHints(result, options)),
    warning: result.warning ? result.warning + "\n" + message : message,
  });
  if (!result.optimized) return warn("Wasm branch profile was not applied because no optimizer round succeeded.");
  try {
    const hints = await import("./emit/branch-hints.js");
    // The profile replaces the hints of the compiler and of an earlier run. Binaryen carries them along.
    const plain = hints.withoutBranchHints(result.binary);
    const hinted =
      contexts !== undefined
        ? hints.applyWasmBranchContexts(plain, contexts)
        : hints.applyWasmBranchProfile(plain, profile!);
    if (!hinted.hints && hinted.binary === plain)
      return warn("Wasm branch profile did not match any branch in the optimized module.");
    if (!validateEmittedBinary(hinted.binary).valid) return warn("Wasm branch profile produced invalid metadata.");
    return withHints(result, hinted);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return warn(`Wasm branch profile was not applied: ${reason.slice(0, 320)}`);
  }
}

/** Nobody asked for these hints: a module that the decoder does not know ships as it is and without a warning. */
async function withUntrainedHints(result: OptimizeResult, options: OptimizeOptions): Promise<OptimizeResult> {
  const { hintsBranches } = buildLimits(options.prefer);
  if (!result.optimized || (hintsBranches && !options.staticBranchHints)) return result;
  try {
    const { applyStaticBranchHints, withoutBranchHints } = await import("./emit/branch-hints.js");
    if (!hintsBranches) return withOtherHints(result, withoutBranchHints(result.binary));
    const hinted = applyStaticBranchHints(result.binary);
    return hinted.hints ? withHints(result, hinted) : result;
  } catch {
    return result;
  }
}

const withHints = (
  result: OptimizeResult,
  { binary, hints }: { binary: Uint8Array; hints: number },
): OptimizeResult => ({ ...withOtherHints(result, binary), branchHints: hints });

/** `result` with a `binary` that differs in its hints alone. They are a section in front of the code. */
const withOtherHints = (result: OptimizeResult, binary: Uint8Array): OptimizeResult =>
  withMovedCode(result, binary, binary.length - result.binary.length);

/** `result` with a `binary` whose code begins `moved` bytes later, as do its places in the source map. */
function withMovedCode({ sourceMap, ...result }: OptimizeResult, binary: Uint8Array, moved: number): OptimizeResult {
  return {
    ...result,
    binary,
    ...(sourceMap && { sourceMap: JSON.stringify(shiftSourceMap(JSON.parse(sourceMap) as SourceMapV3, moved)) }),
  };
}

async function optimizeRounds(binary: Uint8Array, options: OptimizeOptions): Promise<OptimizeResult> {
  const passes = options.passes ?? 1;
  if (!Number.isSafeInteger(passes) || passes < 1) throw new RangeError("passes must be a positive safe integer");
  if (passes === 1) return optimizeOnce(binary, options);

  let { sourceMap } = options;
  const warnings = new Set<string>();
  for (let pass = 1; ; pass++) {
    const result = await optimizeOnce(binary, { ...options, sourceMap }, pass);
    if (result.warning) warnings.add(result.warning);
    // Keep the last validated output if a later round declines. The public
    // API still reports the decline, including a possible timeout.
    if (
      !result.optimized ||
      pass === passes ||
      (result.binary.length === binary.length && result.binary.every((byte, i) => byte === binary[i]))
    ) {
      return {
        ...result,
        binary: result.optimized ? result.binary : binary,
        sourceMap: result.optimized ? result.sourceMap : sourceMap?.text,
        optimized: result.optimized || pass > 1,
        ...(warnings.size ? { warning: [...warnings].join("\n") } : {}),
      };
    }
    binary = result.binary;
    sourceMap = sourceMap && { ...sourceMap, text: result.sourceMap! };
  }
}

async function optimizeOnce(binary: Uint8Array, options: OptimizeOptions, pass = 1): Promise<OptimizeResult> {
  const gc = options.gc !== false;
  const referenceTypes = options.referenceTypes !== false;
  const exceptionHandling = options.exceptionHandling !== false;
  const preserveNames = options.preserveNames === true || options.wasmBranchProfile !== undefined;
  // Out here, a preference it does not know reaches the caller; the fallbacks below catch what a backend throws.
  const run = optimizerRun(options);

  // The original binary is presumed valid (it came straight from codegen and
  // is validated by every caller's test harness). If it doesn't validate we
  // still hand it back unchanged — optimization can only make things worse,
  // not fix a pre-existing codegen bug, and a broken-input warning would be
  // noise. The optimize gate below only judges the optimizer's *delta*.

  let cliValidationWarning: string | undefined;

  // 1. System / bundled wasm-opt CLI — the correct backend (#1941).
  try {
    const result = optimizeWithSystemBinary(binary, { ...options, preserveNames }, run, pass);
    if (result && result.optimized) {
      const validation = validateEmittedBinary(result.binary);
      if (validation.valid) return result;
      // CLI produced an invalid binary — do not ship it. Fall through to the
      // module backend in case a different encoder produces valid output, but
      // retain the actual validation failure if that fallback is unavailable.
      cliValidationWarning = invalidCliBinaryWarning(validation);
    } else if (result) {
      // CLI resolved but reported a wasm-opt error (warning, optimized:false)
      // — surface it; don't silently fall through to the module path, which
      // would mask a real "we emitted something wasm-opt rejects" signal.
      return result;
    }
  } catch {
    // Fall through to the in-process module backend.
  }

  // 2. In-process binaryen module — fallback for environments with no CLI
  //    (browser playgrounds, stripped installs). It cannot read a source map.
  try {
    const binaryen = options.sourceMap ? null : await getBinaryenModule();
    if (binaryen) {
      const result = optimizeWithBinaryenModule(
        binaryen,
        binary,
        run,
        gc,
        referenceTypes,
        exceptionHandling,
        preserveNames,
      );
      if (result && result.optimized) {
        const validation = validateEmittedBinary(result.binary);
        if (validation.valid) return result;
        // Module miscompiled (the #1941 case). Discard — return the original
        // binary with a fail-loud warning so the miscompile is visible and we
        // never emit a module that doesn't validate.
        return {
          binary,
          optimized: false,
          warning:
            "wasm-opt produced an invalid binary (it failed WebAssembly.validate); shipping unoptimized output instead. " +
            "This is a known binaryen-JS-module encoder bug for WasmGC ref types (#1941) — installing a native wasm-opt on PATH avoids it.",
        };
      }
      if (result) return result;
    }
  } catch {
    // Fall through to warning.
  }

  return {
    binary,
    optimized: false,
    sourceMap: options.sourceMap?.text,
    warning:
      cliValidationWarning ??
      (options.sourceMap
        ? "wasm-opt not available: a build with a source map needs the wasm-opt program on PATH. Skipping optimization."
        : "wasm-opt not available: install the 'binaryen' npm package or add wasm-opt to PATH. Skipping optimization."),
  };
}

async function getBinaryenModule(): Promise<any | null> {
  if (_binaryenModulePromise) return _binaryenModulePromise;
  _binaryenModulePromise = (async () => {
    const browserLike = isBrowserLikeRuntime();
    const globalObject = globalThis as any;
    const hadProcess = "process" in globalObject;
    const hadOwnProcess = Object.prototype.hasOwnProperty.call(globalObject, "process");
    const previousProcess = globalObject.process;

    // The Binaryen browser build auto-detects Node via globalThis.process. In the
    // Vite playground bundle that global can still exist, which sends Binaryen
    // down its Node-only initialization path and makes optimization unavailable.
    if (browserLike && hadProcess) {
      try {
        globalObject.process = undefined;
      } catch {
        // Ignore — some environments have a non-configurable process global.
      }
    }

    try {
      // Keep Binaryen optional. A string-literal dynamic import makes esbuild,
      // Bun, and Deno treat the package as a bundle input, adding ~13.5 MB to
      // standalone artifacts even though wasm-opt is only a post-compile pass.
      const specifier = (globalObject.__js2wasmBinaryenModuleSpecifier as string | undefined) ?? "binaryen";
      const mod = await import(/* @vite-ignore */ specifier);
      return mod.default ?? mod;
    } catch {
      return null;
    } finally {
      if (browserLike) {
        if (hadProcess && hadOwnProcess) {
          globalObject.process = previousProcess;
        } else {
          globalObject.process = undefined;
        }
      }
    }
  })();
  return _binaryenModulePromise;
}

function optimizeWithBinaryenModule(
  binaryen: any,
  binary: Uint8Array,
  { optimizeLevel, shrinkLevel, copiedCallee }: OptimizerRun,
  gc: boolean,
  referenceTypes: boolean,
  exceptionHandling: boolean,
  preserveNames: boolean,
): OptimizeResult | null {
  const featureFlags = binaryen.Features ?? binaryen.features;
  if (!featureFlags) return null;

  let mod: any;
  try {
    mod = binaryen.readBinary(binary);
  } catch (e) {
    // Binaryen may not support all WasmGC features we emit
    return null;
  }

  try {
    const previousOptimizeLevel =
      typeof binaryen.getOptimizeLevel === "function" ? binaryen.getOptimizeLevel() : undefined;
    const previousShrinkLevel = typeof binaryen.getShrinkLevel === "function" ? binaryen.getShrinkLevel() : undefined;
    const previousDebugInfo = typeof binaryen.getDebugInfo === "function" ? binaryen.getDebugInfo() : undefined;

    // Set features on the module. #1580: enable the full superset js2wasm
    // can emit so wasm-opt doesn't bail on saturating-float-to-int,
    // tail-call, multivalue, typed-function-references, or strings. The
    // binaryen Features bitset accepts ORs; unknown flags on older binaryen
    // simply read as 0 and are no-ops. The "All" feature mask covers
    // everything binaryen knows about — equivalent to the CLI
    // `--all-features`.
    // #1973: build the mask by OR-ing the NAMED feature keys, never starting
    // from `Features.All`. binaryen 125's `All` (0x3FFFFF) includes an *unnamed*
    // custom-descriptors bit (0x200000) that its JS Features enum does not
    // expose as a key, so the `CustomDescriptors !== undefined` guard below
    // silently no-ops and `mod.optimize()` can rewrite `(ref $T)` → `(ref (exact
    // $T))` — a type stock V8/JSC and wasmtime ≤ 44 reject. OR-ing only the
    // named keys covers everything js2wasm emits (the explicit list below is the
    // same superset as the non-`All` branch) without that latent bit.
    let features = 0;
    if (gc) features |= (featureFlags.GC ?? 0) | (featureFlags.ReferenceTypes ?? 0);
    if (referenceTypes) features |= featureFlags.ReferenceTypes ?? 0;
    if (exceptionHandling) features |= featureFlags.ExceptionHandling ?? 0;
    features |= featureFlags.BulkMemory ?? 0;
    features |= featureFlags.MutableGlobals ?? 0;
    features |= featureFlags.SignExt ?? 0;
    features |= featureFlags.TruncSat ?? 0;
    features |= featureFlags.TailCall ?? 0;
    features |= featureFlags.Multivalue ?? 0;
    features |= featureFlags.TypedFunctionReferences ?? 0;
    features |= featureFlags.Strings ?? 0;
    features |= featureFlags.GCNNLocals ?? 0;
    features |= featureFlags.RelaxedSIMD ?? 0;
    features |= featureFlags.ExtendedConst ?? 0;
    features |= featureFlags.SIMD128 ?? 0;
    features |= featureFlags.Atomics ?? 0;
    features |= featureFlags.MultiMemory ?? 0;
    features |= featureFlags.CallIndirectOverlong ?? 0;
    // Defensive: if a future binaryen DOES name the CustomDescriptors bit, still
    // clear it (its GC passes introduce the unparseable exact types). On 125 the
    // key is undefined, so OR-ing named keys above already excludes the bit.
    if (featureFlags.CustomDescriptors !== undefined) {
      features &= ~featureFlags.CustomDescriptors;
    }
    mod.setFeatures(features);

    // Match the requested optimization level more closely than a bare optimize() call.
    // Binaryen's npm API exposes global optimize/shrink settings that affect mod.optimize().
    if (typeof binaryen.setOptimizeLevel === "function") {
      binaryen.setOptimizeLevel(optimizeLevel >= 4 ? 3 : optimizeLevel);
    }
    if (typeof binaryen.setShrinkLevel === "function") {
      binaryen.setShrinkLevel(optimizeLevel >= 4 ? 1 : shrinkLevel);
    }
    const previousCopiedCallee = binaryen.getFlexibleInlineMaxSize?.();
    binaryen.setFlexibleInlineMaxSize?.(copiedCallee);
    if (preserveNames && typeof binaryen.setDebugInfo === "function") {
      binaryen.setDebugInfo(true);
    }

    try {
      // Run optimization
      mod.optimize();
      if (optimizeLevel >= 4) mod.optimize();
      // Keep debug info enabled until emission, so Binaryen writes the name section.
      // The try_table reshape remains confined to the CLI path (#7168).
      return { binary: new Uint8Array(mod.emitBinary()), optimized: true };
    } finally {
      if (previousCopiedCallee !== undefined) binaryen.setFlexibleInlineMaxSize(previousCopiedCallee);
      if (typeof binaryen.setOptimizeLevel === "function" && previousOptimizeLevel !== undefined) {
        binaryen.setOptimizeLevel(previousOptimizeLevel);
      }
      if (typeof binaryen.setShrinkLevel === "function" && previousShrinkLevel !== undefined) {
        binaryen.setShrinkLevel(previousShrinkLevel);
      }
      if (typeof binaryen.setDebugInfo === "function" && previousDebugInfo !== undefined) {
        binaryen.setDebugInfo(previousDebugInfo);
      }
    }
  } finally {
    mod.dispose();
  }
}

/**
 * Resolve the wasm-opt executable, memoised per process (#6478).
 *
 * Priority order:
 *   1. PATH lookup via `which` (covers system installs and npx-launched
 *      processes where node_modules/.bin is already on PATH).
 *   2. The `binaryen` npm package's bundled `bin/wasm-opt`. This is the
 *      common case for any project that lists `binaryen` as an (optional)
 *      dependency — it always ships a platform-appropriate binary. #1580:
 *      without this fallback `node script.mjs` (no npx) reaches optimize
 *      but `which` returns "not found", and we silently skip optimization.
 *
 * The `--version` probe on the binaryen candidate is kept — it is what proves
 * the candidate is runnable — but it now runs once per process instead of
 * once per compile (it spawns a 10 MB Node script: ~290 ms).
 */
function resolveWasmOptPath(n: NodeImports): string | null {
  const envPath = typeof process !== "undefined" ? process.env?.PATH : undefined;
  if (_resolvedWasmOptPath !== undefined && _resolvedWasmOptPath.envPath === envPath) {
    return _resolvedWasmOptPath.path;
  }

  let wasmOptPath: string | undefined;
  try {
    const p = n.execFileSync("which", ["wasm-opt"], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (p) wasmOptPath = p;
  } catch {
    // not on PATH — try the binaryen package below
  }
  if (!wasmOptPath) {
    // Resolve binaryen's bin/wasm-opt via Node's module resolver so this
    // works regardless of the caller's cwd.
    try {
      // Get a sync require we can use to resolve packages — same
      // `process.getBuiltinModule` path as `getNodeImportsSync`. Works in
      // both CJS and ESM hosts without relying on `eval` or a lexical
      // `require` binding.
      let req: NodeRequire | undefined;
      const getBuiltin = (process as unknown as { getBuiltinModule?: (name: string) => unknown }).getBuiltinModule;
      if (typeof getBuiltin === "function") {
        const moduleNs = getBuiltin("node:module") as typeof import("node:module") | undefined;
        if (moduleNs && typeof moduleNs.createRequire === "function") {
          req = moduleNs.createRequire(`file://${process.cwd()}/`);
        }
      }
      if (req && typeof req.resolve === "function") {
        // `binaryen/package.json` resolves cleanly even when binaryen is a
        // peer/optional dep with an ESM-only main entry. From there derive
        // the bin path.
        const pkgJsonPath = req.resolve("binaryen/package.json");
        const wasmOptCandidate = n.join(pkgJsonPath, "..", "bin", "wasm-opt");
        // Probe by spawning --version (don't fs.access; that's an extra
        // sync system call and execFileSync below will surface a clear
        // error if the file is missing).
        n.execFileSync(wasmOptCandidate, ["--version"], {
          stdio: ["ignore", "ignore", "ignore"],
          timeout: 5_000,
        });
        wasmOptPath = wasmOptCandidate;
      }
    } catch {
      // resolution or probe failed — fall through to "not available"
    }
  }

  _resolvedWasmOptPath = { envPath, path: wasmOptPath ?? null };
  return _resolvedWasmOptPath.path;
}

// (#4157 entry 31) 600s, was 60s: acorn-scale modules with the inline caches
// enabled exceed 60s under -O4, and a timeout silently shipped the UNOPTIMIZED
// binary — measured as a phantom +57% size.
const WASM_OPT_DEFAULT_TIMEOUT_MS = 600_000;

/**
 * (#6985) Keep the compiler's module-init chunks out of Binaryen's FULL
 * inliner. A large module initializer is deliberately emitted as bounded
 * `__module_init_chunk_*` helpers (`src/codegen/module-init-chunks.ts`, whose
 * prefix this pattern mirrors), but each chunk has exactly one caller and
 * Binaryen's one-caller rule (`-ocimfs`, unlimited by default) inlines every
 * one of them back. lodash-es then re-optimized a 985 KB `__module_init` in
 * `inlining-optimizing`, serially: 402 s of the -O4 pipeline, against 72 s
 * with the chunks kept opaque — the same boundary the in-tree inliner already
 * draws (`moduleInitInlineBoundary`, `codegen/ir-inline.ts`). Initializers run
 * once, so the call boundary costs nothing measurable. The same pattern
 * keeps explicitly outlined `__module_cold_chunk_*` tails out of hot frames.
 *
 * (#8493) `__same_bytes` of linear memory has one caller, too, in a program that
 * only compares strings. Inlined, it takes string equality past the 500 bytes
 * up to which V8 inlines a function, and most comparisons end before it.
 *
 * Each run of the pass takes ONE pattern. Must precede `-O<level>` — these are
 * passes, run in command order. A module without such a function matches nothing.
 */
const NO_FULL_INLINE_ARGS = ["__module_*_chunk_*", "__same_bytes"].flatMap((pattern) => [
  "--no-full-inline",
  `--pass-arg=no-full-inline@${pattern}`,
]);

/**
 * (#6732) Reduce a failed `wasm-opt` run to the lines a reader can act on.
 * Binaryen's npm `bin/wasm-opt` is an Emscripten build: an abort makes Node
 * echo the offending *source line* — the whole minified 10 MB script, several
 * KB per line — plus a caret line and a JS stack. Kept verbatim, that dump
 * pushed every later sentence (the #4586 retry's own failure) past the
 * warning's 800-char cut. A timeout has no useful stderr at all, so it is named.
 */
function wasmOptFailure(err: unknown, timeoutMs: number): { text: string; timedOut: boolean } {
  const e = err as { stderr?: Buffer | string; message?: string; code?: string };
  if (e.code === "ETIMEDOUT") {
    return { text: `wasm-opt timed out after ${timeoutMs} ms`, timedOut: true };
  }
  const raw = e.stderr ?? e.message ?? "unknown error";
  const text = (Buffer.isBuffer(raw) ? raw.toString("utf-8") : String(raw))
    .split("\n")
    .filter((line) => line.length <= 240 && !/^\s*(\^|at )/.test(line) && !/bin\/wasm-opt:\d+$/.test(line))
    .join("\n")
    .trim();
  return { text: text || "unknown error", timedOut: false };
}

/** (#7168) Ceiling for the `--print` text of an optimized module (≈15× its binary size). */
const WASM_OPT_PRINT_MAX_BUFFER = 1 << 30;

/** One `wasm-opt` command-line call after the other over files of one temporary directory. */
interface WasmOptCli {
  readonly n: NodeImports;
  readonly wasmOptPath: string;
  readonly tmpDir: string;
  /** Options every call gets. */
  readonly flags: readonly string[];
  readonly sourceMap: OptimizeOptions["sourceMap"];
}

/** The options that take the source map of `input` along to `output`; a WAT file holds its positions itself. */
function sourceMapArgs({ sourceMap }: WasmOptCli, { input, output }: { input?: string; output?: string }): string[] {
  if (!sourceMap) return [];
  return [
    ...(input ? ["--input-source-map", `${input}.map`] : []),
    ...(output ? ["--output-source-map", `${output}.map`, "--output-source-map-url", sourceMap.url] : []),
  ];
}

/** Files go by their index: positions in WAT text are `file:line:column`, where a name with a colon gets lost. */
function writeSourceMap(n: NodeImports, path: string, text: string): void {
  const map = JSON.parse(text) as SourceMapV3;
  const sources = map.sources.map((_, index) => String(index));
  n.writeFileSync(`${path}.map`, JSON.stringify({ ...map, sources, sourcesContent: [] }));
}

/**
 * The module `path` and its source map. Binaryen marks the code of an inlined runtime function as code without a
 * source; here it belongs to the code before it in its function, as everywhere (`encodePositionedInstrs`).
 */
function readOptimized({ n, sourceMap }: WasmOptCli, path: string): Pick<OptimizeResult, "binary" | "sourceMap"> {
  const binary = new Uint8Array(n.readFileSync(path));
  if (!sourceMap) return { binary };
  const starts = Array.from(emittedFunctionBodies(binary), (body) => ({
    wasmOffset: body.byteOffset - binary.byteOffset,
    sourcePos: undefined,
  }));
  const original = JSON.parse(sourceMap.text) as SourceMapV3;
  const map = JSON.parse(n.readFileSync(`${path}.map`, "utf-8")) as SourceMapV3;
  const sources = map.sources.map((index) => original.sources[Number(index)]!);
  const mapped = sourceMapEntries({ ...map, sources }).filter(({ sourcePos }) => sourcePos);
  return { binary, sourceMap: JSON.stringify(generateSourceMap([...starts, ...mapped], sourceContents(original))) };
}

/**
 * (#7168) Finish a successful CLI run. When the optimized binary may hold a
 * `try_table` with a ref block type — which V8 12.4 (Node 22) executes as
 * `unreachable`, see `optimize-try-table-shape.ts` — print it, re-shape the
 * text and re-assemble it with no passes. A module without one (pre-scan
 * miss, or printed text with nothing to rewrite) keeps its bytes exactly.
 *
 * Failure policy. The structural pre-scan has no known false positive, so a
 * hit means the optimized bytes almost certainly trap on Node 22. If the
 * print OR the re-assembly then fails or times out, ship the unoptimized
 * input with `warning` set (and `timedOut` on a timeout). That costs size,
 * but the result is correct on every engine.
 * `deadline` (ms epoch) bounds both extra runs when the caller's timeout
 * covers the whole call (#6742).
 */
function reshapeOptimizedTryTables(
  cli: WasmOptCli,
  original: Uint8Array,
  { optimizeLevel, shrinkLevel }: OptimizerRun,
  timeoutMs: number,
  deadline: number | undefined,
  fallback: string,
  warning?: string,
): OptimizeResult {
  const { n, wasmOptPath, tmpDir, flags } = cli;
  const outputPath = n.join(tmpDir, "output.wasm");
  const optimized = readOptimized(cli, outputPath);
  const ok = (result: typeof optimized): OptimizeResult => ({
    ...result,
    optimized: true,
    ...(warning ? { warning } : {}),
  });
  if (!mayContainUnsafeTryTable(optimized.binary)) return ok(optimized);
  const budget = () => (deadline === undefined ? timeoutMs : Math.max(1, deadline - Date.now()));
  const unoptimized = (step: string, err: unknown, applied: number): OptimizeResult => {
    const { text, timedOut } = wasmOptFailure(err, applied);
    process.stderr.write(
      `[optimize] try_table re-shape (#7168) ${step} FAILED — shipping ${fallback} (${original.length} bytes). ` +
        `Cause: ${text.slice(0, 200).trim()}\n`,
    );
    return {
      binary: original,
      sourceMap: cli.sourceMap?.text,
      optimized: false,
      warning:
        "wasm-opt output holds a try_table that Node 22 (V8 12.4) executes as unreachable, and re-shaping it " +
        `(#7168) failed at the ${step} step, so the ${fallback} ships: ${text.slice(0, 600).trim()}`,
      ...(timedOut ? { timedOut } : {}),
    };
  };
  let reshaped: string | null;
  const printBudget = budget();
  try {
    const printArgs = [outputPath, "--print", ...sourceMapArgs(cli, { input: outputPath }), ...flags];
    const printed = n.execFileSync(wasmOptPath, printArgs, {
      timeout: printBudget,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: WASM_OPT_PRINT_MAX_BUFFER,
    });
    reshaped = reshapeUnsafeTryTables(printed.toString("utf-8"));
  } catch (err) {
    return unoptimized("print", err, printBudget);
  }
  if (reshaped === null) return ok(optimized);
  const watPath = n.join(tmpDir, "reshaped.wat");
  const outPath = n.join(tmpDir, "reshaped.wasm");
  const assembleBudget = budget();
  try {
    n.writeFileSync(watPath, reshaped);
    // No passes, but keep the final StackIR stage `-O<level>` ends with, which
    // re-assembly would otherwise skip (it is what keeps the size delta small).
    const stackIr = [
      `--optimize-level=${optimizeLevel}`,
      ...(shrinkLevel > 0 ? [`--shrink-level=${shrinkLevel}`] : []),
      "--generate-stack-ir",
      "--optimize-stack-ir",
    ];
    const assembleArgs = [watPath, "-o", outPath, ...stackIr, ...sourceMapArgs(cli, { output: outPath }), ...flags];
    n.execFileSync(wasmOptPath, assembleArgs, { timeout: assembleBudget, stdio: ["ignore", "ignore", "pipe"] });
    const assembled = readOptimized(cli, outPath);
    return ok({ ...assembled, binary: restoreCustomSections(optimized.binary, assembled.binary) });
  } catch (err) {
    return unoptimized("re-assembly", err, assembleBudget);
  }
}

function optimizeWithSystemBinary(
  binary: Uint8Array,
  options: OptimizeOptions,
  run: OptimizerRun,
  pass: number,
): OptimizeResult | null {
  const { preserveNames = false, timeoutMs = WASM_OPT_DEFAULT_TIMEOUT_MS } = options;
  // (#6742) A caller-supplied limit bounds the whole invocation, #4586 retry
  // included; the 600 s default keeps applying to each run separately.
  const timeoutCoversRetry = options.timeoutMs !== undefined;
  const n = getNodeImportsSync();
  if (!n) return null; // Not in Node.js environment (browser)

  const wasmOptPath = resolveWasmOptPath(n);
  if (!wasmOptPath) return null;

  // Binaryen 132 added compact imports to --all-features. Capability-probe
  // rather than version-check because callers may provide an older system
  // wasm-opt or a downstream build with a backported feature set.
  const featureFlags = wasmOptSupportsCompactImports(n, wasmOptPath)
    ? BINARYEN_PORTABLE_FEATURE_FLAGS
    : BINARYEN_BASE_FEATURE_FLAGS;

  // Write to temp file, run wasm-opt, read result
  const tmpDir = n.mkdtempSync(n.join(n.tmpdir(), "js2wasm-opt-"));
  const cli: WasmOptCli = {
    n,
    wasmOptPath,
    tmpDir,
    flags: [...featureFlags, ...(preserveNames ? ["-g"] : [])],
    sourceMap: options.sourceMap,
  };
  const inputPath = n.join(tmpDir, "input.wasm");
  const outputPath = n.join(tmpDir, "output.wasm");

  try {
    n.writeFileSync(inputPath, binary);
    if (options.sourceMap) writeSourceMap(n, inputPath, options.sourceMap.text);

    // #1580: js2wasm emits constructs from a broad set of post-MVP proposals:
    // saturating float-to-int (nontrapping-float-to-int), array.copy / array.fill
    // (bulk-memory), tail calls in return position, multivalue blocks, and the
    // string proposal when targeting JS hosts. Enable everything wasm-opt
    // understands; the cost of an unused-feature flag is zero, the cost of a
    // missing one is a fatal validator error inside wasm-opt (which previously
    // surfaced as the misleading "wasm-opt not available" warning at the
    // outer try/catch). Use `--all-features` rather than enumerating; it's
    // the same set wasm-opt uses for `wasm-opt --all-features`.
    // The shared portable-feature flags exclude proposal encodings Binaryen
    // may otherwise introduce while rewriting the module: exact references
    // from custom-descriptors, and (since Binaryen 132) compact import kind
    // 0x7e. js2wasm emits neither, and Node 25/current Wasmtime reject them.
    // (#4157) `JS2WASM_INLINE_HINTS` — binaryen's inlining knobs. Both lists
    // are empty (and the argv byte-identical) unless the flag is set. `pre`
    // must precede `-O<level>`: `--no-inline` is a PASS and binaryen runs
    // passes in command order.
    const hints = inlineHintArgs();
    const args: string[] = [
      inputPath,
      ...hints.pre,
      ...NO_FULL_INLINE_ARGS,
      ...optimizerArgs(options, hints.post),
      "-o",
      outputPath,
      ...sourceMapArgs(cli, { input: inputPath, output: outputPath }),
      ...hints.post,
      ...cli.flags,
    ];

    const execOptions = {
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
    };
    const firstRunStarted = Date.now();
    const deadline = timeoutCoversRetry ? firstRunStarted + timeoutMs : undefined;
    const fallback = pass === 1 ? "UNOPTIMIZED binary" : `validated output from round ${pass - 1}`;
    const reshape = (warning?: string): OptimizeResult =>
      reshapeOptimizedTryTables(cli, binary, run, timeoutMs, deadline, fallback, warning);
    try {
      n.execFileSync(wasmOptPath, args, execOptions);
    } catch (err) {
      // Surface wasm-opt's actual error message instead of falling through to
      // the misleading "not available" warning. A validator error here means
      // we emitted something wasm-opt rejected — that's a compiler bug worth
      // seeing, not a missing-binary problem.
      let { text, timedOut } = wasmOptFailure(err, timeoutMs);

      // (#4586) Standardized Wasm EH uses `try_table`, which Binaryen 125's
      // O4-only Flatten pass classifies as control flow but does not implement.
      // Binaryen aborts at Flatten.cpp instead of declining the pass. Preserve
      // the standardized output required by current Wasmtime/Wasmer and retry
      // the SAME O4 pipeline with only that unsupported pass omitted. Keep this
      // signature deliberately narrow: every other optimizer failure must
      // remain loud and return the raw binary below.
      const unsupportedFlatten =
        run.option === "-O4" &&
        text.includes("Flatten.cpp:") &&
        (text.includes("unexpected expr type") || text.includes("Unsupported instruction for Flatten: try_table"));
      const unsupportedBrOn = run.option === "-O4" && text === "Fatal: Unsupported instruction for Flatten: BrOn";
      if (unsupportedBrOn || unsupportedFlatten) {
        try {
          const retryTimeout = timeoutCoversRetry ? Math.max(1, timeoutMs - (Date.now() - firstRunStarted)) : timeoutMs;
          n.execFileSync(wasmOptPath, [...args, "--skip-pass=flatten"], { ...execOptions, timeout: retryTimeout });
          return reshape(
            unsupportedBrOn
              ? "wasm-opt -O4 omitted Binaryen's unsupported flatten pass for br_on_non_null output; all remaining O4 passes completed."
              : "wasm-opt -O4 omitted Binaryen's unsupported flatten pass for standardized try_table output; all remaining O4 passes completed.",
          );
        } catch (retryError) {
          // (#6732) The retry's failure is the actionable one: put it first
          // so the 800-char cut below cannot drop it.
          const retry = wasmOptFailure(retryError, timeoutMs);
          timedOut = retry.timedOut;
          text = `retry without flatten failed: ${retry.text}\n(first run: ${text})`;
        }
      }
      // (#4157 entry 31) LOUD, unconditionally: the warning field alone was
      // ignored by every consumer, so a timeout here silently shipped an
      // unoptimized binary into perf measurements twice. stderr is the one
      // channel every harness keeps.
      process.stderr.write(
        `[optimize] wasm-opt ${run.option} FAILED — shipping ${fallback} (${binary.length} bytes). ` +
          (pass === 1 ? "Perf/size numbers from this build are not comparable to an optimized one. " : "") +
          `Cause: ${text.slice(0, 200).trim()}\n`,
      );
      return {
        binary,
        sourceMap: options.sourceMap?.text,
        optimized: false,
        warning: `wasm-opt ${run.option} failed: ${text.slice(0, 800).trim()}`,
        ...(timedOut ? { timedOut } : {}),
      };
    }

    return reshape();
  } finally {
    try {
      n.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}
