import "./lib/direct-path.mjs";
import {
  capturePreparedJobRequest,
  preparedJobOptions,
  compileResultHasErrors,
  refusePreparedArtifactPaths,
  observePreparedExecutionJobResult,
  observePreparedFrontendJobResult,
} from "./test262-prepared-request.mjs";
import { requireTest262CompilerPath } from "./test262-compiler-path.mjs";
import { compiledSupplies, takesCompiledLibraries } from "./test262-realm-library.mjs";
import { wholeRealmLibraries } from "./test262-whole-library.mjs";
/**
 * Unified test262 worker — compiles AND executes a test in one process.
 * Uses child_process.fork for full memory isolation.
 *
 * Protocol:
 *   Parent sends: { id, source, execute, isNegative, isRuntimeNegative, negativePhase?, target?, fixtureFiles?, dynamicFixtureFiles?, entryFile?, selfModuleGraph? }
 *   Worker sends: { id, status, error?, ret?, compileMs?, execMs?, errorCodes?, ... }
 *
 * When execute=false: compile only, write to disk (for cache warming).
 * When execute=true: compile + instantiate + run test(), return full result.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { compile, compileMulti, createIncrementalCompiler } from "./compiler-bundle.mjs";
// (#5353) NAMESPACE imports, deliberately, for the two symbol sets this worker
// FEATURE-DETECTS rather than requires. `buildTemporalProvider` lives in the
// bundle only when it was built from `scripts/compiler-bundle-entry.ts`, and
// the linked-provider lifecycle lives in the runtime bundle only when that was
// built from `scripts/runtime-bundle-entry.ts`. Several helper scripts still
// esbuild `src/index.ts` / `src/runtime.ts` directly; a named import of a
// missing export is a LOAD-time error, which would take the whole sharded lane
// down over an optional feature. Detected below, and absent ⇒ rows run
// unlinked, exactly as they did before #5353.
import * as compilerBundle from "./compiler-bundle.mjs";
import * as runtimeBundle from "./runtime-bundle.mjs";
import { buildImports } from "./runtime-bundle.mjs";
import { poisonRecycleReason } from "./test262-poison-error.mjs";
import { negativeCompileErrorMatches, negativeCompileSucceededVerdict } from "./negative-verdict.mjs";
import { asyncRowVerdict, runtimeNegativeThrowAccepted } from "./test262-runtime-verdict.mjs";
import { hasPinnedEntryValueSelfImport, hasPinnedNamespaceSelfModuleImport } from "./test262-fixture-graph.mjs";
// (#3613) ONE reader of a thrown value, shared with tests/test262-runner.ts.
import { readThrownValue, safeStringifyThrown } from "./lib/wasm-exn-render.mjs";
import {
  startNativeEvalBoundaryObservation,
  NATIVE_EVAL_OBSERVATION_FIELD,
} from "./lib/native-eval-boundary-observation.mjs";
import { SANDBOX_GLOBAL_NAMES, applySandboxGlobalFunctionAttributes } from "./test262-sandbox-globals.mjs";
// (#4162) ONE import-object finaliser, shared with tests/test262-runner.ts and
// tests/test262-shared.ts. It owns the #2928 E6 standalone runtime-eval
// provider attachment (cached-binary loading + a fresh per-test namespace for
// `js2wasm:runtime-eval` imports). This worker used to own that logic alone;
// the in-process lanes did not have it, so their standalone runs died at
// instantiate and MASKED the tests' real error signatures.
import { instantiateTest262Module, TEST262_DYNAMIC_CODE_POLICY } from "./test262-import-object.mjs";
import { drainAndCaptureNativeStdout, linkedPeerExports } from "./test262-native-drain.mjs";
// (#5353) ONE gate + ONE pre-warm contract for the compiled `Temporal` global,
// shared with tests/test262-runner.ts and tests/test262-shared.ts.
import {
  readTemporalPrewarmStamp,
  temporalCacheDir,
  temporalProviderCompileOptions,
  temporalProviderDisabled,
  test262TemporalLaneEnabled,
  withTemporalCompilerFingerprint,
} from "./test262-temporal.mjs";
import {
  harnessProviderCompileOptions,
  harnessProviderMemoKey,
  test262CompilerBundleHash,
  test262HarnessProviderCacheDir,
  test262HarnessProviderLaneCacheDir,
} from "./test262-harness-cache.mjs";

// ── Bundle hash (#1521) ────────────────────────────────────────────────
// Each cache entry written below carries a `bundle_hash` field. When the
// runner restores a stale cache (via the `test262-cache-v2-` loose
// restore-keys fallback), it can detect entries from a different compiler
// bundle and recompile them. Entries written from the *same* bundle as the
// current run can be reused immediately — even across PRs.
//
// Hash inputs (in priority order):
//   1. TEST262_BUNDLE_HASH env var (set by CI from `hashFiles(...)` digest)
//   2. sha256 of the source-runner compiler bundle or packaged compiler entry
//
// Computed once per worker startup — cheap (a few MB read + sha256).
// (#6723 P1) One implementation, shared with the harness-provider cache key.
const BUNDLE_HASH = test262CompilerBundleHash();

// ── Standalone runtime-eval provider (#2928 E6/E7, now shared — #4162) ──
// A standalone module whose ONLY dynamic-code dependency is the core-Wasm
// `js2wasm:runtime-eval` namespace links against a separately compiled
// Acorn+interpreter provider (or, on a miss, the REFUSAL provider). Tier
// selection, the per-test fresh instance, and the stderr provenance line all
// live in scripts/test262-import-object.mjs now, so the in-process lanes cannot
// diverge from this worker again. `TEST262_DISABLE_RUNTIME_EVAL_PROVIDER=1`
// remains the measurement kill-switch.
// This worker's provenance prefix is passed at the call site below.
const RUNTIME_EVAL_PROVIDER_LABEL = "test262-worker";

// (#3441) The sandbox-globals list is now the single shared source in
// scripts/test262-sandbox-globals.mjs — imported by BOTH this worker and
// tests/test262-runner.ts so the two lanes can never drift again. It formerly
// stopped at "Reflect" here (missing the #3419 TypedArray cluster + Atomics),
// stranding ~2,069 default-lane TypedArray-ctor tests at "Cannot convert null
// to object [in __module_init()]".
const ORIGINAL_HARNESS_SANDBOX_GLOBALS = SANDBOX_GLOBAL_NAMES;

function buildOriginalHarnessSandbox(consoleProxy) {
  const sandbox = Object.create(null);
  const context = createContext(sandbox);
  for (const name of ORIGINAL_HARNESS_SANDBOX_GLOBALS) {
    try {
      sandbox[name] = runInContext(name, context);
    } catch {}
  }
  // (#6492 r16) The copy loop assigns, which creates ENUMERABLE properties;
  // §19.2's function-valued globals are non-enumerable and the corpus checks it
  // (`S15.1.2.2_A9.5` &c.).
  applySandboxGlobalFunctionAttributes(sandbox);
  Object.defineProperties(sandbox, {
    eval: { value: runInContext("eval", context), writable: true, enumerable: false, configurable: true },
    undefined: { value: undefined, writable: false, enumerable: false, configurable: false },
    Infinity: { value: Number.POSITIVE_INFINITY, writable: false, enumerable: false, configurable: false },
    NaN: { value: Number.NaN, writable: false, enumerable: false, configurable: false },
  });
  // (#6492 r18) `Promise` is the ONE builtin the sandbox must NOT own a
  // separate copy of. The runtime mints every promise in the HOST realm
  // (`Promise_new_pending` / `Promise_resolve` / `_wrapThenable`), and moving
  // that minting into the sandbox was measured at 536 -> 336 on
  // `built-ins/Promise/` — §27.2.4.7's `nextPromise.constructor === C` fast
  // path and every `Object.getPrototypeOf(p) === Promise.prototype` assertion
  // need minting, the capability `C` and the value read to sit in ONE realm.
  // Meanwhile the compiled `Promise` identifier resolves through the sandbox
  // (`declared_global`), so a test's `Promise.resolve = fn` landed on a
  // `Promise` nothing else in the pipeline ever looked at. Sharing the host
  // intrinsic collapses that split at its source, in the fixture, instead of
  // threading a realm through the product runtime. A program that reaches it
  // through a host import takes its worker with it (`hostRealmReason`).
  sandbox.Promise = Promise;
  sandbox.console = consoleProxy;
  sandbox.globalThis = sandbox;
  // (#3428) asyncHelpers.js guards `asyncTest` with
  // `Object.prototype.hasOwnProperty.call(globalThis, "$DONE")` and throws
  // "asyncTest called without async flag" when it's absent. A JS engine running
  // the harness as a SCRIPT exposes the top-level `function $DONE`
  // (doneprintHandle.js) as a globalThis own-property, but our compiled MODULE
  // keeps `$DONE` a module-local binding, so the guard failed on all 225
  // asyncTest-based tests. Expose a stub own-property so the guard passes; the
  // real, module-local `$DONE` (lexically in scope inside `asyncTest`) still
  // drives the completion callback that emits the `Test262:AsyncTestComplete`
  // marker.
  sandbox.$DONE = () => {};
  return sandbox;
}

requireTest262CompilerPath(process.env.TEST262_COMPILER_PATH);
/** (#8759) The compiler has their text. A run may take them as `prewarm-test262-realm-library.mjs` compiled them. */
const REALM_LIBRARIES = takesCompiledLibraries(process.env.TEST262_REALM_LIBRARY)
  ? compiledSupplies(await wholeRealmLibraries(compilerBundle), compilerBundle.decodeLibrary)
  : [];

/** (#9668) The program of job `id` for linear memory, which the job behind it runs, and (#9904) the one behind that. */
let compiledBeside;
/** Undefined where that job has to compile its program itself. */
function takeCompiledBeside({ compiledWith, keepsProgram }) {
  const beside = compiledBeside;
  if (!keepsProgram) compiledBeside = undefined;
  return compiledWith !== undefined && beside?.id === compiledWith ? beside.result : undefined;
}

let incrementalCompiler = null;
function createFreshCompiler() {
  try {
    incrementalCompiler = createIncrementalCompiler({
      sourceMap: true,
      sourceMapUrl: "test.wasm.map",
      emitWat: false,
      skipSemanticDiagnostics: true,
    });
  } catch (e) {
    incrementalCompiler = null;
  }
}
createFreshCompiler();

// (#4035) Everything this worker compiles is INSPECTED from JS afterwards: the
// exec path renders native exception payloads through `__exn_render_*` (#2962)
// and drains the host-free print sink through `__stdout_*` (#3469), and the
// host lane reaches into WasmGC values through the `__vec_*`/`__sget_*` bridge.
// Standalone/WASI now default to `hostBridge: "off"` so a DEPLOYED pure-Wasm
// module ships only its own exports; the harness is the opt-in case. Injecting
// it in both wrappers covers every compile site at once — and a caller may
// still override by passing its own `hostBridge`. (#7453) The runtime-negative
// verdict also reads a thrown payload's error kind through `__exn_render_kind`.
const HARNESS_INSPECTION = { hostBridge: "always", exceptionKindExport: true };

// #6776: the worker validates itself with source-mapped reporting; the library default would turn the negative-test arm's compile failure into an incidental pass (see #2920).
const WORKER_SELF_VALIDATES = { validate: false };
// Fallback-free pass metric: every compile records which terminal units the IR
// emitted and which fell back to a direct (legacy) body, so the report can
// count passes that ran with zero legacy bodies as a separate percentage and
// rank the remaining fallback reasons by test count.
const IR_ROUTE_CENSUS = { trackIrOutcomes: true };

function compileSingleSource(source, options) {
  const opts = {
    ...HARNESS_INSPECTION,
    ...(options.wholeProgram === undefined ? WORKER_SELF_VALIDATES : {}),
    ...IR_ROUTE_CENSUS,
    ...options,
  };
  return incrementalCompiler ? incrementalCompiler.compile(source, opts) : compile(source, opts);
}

function compileMultipleSources(files, entryFile, options) {
  const opts = {
    ...HARNESS_INSPECTION,
    ...(options.wholeProgram === undefined ? WORKER_SELF_VALIDATES : {}),
    ...IR_ROUTE_CENSUS,
    ...options,
  };
  return incrementalCompiler?.compileMulti
    ? incrementalCompiler.compileMulti(files, entryFile, opts)
    : compileMulti(files, entryFile, opts);
}

// Suppress unhandled Promise rejections from async tests
process.on("unhandledRejection", () => {});

function compileTargetFromMessage(target) {
  return target === "linear" || target === "wasi" || target === "standalone" ? target : undefined;
}

/** A lane whose module needs no host: the standalone target, and linear memory on the Prepared path. */
const isHostFreeLane = (target, preparedRequest) =>
  target === "standalone" || (target === "linear" && preparedRequest !== undefined);

function summarizeImportName(desc) {
  if (!desc || typeof desc !== "object") return undefined;
  const moduleName = desc.module ?? desc.moduleName ?? desc.module_name ?? "env";
  const name = desc.name ?? desc.field ?? desc.fieldName ?? desc.importName;
  if (!name) return undefined;
  return `${moduleName}::${name}`;
}

function summarizeImports(imports) {
  if (!Array.isArray(imports)) return [];
  // Index-based: a program with host imports may have deleted
  // Array.prototype[Symbol.iterator] before this row is reported (#4758).
  const names = [];
  for (let i = 0; i < imports.length; i++) {
    const name = summarizeImportName(imports[i]);
    if (name && names.indexOf(name) < 0) names.push(name);
  }
  return names.sort();
}

function classifyHostImportLeak(importNames) {
  if (!Array.isArray(importNames) || importNames.length === 0) return undefined;
  const joined = importNames.join(" ");
  if (
    /__extern_|__object_|__defineProperty|__get_builtin|__new_plain_object|__register_|__proto_method_call/.test(joined)
  ) {
    return "dynamic_object_property";
  }
  if (/__iterator|__array_from_iter|__gen_|generator|async_iterator/.test(joined)) return "iterator_protocol";
  if (/RegExp_|regexp/i.test(joined)) return "regexp";
  if (/JSON_/i.test(joined)) return "json";
  if (/__extern_eval|__dynamic_import|Function_new/.test(joined)) return "dynamic_code";
  if (/wasm:js-string/.test(joined)) return "js_string";
  if (/wasi_snapshot_preview1/.test(joined)) return "wasi";
  return "host_import";
}

function buildResultMetadata(result, reachedTest) {
  const imports = summarizeImports(result?.imports);
  const hostImportLeakClass = classifyHostImportLeak(imports);
  // (#7354 U) Prepared lane: the functions whose body is the run-time abort, on every row of a compiled program.
  const abortBodies = result ? compilerBundle.requiredPreparedAbortBodies(result) : undefined;
  return {
    ...(imports.length > 0 ? { imports } : {}),
    ...(hostImportLeakClass ? { hostImportLeakClass } : {}),
    ...(abortBodies?.length ? { abortBodies } : {}),
    ...summarizeIrRoute(result?.irOutcomes),
    reachedTest,
  };
}

/**
 * Per-compile IR route census from the compiler's `irOutcomes` ledger: how many
 * terminal units there were, how many were emitted from a direct (legacy)
 * body, and the fallback reason codes behind those. `{}` when the ledger is
 * absent (older compiler bundles), so rows stay byte-identical there.
 */
function summarizeIrRoute(outcomes) {
  if (!Array.isArray(outcomes)) return {};
  let irUnits = 0;
  let irLegacyUnits = 0;
  let irDualUnits = 0;
  const codes = new Map();
  for (const outcome of outcomes) {
    if (!outcome || outcome.kind === "non-executable") continue;
    irUnits++;
    // A unit whose IR body was emitted ships the IR body even when the direct
    // dispatcher also ran (stage `patch`: the IR body replaced the legacy
    // slot; a parity mismatch would have left a failure row instead). Only a
    // unit with NO IR body is a legacy unit.
    if (outcome.irBodyEmitted) {
      if (outcome.legacyBodyEmitted) irDualUnits++;
      continue;
    }
    irLegacyUnits++;
    const code =
      outcome.kind === "emitted" ? "withdrawn-after-emit" : `${outcome.kind}:${outcome.stage}:${outcome.code}`;
    codes.set(code, (codes.get(code) ?? 0) + 1);
  }
  return {
    irUnits,
    irLegacyUnits,
    ...(irDualUnits > 0 ? { irDualUnits } : {}),
    ...(codes.size > 0
      ? { irFallbackCodes: [...codes].sort((a, b) => b[1] - a[1]).map(([code, count]) => ({ code, count })) }
      : {}),
  };
}

function isFixtureFileRecord(fixtureFiles) {
  return fixtureFiles && typeof fixtureFiles === "object" && !Array.isArray(fixtureFiles);
}

function hasFixtureGraph(fixtureFiles) {
  return isFixtureFileRecord(fixtureFiles) && Object.keys(fixtureFiles).length > 0;
}

function hasValidatedSelfNamespaceGraph({ selfModuleGraph, originalHarness, entryFile, fixtureFiles, source }) {
  return (
    selfModuleGraph === true &&
    originalHarness === true &&
    isFixtureFileRecord(fixtureFiles) &&
    typeof source === "string" &&
    hasPinnedNamespaceSelfModuleImport(entryFile, source)
  );
}

function hasValidatedEntrySelfImportGraph({
  requiresEntrySelfImportGraph,
  originalHarness,
  entryFile,
  fixtureFiles,
  source,
}) {
  return (
    requiresEntrySelfImportGraph === true &&
    originalHarness === true &&
    isFixtureFileRecord(fixtureFiles) &&
    Object.keys(fixtureFiles).length === 0 &&
    hasPinnedEntryValueSelfImport(entryFile, source)
  );
}

// #3506 — the 5 resolution-phase paths in this slice import Test262's
// `ensure-linking-error_FIXTURE.js`, whose deliberate self-import of an
// unexported binding is reported by TypeScript as TS2459. Requiring that
// graph-resolution evidence prevents an unrelated entry grammar/type
// diagnostic from satisfying the requested resolution SyntaxError. Keep this
// narrow: other resolution populations remain on their existing policy until
// their own compiler support is verified (the #3491 TS2308 control).
const FYI_NEGATIVE_FIXTURE_RESOLUTION_CODES = new Set([2459]);

// ── (#5353) the compiled `Temporal` global, in the SHARDED lane ─────────
//
// #5248 wired the in-process runner and deliberately left this lane alone, so
// the PUBLISHED conformance number contained no Temporal gain at all — the
// committed baseline is produced exclusively by this worker. Two constraints
// shape the wiring here, and neither applies to the in-process lane:
//
//  1. NO COLD BUILD, EVER. A fork is killed at 30 s; a cold provider build is
//     ~40-65 s. So this worker refuses to call `buildTemporalProvider` unless
//     `scripts/prewarm-temporal-provider.mjs` has already written a stamp whose
//     key matches the provider it would ask for — then the call is the measured
//     ~1 s cache read. Without the stamp the rows run UNLINKED (today's
//     behaviour) instead of timing out one after another across the shard.
//  2. ONE PROVIDER PER TARGET (#5383 S3). Until this slice the rule here was
//     "host lane only", because the only provider that existed was `--target
//     gc` with the JS host adapter. #5383 builds a host-free standalone one, so
//     the lane question is now answered by `test262TemporalLaneEnabled` in
//     scripts/test262-temporal.mjs — the SAME function the in-process lane and
//     the shard parent call, so the three can never disagree about which rows
//     get a binding.
//
//     The old note's second half — that linking under standalone would trip
//     this worker's own #2961 guard — turns out to be false, and it was worth
//     measuring rather than inheriting: a standalone consumer linked against
//     the standalone provider reports `result.imports === []` (measured
//     2026-09-12, `.tmp/s3-imports.mts`; the six real wasm imports all live in
//     the provider's `link:` namespace, which the compiler's import list
//     deliberately excludes because the linker satisfies them). So the guard
//     needs no relaxation and keeps its full strength for every other row —
//     the outcome to prefer, since a widened #2961 guard is exactly how a
//     host-import leak would stop being visible.
//
//     Standalone additionally REQUIRES the stamp (the host lane does not),
//     which is the fail-soft hinge: no standalone artifact ⇒ rows run unlinked
//     exactly as before, never a cold build and never a per-row timeout.
/** Memoised per target — including the `null`, so a stampless fork asks once. */
const temporalProviderPromises = new Map();
let temporalUnavailableAnnounced = false;

/** Say ONCE, on stderr, why this fork is running Temporal rows unlinked. */
function announceTemporalUnavailable(reason) {
  if (temporalUnavailableAnnounced) return;
  temporalUnavailableAnnounced = true;
  // Loud, because a silent null is indistinguishable from "the wiring did
  // nothing" and would be read as a conformance result.
  console.error(`[test262-worker] Temporal provider NOT linked (${reason}); rows keep the ambient lane`);
}

/**
 * Are both halves of the wiring present in the bundles this worker loaded?
 *
 * `compiler-bundle.mjs` must come from `scripts/compiler-bundle-entry.ts` and
 * `runtime-bundle.mjs` from `scripts/runtime-bundle-entry.ts`. A bundle built
 * straight from `src/` lacks these and the feature degrades instead of failing.
 */
function temporalWiringAvailable() {
  return (
    typeof compilerBundle.buildTemporalProvider === "function" &&
    typeof compilerBundle.compileWithTemporalGlobal === "function" &&
    typeof compilerBundle.temporalProviderCacheKey === "function" &&
    typeof runtimeBundle.instantiateLinkedProviders === "function" &&
    typeof runtimeBundle.wireCompiledInstance === "function"
  );
}

/**
 * Build (or, in practice, cache-read) the provider once per fork, per target.
 *
 * (#6706) The JS-host lane links a provider compiled under the native regime,
 * certified by its OWN stamp. With no such stamp its rows run unlinked
 * (announced).
 */
async function getWorkerTemporalProvider(target) {
  const memoKey = target ?? "host";
  const memoised = temporalProviderPromises.get(memoKey);
  if (memoised) return memoised;
  const promise = (async () => {
    if (temporalProviderDisabled()) {
      announceTemporalUnavailable("JS2WASM_TEST262_TEMPORAL=0");
      return null;
    }
    if (!temporalWiringAvailable()) {
      announceTemporalUnavailable("bundles do not export the provider wiring — rebuild from the bundle entries");
      return null;
    }
    // The lane question, asked HERE rather than per row: this getter memoises,
    // so the stamp is read once per fork instead of once per Temporal row.
    const cacheDir = temporalCacheDir();
    if (!test262TemporalLaneEnabled(target, cacheDir)) {
      announceTemporalUnavailable(`the ${memoKey} lane has no eligible provider`);
      return null;
    }
    const stamp = readTemporalPrewarmStamp(cacheDir, target);
    if (!stamp) {
      announceTemporalUnavailable(`no ${memoKey} pre-warm stamp in ${cacheDir}`);
      return null;
    }
    // (#6882) Keyed with the compiler's identity, exactly as the pre-warm did.
    const compileOptions = withTemporalCompilerFingerprint(temporalProviderCompileOptions(target));
    const { loadTemporalPolyfillSource } = await import("./test262-temporal.mjs");
    const polyfillSource = await loadTemporalPolyfillSource();
    const key = compilerBundle.temporalProviderCacheKey({ polyfillSource, compileOptions });
    if (key !== stamp.key) {
      // A stamp from a different polyfill (or different provider compile
      // options) does not certify THIS provider, and building it here is the
      // 30 s-timeout hazard. Refuse rather than gamble.
      announceTemporalUnavailable(`pre-warm stamp key ${stamp.key.slice(0, 16)} != ${key.slice(0, 16)}`);
      return null;
    }
    const provider = await compilerBundle.buildTemporalProvider({ polyfillSource, cacheDir, compileOptions });
    console.error(
      `[test262-worker] Temporal provider (${memoKey}) ${provider.namespace} (${provider.artifact.binary.length} B) ` +
        `in ${provider.buildMs}ms cacheHit=${provider.cacheHit} from ${cacheDir}`,
    );
    if (!provider.cacheHit) {
      // The stamp said it was warm and it was not. Not fatal (we already paid),
      // but it is exactly the condition that makes a shard slow, so name it.
      console.error("[test262-worker] WARNING: Temporal provider was built COLD despite a matching pre-warm stamp");
    }
    return provider;
  })().catch((error) => {
    announceTemporalUnavailable(String(error));
    return null;
  });
  temporalProviderPromises.set(memoKey, promise);
  return promise;
}

// ────────────────────────── (#3451) linked-harness provider ───────────
//
// The harness prefix is compiled ONCE per include-set into a separate provider
// module and every body is compiled against it. There are 64 distinct prefixes
// in the whole corpus (#3451 slice 1), so a fork sees a handful.
//
// The 30 s per-row fork budget is the constraint that shapes this, exactly as
// it shapes the Temporal provider (#5353): a COLD provider build is 0.7-2.9 s,
// affordable only if amortised — so the promise (including a rejection) is
// memoised per prefix and per target for the fork's lifetime.
// `scripts/prewarm-test262-harness-providers.mjs` fills the on-disk cache ahead
// of a shard so even the first row of each include-set is a cache read.

/** Memoised per (target, prefix) — including failures, so a bad prefix is asked once. */
const harnessProviderPromises = new Map();
let harnessProviderUnavailableAnnounced = false;

function announceHarnessProviderUnavailable(reason) {
  if (harnessProviderUnavailableAnnounced) return;
  harnessProviderUnavailableAnnounced = true;
  // Loud: a silent null here means every row quietly ran the honest lane while
  // the run still claimed to be measuring the linked one.
  console.error(`[test262-worker] linked harness provider NOT available (${reason}); rows fall back to honest`);
}

/** Are both halves of the wiring present in the bundles this worker loaded? */
function harnessProviderWiringAvailable() {
  return (
    typeof compilerBundle.buildHarnessProvider === "function" &&
    typeof compilerBundle.compileHarnessLinkedBody === "function" &&
    typeof runtimeBundle.instantiateLinkedProviders === "function" &&
    typeof runtimeBundle.wireCompiledInstance === "function"
  );
}

async function getWorkerHarnessProvider(harnessPrefix, target) {
  if (!harnessProviderWiringAvailable()) {
    announceHarnessProviderUnavailable("bundles do not export the provider wiring — rebuild from the bundle entries");
    return null;
  }
  const memoKey = harnessProviderMemoKey(harnessPrefix, target);
  const memoised = harnessProviderPromises.get(memoKey);
  if (memoised) return memoised;
  const promise = (async () => {
    const cacheDir = test262HarnessProviderLaneCacheDir();
    const provider = await compilerBundle.buildHarnessProvider({
      harnessPrefix,
      cacheDir,
      compileOptions: harnessProviderCompileOptions(target),
    });
    console.error(
      `[test262-worker] harness provider ${provider.namespace} (${provider.artifact.binary.length} B, ` +
        `${provider.getters.size} getters) in ${provider.buildMs}ms cacheHit=${provider.cacheHit} from ${cacheDir}`,
    );
    return provider;
  })().catch((error) => {
    announceHarnessProviderUnavailable(String(error));
    return null;
  });
  harnessProviderPromises.set(memoKey, promise);
  return promise;
}

/**
 * (#6723 D3) The text a linked-lane row compiles when it falls back to the
 * honest lane: the honest assembly of the same variant, as the parent built it.
 * `prefix + source` is NOT that for a strict variant — the directive lands
 * after the harness, where it is no longer a directive prologue, so a strict
 * row silently ran sloppy (4 standalone rows flipped pass→fail on it).
 */
function linkedHarnessHonestSource(linkedHarness, source) {
  return linkedHarness.honestSource ?? linkedHarness.harnessPrefix + source;
}

async function doCompile(
  source,
  sourceMapUrl,
  target,
  inferModuleStrictArguments,
  originalHarness,
  fixtureFiles,
  entryFile,
  moduleGraph,
  isNegative,
  negativePhase,
  temporal,
  linkedHarness,
  // (#6491 r3) Explicit SCRIPT goal, computed from METADATA by `isScriptGoal`
  // in the caller. Threaded to EVERY compile branch below so the honest
  // whole-assembly and the linked body-only unit are given the same goal.
  scriptGoal,
  preparedRequest,
) {
  // (#3049 C1 / #3123) Host lane (no target) defers top-level init:
  // `__module_init` is exported instead of wired to the wasm `(start)`
  // section, and the exec path below calls it right after `setInstance` so
  // top-level code runs against a fully-wired runtime. Aligned with
  // compiler-fork-worker.mjs + tests/test262-runner.ts (#1251 both-paths
  // rule). Wasi and the ordinary linear target keep their own `_start` init model; a Prepared
  // linear program takes the standalone rule below.
  // compileMulti fixture graphs follow the same host rule after #3505: its
  // progressively accumulated dependency-order initializers retain only the
  // final `__module_init` export, so the graph can be wired before that one
  // initializer runs without producing duplicate Wasm exports.
  //
  // (#2860 F3) The STANDALONE lane joins the defer rule. Under the `(start)`
  // model a top-level throw — which in originalHarness mode is EVERY runtime
  // failure, since all test code is top-level — surfaces out of
  // `WebAssembly.instantiate` with `instance === null`, so the #2962 native
  // exception-render path (`__exn_render_prepare`/`__exn_render_char`, which
  // needs a live instance) is unreachable and ~8,600 heterogeneous standalone
  // failures collapse onto the one opaque "wasm exception during module init"
  // label. Deferring init makes the throw happen at the explicit
  // `__module_init()` call below, with a live instance, so the real failure
  // signature (Test262Error message, TypeError, …) is rendered. Verdicts are
  // unchanged (same scoring rule, richer error text); the only measured flips
  // are ≤7 corpus-wide runtime-negative tests whose thrown error TYPE becomes
  // observable via the tag and now correctly scores pass.
  // oracle-version-exempt: same re-hosting exemption as the #3123 host-lane
  // arm below — the EXISTING instantiate-throw classification moves to the
  // explicit __module_init call site; the scoring rule is byte-identical, so
  // rows are re-LABELLED (error text), not re-scored by policy.
  const deferOpt =
    (target && !isHostFreeLane(target, preparedRequest)) || (!originalHarness && inferModuleStrictArguments)
      ? {}
      : { deferTopLevelInit: true };
  if (moduleGraph) {
    if (!originalHarness || typeof entryFile !== "string" || entryFile.length === 0) {
      throw new Error("fixture graph requires an original-harness entryFile");
    }
    if (!isFixtureFileRecord(fixtureFiles)) {
      throw new Error("fixture graph requires an object fixtureFiles record");
    }
    if (Object.prototype.hasOwnProperty.call(fixtureFiles, entryFile)) {
      throw new Error(`fixture graph collides with entry file: ${entryFile}`);
    }

    // Preserve the literal FYI entry as its own Module and link the pinned
    // fixture sources beside it. The existing deferOpt wires runtime exports
    // before the graph's single initializer, including circular/self imports.
    return compileMultipleSources({ ...fixtureFiles, [entryFile]: source }, entryFile, {
      // #3506 — every virtual root is a real pinned `.js` file. With
      // `allowJs:false`, TypeScript excludes the graph before syntax checking
      // and codegen crashes at `undefined.kind`. Retain the literal JavaScript
      // roots for both verdicts. Parse/early graphs opt back into grammar + ES
      // early-error rejection; resolution graphs retain full linked-program
      // diagnostics. No path or source is rewritten.
      allowJs: true,
      strictJsSyntax: isNegative,
      enforceJsEarlyErrors: isNegative && negativePhase !== "resolution",
      // Whole-program presentation currently has no source-map producer.
      sourceMap: preparedRequest ? false : true,
      sourceMapUrl: sourceMapUrl || "test.wasm.map",
      emitWat: false,
      // Resolution negatives need TypeScript's linked-program diagnostics
      // (e.g. a fixture's missing export). Parse/early tests deliberately stop
      // before semantic analysis.
      skipSemanticDiagnostics: negativePhase !== "resolution",
      target,
      inferModuleStrictArguments,
      scriptGoal,
      ...deferOpt,
      ...(preparedRequest ?? {}),
    });
  }
  if (temporal && originalHarness && !moduleGraph) {
    // (#5353) Same options as the literal-harness branch below, routed through
    // `compileWithTemporalGlobal`: it prepends a ONE-line prelude binding bare
    // `Temporal` to the provider export, adds the declaration-only stub to the
    // graph, and publishes the provider in `result.linkedModules` for the
    // shared instantiate seam. The test source is otherwise byte-unchanged.
    //
    // This leaves the incremental Language Service (compileMulti builds its own
    // program), which is part of the per-row price #5248 measured; the
    // alternative — prepending the polyfill to each body — costs ~32 s a row.
    //
    // (#6489) HONESTY STAMP. This branch is tested BEFORE the linked branch
    // below, so inside a linked run a Temporal row is compiled by the honest
    // path — it is not a linked measurement and must not be counted as linked
    // agreement. Report it as a fallback with its own reason so the parity
    // report attributes it correctly. (A real linked+Temporal co-link is a
    // later slice; until then this is the accurate label, not a workaround.)
    //
    // In a linked run `source` is the BODY-ONLY unit (the provider carries the
    // harness prefix), so the honest compile must reconstruct the honest
    // assembly exactly as the linked fallback below does. Measured on the
    // second full-corpus run (35144322208): without this, every Temporal row
    // in the linked lane scored `assert is not defined` / `TemporalHelpers is
    // not defined` (2,000 + 723 rows) — the harness was never in the unit.
    let temporalSource = source;
    if (linkedHarness) {
      linkedHarness.fellBack = true;
      linkedHarness.fallbackReason = "temporal row: honest compile (compileWithTemporalGlobal)";
      temporalSource = linkedHarnessHonestSource(linkedHarness, source);
    }
    return compilerBundle.compileWithTemporalGlobal(temporalSource, temporal, {
      ...WORKER_SELF_VALIDATES,
      allowJs: true,
      fileName: "test.js",
      // Whole-program presentation currently has no source-map producer.
      sourceMap: preparedRequest ? false : true,
      sourceMapUrl: sourceMapUrl || "test.wasm.map",
      emitWat: false,
      skipSemanticDiagnostics: true,
      target,
      inferModuleStrictArguments,
      scriptGoal,
      ...deferOpt,
      ...(preparedRequest ?? {}),
    });
  }
  if (linkedHarness && originalHarness && !moduleGraph) {
    // (#3451 slice 3) LINKED shadow lane. `source` is the body-only unit; the
    // provider carries the harness prefix. Same option set as the literal
    // branch below, so the only deliberate difference is where the harness
    // came from.
    //
    // PER-ROW HONEST FALLBACK. A body may redeclare a harness name, or the
    // getter prelude may fail to type — link-shape problems that say nothing
    // about the test. Falling back keeps the row scored; NOT reporting the
    // fallback would let a partly-degraded run be read as a linked
    // measurement, which is the one thing a shadow oracle must never do. So
    // the caller is told, and the row is stamped `linked-harness-fallback`.
    const bodyOptions = {
      ...HARNESS_INSPECTION, // (#6723 D4) same bridge as the provider and the honest lane
      ...WORKER_SELF_VALIDATES,
      allowJs: true,
      fileName: "test.js",
      // Whole-program presentation currently has no source-map producer.
      sourceMap: preparedRequest ? false : true,
      sourceMapUrl: sourceMapUrl || "test.wasm.map",
      emitWat: false,
      skipSemanticDiagnostics: true,
      target,
      inferModuleStrictArguments,
      scriptGoal,
      // (#3451) A negative test's verdict IS the diagnostic, so the linked
      // branch must ask for the same ones the honest branch gets. The honest
      // single-file gate rejects syntax errors unconditionally and runs the JS
      // early-error checks; `compileMulti` does neither unless asked, so
      // without these a `negative: early` row compiles clean and scores
      // "expected SyntaxError but compiled with no diagnostic".
      strictJsSyntax: true,
      enforceJsEarlyErrors: isNegative && negativePhase !== "resolution",
      ...deferOpt,
      ...(preparedRequest ?? {}),
    };
    const provider = await getWorkerHarnessProvider(linkedHarness.harnessPrefix, target);
    if (provider) {
      try {
        const linked = await compilerBundle.compileHarnessLinkedBody(provider, linkedHarness.body, {
          ...bodyOptions,
          strict: linkedHarness.strict,
        });
        if (linked.success) return linked;
        linkedHarness.fallbackReason = `linked compile failed: ${(linked.errors ?? [])[0]?.message ?? "unknown"}`;
      } catch (error) {
        linkedHarness.fallbackReason = `linked compile threw: ${error?.message ?? String(error)}`;
      }
    } else {
      linkedHarness.fallbackReason = "no harness provider in this fork";
    }
    linkedHarness.fellBack = true;
    return compileSingleSource(linkedHarnessHonestSource(linkedHarness, source), bodyOptions);
  }
  if (originalHarness) {
    // The authoritative sharded-CI and test262.fyi lanes both compile literal
    // JavaScript harness assemblies. Keep those single-file builds on the same
    // persistent Language Service as the synthetic TypeScript lane; passing the
    // JS filename and allowJs mode here preserves ScriptKind while successive
    // harness/body edits can reuse TypeScript's Program and checker state.
    return compileSingleSource(source, {
      allowJs: true,
      fileName: "test.js",
      // Whole-program presentation currently has no source-map producer.
      sourceMap: preparedRequest ? false : true,
      sourceMapUrl: sourceMapUrl || "test.wasm.map",
      emitWat: false,
      skipSemanticDiagnostics: true,
      target,
      inferModuleStrictArguments,
      scriptGoal,
      ...deferOpt,
      ...(preparedRequest ?? {}),
    });
  }
  return compileSingleSource(source, {
    fileName: "test.ts",
    // Whole-program presentation currently has no source-map producer.
      sourceMap: preparedRequest ? false : true,
    sourceMapUrl: sourceMapUrl || "test.wasm.map",
    emitWat: false,
    skipSemanticDiagnostics: true,
    target,
    inferModuleStrictArguments,
    scriptGoal,
    ...deferOpt,
    ...(preparedRequest ?? {}),
  });
}

// (#3613, #7354 X) A thrown value is read by the ONE reader every test262 lane uses, `readThrownValue` in
// scripts/lib/wasm-exn-render.mjs (the #2870 guarded stringification, the #2962 native render, the #6723 linked
// peers); this worker only supplies its row context.

let currentNativeEvalBoundaryObservation = null;

function extractWasmExceptionMessage(err, instance, observation) {
  return readWorkerThrown(err, instance, observation).text;
}

/** The shared reader with this row's linked peers, abort table and boundary observation. */
function readWorkerThrown(
  err,
  instance,
  observation = currentNativeEvalBoundaryObservation?.reader("negative-match"),
) {
  return readThrownValue(err, { instance, peers: currentLinkedPeers, ...currentAborts, observation });
}

/**
 * (#6723) Export objects of the linked provider instances of the row being
 * executed (standalone linked-harness lane), for exception rendering and the
 * host-free async drain. Empty for every unlinked row.
 */
let currentLinkedPeers = [];

/** What the aborts of the Prepared row being executed stand for (#7354 U, #7486), for trap rendering. Empty elsewhere. */
let currentAborts = {};

function extractWasmFuncName(err) {
  // (#2962) guarded stringify — same #2870 hazard: `String(err)` on an exotic
  // thrown value (poisoned/prototype-less) throws a host TypeError mid-record.
  const stack = err?.stack ?? err?.message ?? safeStringifyThrown(err);
  const atMatch = stack.match(/at\s+(\w[\w$]*)\s+\(wasm:\/\//);
  if (atMatch) return atMatch[1];
  const fnMatch = stack.match(/function\s+#\d+:"([^"]+)"/);
  if (fnMatch) return fnMatch[1];
  return undefined;
}

function extractWasmByteOffset(err) {
  const text = `${err?.message ?? ""}\n${err?.stack ?? ""}`;
  const hexMatch = text.match(/:0x([0-9a-fA-F]+)/);
  if (hexMatch) return parseInt(hexMatch[1], 16);
  const plusMatch = text.match(/@\+(\d+)/);
  if (plusMatch) return parseInt(plusMatch[1], 10);
  const offsetMatch = text.match(/\boffset\s+(\d+)\b/i);
  if (offsetMatch) return parseInt(offsetMatch[1], 10);
  return undefined;
}

function decodeVLQSegment(segment) {
  const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const values = [];
  let i = 0;
  while (i < segment.length) {
    let vlq = 0;
    let shift = 0;
    let continuation = true;
    while (continuation && i < segment.length) {
      const digit = BASE64.indexOf(segment[i]);
      if (digit === -1) break;
      vlq |= (digit & 0x1f) << shift;
      continuation = (digit & 0x20) !== 0;
      shift += 5;
      i++;
    }
    const isNeg = (vlq & 1) === 1;
    values.push(isNeg ? -(vlq >>> 1) : vlq >>> 1);
  }
  return values;
}

function lookupSourceMapOffset(sourceMapJson, wasmOffset) {
  try {
    const sm = JSON.parse(sourceMapJson);
    const mappings = sm.mappings;
    if (!mappings) return undefined;
    const sources = sm.sources ?? [];
    const segments = mappings.split(",");
    let absWasmOffset = 0;
    let absSourceIdx = 0;
    let absLine = 0;
    let absCol = 0;
    let best;
    for (const seg of segments) {
      if (!seg) continue;
      const values = decodeVLQSegment(seg);
      if (values.length < 4) continue;
      absWasmOffset += values[0];
      absSourceIdx += values[1];
      absLine += values[2];
      absCol += values[3];
      if (absWasmOffset <= wasmOffset) {
        best = { line: absLine + 1, column: absCol + 1, source: sources[absSourceIdx] ?? "" };
      } else {
        break;
      }
    }
    return best;
  } catch {
    return undefined;
  }
}

function extractWatFunctionSnippet(wat, funcName) {
  if (!wat) return undefined;
  const lines = wat.split("\n");
  let start = -1;
  if (funcName) start = lines.findIndex((line) => line.includes(`(func $${funcName}`));
  if (start === -1) start = lines.findIndex((line) => line.includes("(func "));
  if (start === -1) return undefined;
  const snippet = lines
    .slice(start, Math.min(start + 8, lines.length))
    .map((line) => line.trim())
    .join(" ");
  return snippet.length > 220 ? `${snippet.slice(0, 217)}...` : snippet;
}

async function buildInvalidBinaryError(source, sourceMapUrl, result, target) {
  let detailErr;
  try {
    const imports = buildImports(result.imports, undefined, result.stringPool, {
      dynamicCode: TEST262_DYNAMIC_CODE_POLICY,
    });
    // (#4162) Same shared seam. This path exists to name WHY a binary is
    // invalid; without the provider a standalone module would report the
    // unresolved `js2wasm:runtime-eval` import as the reason and bury the
    // actual validation error.
    await instantiateTest262Module(result.binary, imports, {
      target,
      providerLabel: RUNTIME_EVAL_PROVIDER_LABEL,
    });
  } catch (err) {
    detailErr = err;
  }

  const parts = [];
  const offset = detailErr ? extractWasmByteOffset(detailErr) : undefined;
  const mapped = offset !== undefined && result.sourceMap ? lookupSourceMapOffset(result.sourceMap, offset) : undefined;
  const funcName = detailErr ? extractWasmFuncName(detailErr) : undefined;
  if (mapped) parts.push(`L${mapped.line}:${mapped.column}`);
  parts.push(`invalid Wasm binary (${detailErr?.message ?? "WebAssembly.validate failed"})`);
  if (funcName) parts.push(`[in ${funcName}()]`);
  if (offset !== undefined) parts.push(`[@+${offset}]`);

  try {
    const watResult = await compile(source, {
      // The bytes are known invalid here; this re-compile only wants the WAT.
      ...WORKER_SELF_VALIDATES,
      fileName: "test.ts",
      sourceMap: true,
      sourceMapUrl: sourceMapUrl || "test.wasm.map",
      emitWat: true,
      skipSemanticDiagnostics: true,
      target,
    });
    if (watResult.success && watResult.wat) {
      const snippet = extractWatFunctionSnippet(watResult.wat, funcName);
      if (snippet) parts.push(`[wat: ${snippet}]`);
    }
  } catch {}

  return parts.join(" ");
}

process.on("message", async (msg) => {
  let preparedRequest;
  try {
    preparedRequest = capturePreparedJobRequest(msg);
  } catch (error) {
    sendResult({ id: msg.id, status: "compile_error", compileMs: 0, error: error?.message ?? String(error) });
    return;
  }
  let preparedResult, preparedExecution;
  let preparedCompilationAttempted = false, preparedCompilationSucceeded = false;
  // A program without host imports cannot reach this process's built-ins, so the worker goes on without
  // repairing anything. One that calls the host may have changed them: its worker is replaced.
  // oracle-version-exempt: #9453 removes repairs that changed nothing; no scoring rule moves, and 166 files gave the
  // same status and error text before and after on both compiler paths.
  let hostRealmReason;
  const sendOwnedResult = (payload, recycle = hostRealmReason) => {
    if (!preparedRequest) return sendResult(payload, recycle);
    try {
      if (payload.preparedFrontendReport) {
        // Re-observe the same failed compiler product immediately before send.
        // This report never certifies a binary, instance or executed IR unit.
        const preparedFrontendReport = observePreparedFrontendJobResult(
          compilerBundle, preparedResult, preparedRequest, msg.source, msg.id, process.pid, msg,
        );
        return sendResult({ ...payload, preparedFrontendReport }, recycle);
      }
      const preparedExecutionReport = observePreparedExecutionJobResult(
        compilerBundle,
        preparedResult,
        preparedExecution,
        preparedRequest,
        msg.source,
        msg.id,
        process.pid,
      );
      return sendResult({ ...payload, preparedExecutionReport }, recycle);
    } catch (error) {
      return sendResult(
        {
          id: msg.id,
          status: "compile_error",
          compileMs: payload.compileMs ?? 0,
          compilerPathFailureKind: preparedCompilationAttempted
            ? (preparedCompilationSucceeded ? "execution-unavailable" : "compilation") : "transport",
          error: `${payload.error ? payload.error + "; " : ""}${error?.message ?? String(error)}`,
        },
        recycle,
      );
    }
  };
  // No legacy cache/provider path may be entered on behalf of a strict request.
  try {
    refusePreparedArtifactPaths(preparedRequest, msg.wasmPath, msg.metaPath);
    if (preparedRequest && (msg.temporal === true || msg.linkedHarness === true || msg.nativeHarness === true))
      throw new Error("PREPARED_TRANSPORT_INVALID: actual linked/Temporal/native-harness producer is unavailable");
    if (preparedRequest) {
      for (const capability of [
        "instantiatePreparedArtifact",
        "linearResult",
        "preparedRuntimeExecutionJobObservation",
        "requiredPreparedEmission",
        "requiredPreparedFrontendFailure",
        "requiredPreparedAbortBodies",
        "requiredPreparedAbortSites",
        "setPreparedValidation",
      ]) {
        if (typeof compilerBundle[capability] !== "function")
          throw new Error(`PREPARED_TRANSPORT_INVALID: compiler bundle lacks strict capability ${capability}`);
      }
      compilerBundle.setPreparedValidation(msg.preparedSelfChecks);
    }
  } catch (error) {
    sendResult({ id: msg.id, status: "compile_error", compileMs: 0,
      ...(preparedRequest ? { compilerPathFailureKind: "transport" } : {}),
      error: error?.message ?? String(error) });
    return;
  }
  const requestedCompilerPath = requireTest262CompilerPath(msg.compilerPath ?? process.env.TEST262_COMPILER_PATH);
  if (requestedCompilerPath === "ir" && !preparedRequest) {
    sendResult({ id: msg.id, status: "compile_error", compileMs: 0,
      compilerPathFailureKind: "transport", error: "PREPARED_TRANSPORT_INVALID: IR requires strict whole-program demand" });
    return;
  }
  currentNativeEvalBoundaryObservation = startNativeEvalBoundaryObservation(msg.source);
  currentLinkedFallback = false;
  currentLinkedFallbackReason = undefined;
  const { id, source, execute, isNegative, isRuntimeNegative, expectedErrorType, originalHarness, asyncTest } = msg;
  // (#7354 U0) On the Prepared lane a trap never counts as the expected throw.
  // oracle-version-exempt: the rule is gated on the Prepared request, which only
  // the TEST262_COMPILER_PATH=ir measurement lane sends; every baselined lane
  // keeps its verdicts (20-row standalone A/B identical; #7447 extends it).
  const prepared = preparedRequest !== undefined;
  const throwRule = { expectedErrorType, prepared };
  // (#3461) Fast native-harness oracle (host lane). When set, `source` is the
  // body-only `bindingShim + body` unit (the harness was NOT concatenated into
  // it); `harnessPrefix` is run natively in the per-test sandbox before
  // instantiation so the compiled body resolves `assert`, `verifyProperty`, etc.
  // through the `globalSandbox` bridge. Absent ⇒ the honest whole-assembly path,
  // byte-unchanged. Standalone target never sets this (the caller gates on host).
  const nativeHarness = originalHarness && msg.nativeHarness === true && typeof msg.harnessPrefix === "string";
  const harnessPrefix = nativeHarness ? msg.harnessPrefix : "";
  const target = compileTargetFromMessage(msg.target);
  const staticFixtureGraph = hasFixtureGraph(msg.fixtureFiles);
  const selfNamespaceGraph = hasValidatedSelfNamespaceGraph({
    selfModuleGraph: msg.selfModuleGraph,
    originalHarness,
    entryFile: msg.entryFile,
    fixtureFiles: msg.fixtureFiles,
    source,
  });
  // The new protocol field requests an empty entry graph; the source and
  // canonical key, rather than a caller-supplied boolean, prove admission.
  const entrySelfImportGraph = hasValidatedEntrySelfImportGraph({
    requiresEntrySelfImportGraph: msg.requiresEntrySelfImportGraph,
    originalHarness,
    entryFile: msg.entryFile,
    fixtureFiles: msg.fixtureFiles,
    source,
  });
  const fixtureGraph = staticFixtureGraph || selfNamespaceGraph || entrySelfImportGraph;
  const compileStart = performance.now();

  // #3492/#3509/#3494 — Dynamic fixture discovery is transport metadata, not
  // proof that a loader is needed during this test. A standalone import() of a
  // module outside the compiled graph settles as a rejected Promise at runtime
  // (#3494). A blanket graph guard false-failed syntax-valid tests whose arrow
  // was never invoked. No dynamic fixture is promoted to a static compileMulti
  // edge here.

  // (#5353) The parent computes the PATH-or-`features:` gate (it is the side
  // that knows both) and this worker double-checks the two conditions it owns:
  // the LANE (#5383 S3 — `test262TemporalLaneEnabled`, inside the getter), and
  // a provider that is actually available in this fork. A provider is at most
  // ONE per fork per target; `getWorkerTemporalProvider` memoises the null too,
  // so a fork without a matching pre-warm stamp asks once and then costs
  // nothing per row.
  let temporal = null;
  // (#6706) rows link only the regime-compiled provider (its own stamp); the
  // getter answers null — rows unlinked — without one.
  if (msg.temporal === true && originalHarness) {
    temporal = await getWorkerTemporalProvider(target);
  }

  // (#3451) Linked shadow lane. The parent owns the split (it is the side that
  // parsed the metadata) and sends the strict-neutral prefix beside the
  // body-only `source`; the worker owns the provider and the fallback. The
  // descriptor is MUTATED by `doCompile` to report a fallback, so the row can
  // be stamped honestly. Never for a fixture graph — that path has no provider
  // seam and stays honest, as the native-harness lane does.
  //
  // `source` stays the honest BODY UNIT (directive + body), so the fallback can
  // reconstruct `prefix + source` and get the honest assembly byte-for-byte.
  // The raw body and the strictness flag come separately because the prelude
  // must put `"use strict"` ahead of its own `import`: a directive that follows
  // an import is not a directive prologue, so reusing `source` here would run
  // every strict rerun SLOPPY while reporting it as strict.
  const linkedHarness =
    originalHarness &&
    msg.linkedHarness === true &&
    typeof msg.linkedHarnessPrefix === "string" &&
    typeof msg.linkedHarnessBody === "string"
      ? {
          harnessPrefix: msg.linkedHarnessPrefix,
          body: msg.linkedHarnessBody,
          strict: msg.linkedHarnessStrict === true,
          // (#6723 D3) The honest assembly of THIS variant. Absent (an older
          // parent) ⇒ the pre-#6723 `prefix + source` reconstruction.
          honestSource: typeof msg.linkedHarnessHonestSource === "string" ? msg.linkedHarnessHonestSource : undefined,
          fellBack: false,
          fallbackReason: undefined,
        }
      : null;

  let result;
  try {
    preparedCompilationAttempted = true;
    result = takeCompiledBeside(msg) ?? await doCompile(
      source,
      msg.sourceMapUrl,
      target,
      msg.inferModuleStrictArguments,
      originalHarness,
      msg.fixtureFiles,
      msg.entryFile,
      fixtureGraph,
      isNegative,
      msg.negativePhase,
      temporal,
      linkedHarness,
      msg.scriptGoal === true,
      preparedRequest && {
        ...preparedRequest,
        ...preparedJobOptions(msg, fixtureGraph),
        realmLibraries: REALM_LIBRARIES,
        besideLinear: msg.besideLinear === true,
      },
    );
    if (msg.besideLinear === true) compiledBeside = { id, result: compilerBundle.linearResult(result) };
    if (msg.keepsProgram === true) compiledBeside = { id: msg.compiledWith, result };
    preparedResult = result;
    preparedCompilationSucceeded = !compileResultHasErrors(result);
    if (linkedHarness?.fellBack) noteLinkedFallback(linkedHarness.fallbackReason);
  } catch (err) {
    if (linkedHarness?.fellBack) noteLinkedFallback(linkedHarness.fallbackReason);
    // Thrown exception may have poisoned the incremental compiler's internal
    // state.  Recreate immediately so subsequent compilations don't cascade-fail.
    try {
      incrementalCompiler?.dispose?.();
    } catch (_disposeError) {
      // A poisoned service may also reject disposal; replacement still gives
      // the next test a clean Language Service.
    }
    incrementalCompiler = null;
    createFreshCompiler();
    if (err instanceof WebAssembly.Exception) {
      // Poisoned String.prototype (or similar built-in) — Wasm throw escaped
      // from the TS compiler internals. Send fail (not compile_error) and
      // restart the fork so subsequent tests get a clean environment.
      sendOwnedResult(
        {
          id,
          status: "fail",
          error: "wasm exception during compile (poisoned built-in)",
          isException: true,
          compileMs: performance.now() - compileStart,
        },
        "wasm exception during compile (poisoned built-in)",
      );
      return;
    }
    const errMsg = err?.message ?? String(err);
    // A thrown compiler exception while linking a supplied fixture graph is an
    // infrastructure/compiler failure, never proof of Test262's requested
    // SyntaxError. In particular, do not turn an absent/malformed dependency
    // graph into a false resolution-negative pass.
    if (
      !preparedRequest &&
      execute &&
      isNegative &&
      !fixtureGraph &&
      negativeCompileErrorMatches(expectedErrorType, [], errMsg)
    ) {
      sendOwnedResult({
        id,
        status: "pass",
        compileMs: performance.now() - compileStart,
      });
      return;
    }
    sendOwnedResult(
      {
        id,
        status: "compile_error",
        error: errMsg,
        compileMs: performance.now() - compileStart,
      },
      poisonRecycleReason(errMsg),
    );
    return;
  }
  const compileMs = performance.now() - compileStart;
  const compileMetadata = buildResultMetadata(result, false);

  const hasErrors = compileResultHasErrors(result);

  // oracle-version-exempt: explicit IR was previously unavailable and has its own result namespace;
  // the added strict refusal cannot reclassify any existing legacy verdict.
  // A Prepared result is refused on the ordinary lane's predicate: a warning the compiler tolerates does not refuse it.
  if (preparedRequest && hasErrors) {
    const ownedFrontendFailure = compilerBundle.requiredPreparedFrontendFailure(result);
    if (execute && isNegative && !isRuntimeNegative && ownedFrontendFailure) {
      try {
        const preparedFrontendReport = observePreparedFrontendJobResult(
          compilerBundle, result, preparedRequest, source, id, process.pid, msg,
        );
        sendOwnedResult({
          id, status: "pass", compileMs,
          errorCodes: ownedFrontendFailure.diagnostics.filter((row) => row.code).map((row) => row.code),
          preparedFrontendReport,
        });
        return;
      } catch (error) {
        sendOwnedResult({
          id, status: "compile_error", compileMs,
          error: `${result.errors.map((row) => row.message).join("; ")}; ${error?.message ?? String(error)}`,
        });
        return;
      }
    }
    sendOwnedResult({
      id,
      status: "compile_error",
      compileMs,
      error: `${result.errors.map((row) => `L${row.line}:${row.column} ${row.message}`).join("; ") || "unsuccessful compiler result"}; no matching owned static SyntaxError negative verdict is available`,
    });
    return;
  }
  if (hasErrors) {
    const errMsg = result.errors
      .filter((e) => e.severity === "error")
      .map((e) => `L${e.line}:${e.column} ${e.message}`)
      .join("; ");
    const errorCodes = result.errors.filter((e) => e.severity === "error" && e.code).map((e) => e.code);
    const recycleReason = poisonRecycleReason(errMsg);

    // Write error to disk cache if paths provided
    if (msg.wasmPath && msg.metaPath) {
      try {
        writeFileSync(msg.wasmPath, new Uint8Array(0));
        writeFileSync(
          msg.metaPath,
          JSON.stringify({
            ok: false,
            error: errMsg || "unknown",
            errorCodes,
            compileMs,
            bundle_hash: BUNDLE_HASH,
          }),
        );
      } catch {}
    }

    if (recycleReason) {
      sendOwnedResult(
        {
          id,
          status: "compile_error",
          error: errMsg || "unknown",
          errorCodes,
          compileMs,
          ...compileMetadata,
        },
        recycleReason,
      );
      return;
    }

    // (#2912) Negative parse/early/resolution test, compile-FAILED arm.
    // Real error-type gate (was the dead `hasEarlyError ? "pass" : "pass"`):
    // score a conformance pass only when the raised compile error is consistent
    // with the test's expected `negative.type`. For the SyntaxError population
    // (all of test262's parse/early/resolution negatives) any compile-time
    // rejection is a static/syntax rejection => pass; a future wrong-type
    // negative rejected with an unrelated diagnostic now fails.
    if (execute && isNegative) {
      const missingFixtureDiagnostic =
        fixtureGraph &&
        (errorCodes.includes(2307) || errorCodes.includes(2792) || /cannot find module|module not found/i.test(errMsg));
      const expectedFixtureResolutionDiagnostic =
        !fixtureGraph ||
        msg.negativePhase !== "resolution" ||
        errorCodes.some((code) => FYI_NEGATIVE_FIXTURE_RESOLUTION_CODES.has(code));
      // oracle-version-exempt: only the external FYI executor supplies
      // negativePhase; published project-runner baseline messages and verdicts
      // are unchanged, so this fixes FYI assembly exposure with zero baseline
      // row reclassification.
      const matched =
        !missingFixtureDiagnostic &&
        expectedFixtureResolutionDiagnostic &&
        negativeCompileErrorMatches(expectedErrorType, errorCodes, errMsg);
      if (matched) {
        sendOwnedResult({ id, status: "pass", compileMs, errorCodes, ...compileMetadata });
      } else {
        sendOwnedResult({
          id,
          status: "compile_error",
          error: `expected ${expectedErrorType} but compiler rejected for an unrelated reason: ${errMsg || "unknown"}`,
          errorCodes,
          compileMs,
          ...compileMetadata,
        });
      }
    } else {
      sendOwnedResult({
        id,
        status: "compile_error",
        error: errMsg || "unknown",
        errorCodes,
        compileMs,
        ...compileMetadata,
      });
    }
    return;
  }

  // (#2912) Negative test that COMPILED (no severity-error) but emitted
  // warnings — e.g. an ES early error demoted to a warning (#2898). Route
  // through the same error-type gate: for the SyntaxError population any such
  // diagnostic is a static rejection => pass. (This warning arm is part of the
  // documented-lenient compile-SUCCEEDED fallback; strictly requiring a
  // severity-error diagnostic of the expected type is the #2912 follow-up.)
  // The Prepared lane certifies a compile-time negative only through its owned frontend failure (above), never a warning.
  if (!preparedRequest && execute && isNegative && result.errors.length > 0) {
    const warnCodes = result.errors.filter((e) => e.code).map((e) => e.code);
    const warnMsg = result.errors.map((e) => e.message).join("; ");
    const matched = negativeCompileErrorMatches(expectedErrorType, warnCodes, warnMsg);
    if (matched) {
      sendOwnedResult({ id, status: "pass", compileMs, errorCodes: warnCodes, ...compileMetadata });
      return;
    }
    // wrong-type warning — fall through to the compile/instantiate arms below
  }

  // Validate Wasm binary before proceeding
  if (!WebAssembly.validate(result.binary)) {
    // The legacy diagnostic helper recompiles through the direct frontend.
    // Strict requests retain the actual validation failure without entering it.
    const errMsg = preparedRequest
      ? "invalid prepared Wasm binary: WebAssembly.validate failed"
      : await buildInvalidBinaryError(source, msg.sourceMapUrl, result, target);
    if (msg.wasmPath && msg.metaPath) {
      try {
        writeFileSync(msg.wasmPath, new Uint8Array(0));
        writeFileSync(msg.metaPath, JSON.stringify({ ok: false, error: errMsg, compileMs, bundle_hash: BUNDLE_HASH }));
      } catch {}
    }
    sendOwnedResult({ id, status: "compile_error", error: errMsg, compileMs, ...compileMetadata });
    return;
  }

  // Compilation succeeded — write to disk cache
  if (msg.wasmPath && msg.metaPath) {
    try {
      writeFileSync(msg.wasmPath, result.binary);
      writeFileSync(
        msg.metaPath,
        JSON.stringify({
          ok: true,
          stringPool: result.stringPool,
          imports: result.imports,
          sourceMap: result.sourceMap || null,
          compileMs,
          bundle_hash: BUNDLE_HASH,
        }),
      );
    } catch {}
  }

  // Compile-only mode: done
  if (!execute) {
    sendOwnedResult({ id, status: "compiled", compileMs, ...compileMetadata });
    return;
  }

  // ── Execute ──────────────────────────────────────────────────────

  // (#2920) Negative parse/early/resolution test that COMPILED with NO
  // diagnostic — the STRICT compile-SUCCEEDED arm (the follow-up to #2912's
  // deliberately-lenient fallback). The compiler did not detect the expected
  // early error, so this is a conformance FAIL regardless of whether the
  // produced Wasm happens to instantiate or link. Previously an INCIDENTAL
  // instantiate/link failure was scored `pass` (~439 host-lane false passes,
  // the #2898 fragility — `await`/`yield` as a binding identifier, escaped
  // keywords, duplicate module exports, unresolved imports). No instantiate
  // attempt is needed: we already know we failed to reject the program at
  // compile time. Intentional verdict tightening (coordinated baseline
  // refresh, plan/issues/2920); identical across gc/standalone.
  if (isNegative) {
    const { status, error } = negativeCompileSucceededVerdict(expectedErrorType, undefined);
    sendOwnedResult({ id, status, error, compileMs, ...compileMetadata });
    return;
  }

  // Standalone verdicts must describe binaries that can actually run without
  // the JS harness. Do not satisfy leaked imports through buildImports and then
  // report the resulting execution as a pass.
  if (isHostFreeLane(target, preparedRequest) && compileMetadata.imports?.length > 0) {
    sendOwnedResult({
      id,
      status: "compile_error",
      error: `${target} target emitted host imports: ${compileMetadata.imports.join(", ")} (#2961)`,
      compileMs,
      ...compileMetadata,
    });
    return;
  }

  if (compileMetadata.imports?.length > 0) hostRealmReason = "the program had host imports";

  const execStart = performance.now();
  let instance;
  try {
    const harnessOutput = [];
    const appendHarnessOutput = (line) => {
      Reflect.defineProperty(harnessOutput, harnessOutput.length, {
        value: line,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    };
    const consoleProxy = {
      log: (...values) => appendHarnessOutput(values.map(String).join(" ")),
      error: (...values) => appendHarnessOutput(values.map(String).join(" ")),
      warn: (...values) => appendHarnessOutput(values.map(String).join(" ")),
    };
    // (#3461) Build the harness sandbox once. In fast native-harness mode, run
    // the harness prefix NATIVELY in it (the sandbox was contextified by
    // buildOriginalHarnessSandbox, so runInContext can execute directly against
    // it) — this populates `sandbox.assert`, `sandbox.Test262Error`,
    // `sandbox.verifyProperty`, … as the harness declares them. The compiled
    // body-only module then resolves those symbols through the `globalSandbox`
    // bridge + the binding shim, exactly as the honest whole-assembly path does
    // in-wasm. The verdict tail below is UNCHANGED — only WHERE the harness code
    // runs moved.
    let harnessSandbox;
    if (originalHarness) {
      harnessSandbox = buildOriginalHarnessSandbox(consoleProxy);
      if (nativeHarness && harnessPrefix.length > 0) {
        runInContext(harnessPrefix, harnessSandbox);
      }
    }
    const importObj = preparedRequest
      ? undefined
      : buildImports(
          result.imports,
          originalHarness ? { console: consoleProxy } : undefined,
          result.stringPool,
          originalHarness
            ? { globalSandbox: harnessSandbox, dynamicCode: TEST262_DYNAMIC_CODE_POLICY }
            : { dynamicCode: TEST262_DYNAMIC_CODE_POLICY },
        );
    currentLinkedPeers = [];
    currentAborts = {
      abortBodies: compilerBundle.requiredPreparedAbortBodies(result),
      abortSites: compilerBundle.requiredPreparedAbortSites(result),
    };
    try {
      // (#4162) The ONE shared instantiate seam. Standalone goes module-first
      // (import list inspectable → #2928 E6 provider attachment); the host lane
      // keeps the binary-form instantiate. A synchronous CompileError from the
      // module-first path lands in the same catch arm as the old binary-form
      // instantiate — classification is unchanged.
      if (preparedRequest) {
        preparedExecution = compilerBundle.instantiatePreparedArtifact(
          result,
          originalHarness ? { console: consoleProxy } : undefined,
          originalHarness
            ? { globalSandbox: harnessSandbox, dynamicCode: TEST262_DYNAMIC_CODE_POLICY }
            : { dynamicCode: TEST262_DYNAMIC_CODE_POLICY },
        );
        observePreparedExecutionJobResult(
          compilerBundle,
          result,
          preparedExecution,
          preparedRequest,
          source,
          id,
          process.pid,
        );
        instance = msg.asNative ? { exports: compilerBundle.runObserved(result.binary) } : preparedExecution.instance;
      } else
        instance = await instantiateTest262Module(result.binary, importObj, {
          target,
          providerLabel: RUNTIME_EVAL_PROVIDER_LABEL,
          // (#5353) Empty on every non-Temporal row, so the shared finaliser
          // takes its existing path byte-for-byte. `linkedRuntime` pins the
          // provider registration to THIS worker's runtime copy — the one
          // `buildImports` above came from; see the note in
          // scripts/test262-import-object.mjs.
          linkedModules: result.linkedModules ?? [],
          linkedRuntime: runtimeBundle,
          // (#6475/#6476) Build the PROVIDER's adapter with this row's host
          // context — the same two values the consumer's `buildImports` above
          // received. Without them the provider resolves ambient intrinsics
          // (so `assert.throws(TypeError, …)` sees a different constructor with
          // the same name) and prints to the real console (so the `$DONE`
          // completion marker never reaches `harnessOutput`).
          linkedHost: originalHarness
            ? { deps: { console: consoleProxy }, options: { globalSandbox: harnessSandbox } }
            : undefined,
        });
      currentLinkedPeers = preparedRequest ? [] : linkedPeerExports(target, result, importObj);
    } catch (err) {
      currentLinkedPeers = preparedRequest ? [] : linkedPeerExports(target, result, importObj);
      const execMs = performance.now() - execStart;
      // Real Wasm compile/link failures stay as compile_error. A throw from
      // the module's start function — which surfaces as WebAssembly.Exception
      // or a plain Error — is a runtime throw, not a compile failure.
      const isUnbuilt = err?.name === "NativeBuildError" || err?.name === "NativeUnsupportedError";
      if (isUnbuilt || err instanceof WebAssembly.CompileError || err instanceof WebAssembly.LinkError) {
        sendOwnedResult({
          id,
          status: "compile_error",
          error: err.message ?? String(err),
          instantiateError: true,
          compileMs,
          execMs,
          ...compileMetadata,
        });
        return;
      }

      const thrown = readWorkerThrown(err, null, currentNativeEvalBoundaryObservation?.reader("instantiate"));
      if (isRuntimeNegative && runtimeNegativeThrowAccepted(err, thrown, throwRule)) {
        sendOwnedResult({ id, status: "pass", compileMs, execMs, runtimeNegativePass: true, ...compileMetadata });
        return;
      }

      sendOwnedResult({
        id,
        status: "fail",
        error: thrown.text,
        isException: true,
        instantiateError: true,
        compileMs,
        execMs,
        ...compileMetadata,
      });
      return;
    }

    // Wire the branded instance for callback and host-bridge support.
    if (!preparedRequest) importObj.setInstance?.(instance);

    // (#3049 C1) Deferred top-level init (host lane): run the exported
    // `__module_init` now that `setInstance` has wired the runtime. A throw
    // here keeps the classification the same code had when it surfaced from
    // the `(start)` section during instantiate: runtime-negative → pass,
    // anything else → an honest runtime fail (never malformed-wasm
    // compile_error). Standalone/wasi modules don't export `__module_init`
    // (they keep `_start`), so this is a no-op for them.
    // oracle-version-exempt: this arm re-hosts the EXISTING instantiate-throw
    // classification (runtime-negative → pass, else fail+isException) at the
    // explicit __module_init call site under deferTopLevelInit (#3123); the
    // scoring RULE is byte-identical to the pre-defer catch below, so no
    // existing row is re-scored by policy — row flips come only from the
    // compiler changes, which the ordinary baseline diff scores normally.
    const moduleInit = instance.exports.__module_init;
    if (typeof moduleInit === "function") {
      try {
        moduleInit();
      } catch (initErr) {
        const execMs = performance.now() - execStart;
        const thrown = readWorkerThrown(
          initErr,
          instance,
          currentNativeEvalBoundaryObservation?.reader("deferred-module-init"),
        );
        if (isRuntimeNegative && runtimeNegativeThrowAccepted(initErr, thrown, throwRule)) {
          sendOwnedResult({
            id,
            status: "pass",
            compileMs,
            execMs,
            runtimeNegativePass: true,
            ...buildResultMetadata(result, true),
          });
          return;
        }
        sendOwnedResult({
          id,
          status: "fail",
          error: thrown.text,
          isException: true,
          compileMs,
          execMs,
          ...buildResultMetadata(result, true),
        });
        return;
      }
    }

    if (originalHarness) {
      if (isRuntimeNegative) {
        sendOwnedResult({
          id,
          status: "fail",
          error: `expected runtime ${expectedErrorType || "error"} but succeeded`,
          runtimeNegativeNoThrow: true,
          compileMs,
          execMs: performance.now() - execStart,
          ...buildResultMetadata(result, true),
        });
        return;
      }

      if (asyncTest) {
        // (#3469) Host-free (standalone) async: the .then/await continuations are
        // on the in-module microtask ring and console.log has no host sink. Drain
        // the ring so they run, then mirror the native stdout sink into
        // `harnessOutput` so the marker poll below observes the completion marker.
        // No-op on the js-host lane (no such intrinsics; `consoleProxy` feeds
        // `harnessOutput` directly). (#6685) Keyed on the module's exports, never
        // on the target name: a native-regime module in a JS environment drains
        // its in-module microtask ring here but prints through the console
        // capability (no `__stdout_*` exports), which `consoleProxy` observes.
        const standaloneDrainError = drainAndCaptureNativeStdout(instance?.exports, currentLinkedPeers, appendHarnessOutput);
        const deadline = Date.now() + 1_000;
        const findMarker = (prefix) => {
          for (let i = 0; i < harnessOutput.length; i++) {
            if (harnessOutput[i]?.includes(prefix)) return harnessOutput[i];
          }
          return undefined;
        };
        while (
          Date.now() < deadline &&
          !findMarker("Test262:AsyncTestComplete") &&
          !findMarker("Test262:AsyncTestFailure")
        ) {
          await new Promise((resolveTurn) => setTimeout(resolveTurn, 10));
        }
        const failure = findMarker("Test262:AsyncTestFailure");
        const asyncVerdict = asyncRowVerdict({
          failureMarker: failure,
          completed: findMarker("Test262:AsyncTestComplete") !== undefined,
          drainError: standaloneDrainError,
          prepared,
        });
        if (asyncVerdict !== "pass") {
          // (#3469) If the host-free drain itself threw (an async continuation
          // that escaped uncaught), surface that error — it is the test's real
          // async outcome — rather than the generic "not observed", so it
          // re-buckets as an honest failure.
          const drainText = () =>
            extractWasmExceptionMessage(standaloneDrainError, instance, currentNativeEvalBoundaryObservation?.reader("async-drain"));
          const error =
            asyncVerdict === "failure-marker"
              ? failure
              : asyncVerdict === "threw-after-completion"
                ? `async continuation threw after completion: ${drainText()}`
                : standaloneDrainError != null
                  ? `async continuation threw before completion: ${drainText()}`
                  : "async completion marker not observed";
          sendOwnedResult({
            id,
            status: "fail",
            error,
            compileMs,
            execMs: performance.now() - execStart,
            ...buildResultMetadata(result, true),
          });
          return;
        }
      }

      sendOwnedResult({
        id,
        status: "pass",
        ret: 1,
        compileMs,
        execMs: performance.now() - execStart,
        ...buildResultMetadata(result, true),
      });
      return;
    }

    const testFn = instance.exports.test;
    if (typeof testFn !== "function") {
      sendOwnedResult({
        id,
        status: "compile_error",
        error: "no test export",
        compileMs,
        execMs: performance.now() - execStart,
        ...compileMetadata,
      });
      return;
    }

    // Run the test
    try {
      let ret = testFn();

      // (#3227 S4) Async post-drain verdict re-read — CI-worker parity with
      // `runTest262File` (S1, PR #3161). The JS-host lane schedules
      // `.then`/await continuations on the HOST microtask queue, which cannot
      // drain while `test()` is still on the Wasm→JS stack — so an async
      // test's sync `1`/`-262` was read BEFORE its assertion-bearing
      // callbacks ran. S1 added the fix to the local runner only; THIS worker
      // (the path every sharded-CI baseline row goes through) kept the
      // premature sync verdict, which is why the S1 corpus flips "nearly
      // cancelled" and 1,679 rows stayed vacuous. For async-flagged tests the
      // wrapper exports `__result()` (same verdict logic as the `test()`
      // epilogue): yield to the event loop (two setImmediate rounds — the
      // whole microtask queue plus one macrotask hop), then re-read. Sync
      // assert failures (ret >= 2, `__fail` is sticky/first-wins) and
      // runtime-negative tests keep their sync semantics.
      const resultFn = instance.exports.__result;
      if (!isRuntimeNegative && typeof resultFn === "function" && (ret === 1 || ret === -262)) {
        // A post-return continuation can THROW (a wasm trap or a Test262Error
        // escaping a .then reaction) — inside the drain window that surfaces
        // as an uncaughtException/unhandledRejection. Capture it and score
        // THIS test failed (the throw IS the test's async outcome; the
        // module-level unhandledRejection suppressor above would otherwise
        // swallow it into a silent vacuous/pass).
        let deferredError = null;
        const onDeferred = (err) => {
          if (deferredError == null) deferredError = err;
        };
        process.on("uncaughtException", onDeferred);
        process.on("unhandledRejection", onDeferred);
        try {
          await new Promise((r) => setImmediate(r));
          await new Promise((r) => setImmediate(r));
        } finally {
          process.off("uncaughtException", onDeferred);
          process.off("unhandledRejection", onDeferred);
        }
        if (deferredError != null) {
          const msg =
            deferredError?.message != null
              ? `${deferredError.constructor?.name ?? "Error"}: ${String(deferredError.message)}`
              : String(deferredError);
          sendOwnedResult({
            id,
            status: "fail",
            error: `${msg.slice(0, 600)} | async continuation threw after test() returned (#3227)`,
            ret,
            compileMs,
            execMs: performance.now() - execStart,
            ...buildResultMetadata(result, true),
          });
          return;
        }
        try {
          ret = resultFn();
        } catch {
          // The re-read itself trapped — keep the sync verdict rather than
          // crediting/blaming the re-read.
        }
      }
      const execMs = performance.now() - execStart;

      // Rows that reach `test()` never run the original harness: any
      // runtime-negative row that returns here did not throw.
      if (isRuntimeNegative) {
        sendOwnedResult({
          id,
          status: "fail",
          error: "expected runtime error but succeeded",
          ret,
          compileMs,
          execMs,
          runtimeNegativeNoThrow: true,
          ...buildResultMetadata(result, true),
        });
      } else if (ret === -262) {
        // (#2939/#2940) Vacuity correction — the harness-wrapper callback never
        // executed (invoked wrapper + zero counted asserts). Scored `fail` with
        // a `vacuous` marker so host_free_pass / the standalone floor exclude it
        // and the report can tally the integrity correction separately.
        sendOwnedResult({
          id,
          status: "fail",
          vacuous: true,
          error: "vacuous: harness-wrapper callback never executed (#2940) — no assertion ran",
          ret,
          compileMs,
          execMs,
          ...buildResultMetadata(result, true),
        });
      } else {
        sendOwnedResult({
          id,
          status: ret === 1 ? "pass" : "fail",
          ret,
          compileMs,
          execMs,
          ...buildResultMetadata(result, true),
        });
      }
      return;
    } catch (execErr) {
      const execMs = performance.now() - execStart;
      const thrown = readWorkerThrown(execErr, instance, currentNativeEvalBoundaryObservation?.reader("exported-test"));
      // (#7459) The same rule as the original-harness arms: only the expected kind passes.
      if (isRuntimeNegative && runtimeNegativeThrowAccepted(execErr, thrown, throwRule)) {
        sendOwnedResult({
          id,
          status: "pass",
          compileMs,
          execMs,
          runtimeNegativePass: true,
          ...buildResultMetadata(result, true),
        });
        return;
      }

      let errInfo = thrown.text;

      // Annotate with source location via source map
      const byteOffset = extractWasmByteOffset(execErr);
      const mapped =
        byteOffset !== undefined && result.sourceMap ? lookupSourceMapOffset(result.sourceMap, byteOffset) : undefined;
      if (mapped) {
        errInfo = `L${mapped.line}:${mapped.column} ${errInfo}`;
      }

      sendOwnedResult({
        id,
        status: "fail",
        error: errInfo,
        isException: true,
        compileMs,
        execMs,
        ...buildResultMetadata(result, true),
      });
      return;
    }
  } catch (outerErr) {
    // #1221: A WebAssembly.Exception that escapes the inner try (e.g. thrown
    // by a microtask resumed at an `await` boundary) is a runtime throw, not a
    // compile failure. Route it through extractWasmExceptionMessage so the
    // error text is meaningful instead of "[object WebAssembly.Exception]"
    // and emit status:"fail" so the dashboard groups it with real runtime
    // failures. The inner instantiate catch already handles the common case
    // (#1155) — this closes the remaining outer-catch leak that produced up
    // to ~1,176 misclassified rows in the test262 baseline.
    if (outerErr instanceof WebAssembly.Exception) {
      sendOwnedResult({
        id,
        status: "fail",
        error: extractWasmExceptionMessage(
          outerErr,
          instance ?? null,
          currentNativeEvalBoundaryObservation?.reader("outer-wasm"),
        ),
        isException: true,
        compileMs,
        execMs: performance.now() - execStart,
        ...compileMetadata,
      });
    } else {
      sendOwnedResult({
        id,
        status: "compile_error",
        error: outerErr.message ?? String(outerErr),
        compileMs,
        execMs: performance.now() - execStart,
        ...compileMetadata,
      });
    }
    return;
  }
});

/**
 * (#3451) Did THIS row's linked compile fall back to the honest assembly?
 *
 * Stamped in the one result funnel rather than at each `sendResult` call site:
 * a row can exit through a dozen of them (compile error, poison retry, negative
 * match, vacuity correction), and a fallback that is reported on only some of
 * them is worse than none — the run would under-count its own degradation and
 * over-state the linked lane's parity.
 */
let currentLinkedFallback = false;
// (#6486) The REASON travels with the row, not just the fork log. The parity
// report histograms it: a linked lane whose misses are all one link-shape bug
// is a different finding from one whose misses are spread, and a per-fork
// stderr line cannot be joined back to the rows it degraded.
let currentLinkedFallbackReason;
const linkedFallbackReasonsSeen = new Set();

/** Mark the row, and log each distinct reason ONCE per fork. */
function noteLinkedFallback(reason) {
  currentLinkedFallback = true;
  currentLinkedFallbackReason = reason ?? "unknown";
  const key = reason ?? "unknown";
  if (linkedFallbackReasonsSeen.has(key)) return;
  linkedFallbackReasonsSeen.add(key);
  // Per-reason, not per-row: a handful of link-shape cases are expected, and a
  // per-row log would bury them. Silence is not an option — an unreported
  // fallback is a row the linked lane did not actually measure.
  console.error(`[test262-worker] linked-harness fallback: ${key}`);
}

function sendResult(payload, recycleReason) {
  const observation = currentNativeEvalBoundaryObservation?.snapshot();
  currentNativeEvalBoundaryObservation = null;
  if (observation) payload = { ...payload, [NATIVE_EVAL_OBSERVATION_FIELD]: observation };
  if (currentLinkedFallback && payload && typeof payload === "object")
    payload = { ...payload, linkedFallback: true, linkedFallbackReason: currentLinkedFallbackReason };
  process.send(recycleReason ? { ...payload, recycle: true, recycleReason } : payload);
}

process.send({ type: "ready", pid: process.pid });
