// Entry point for the compiler bundle — re-exports everything the playground needs.
// Used by `build:compiler-bundle` to produce scripts/compiler-bundle.mjs.
export * from "../src/index.ts";
export { optimizeBinaryAsync } from "../src/optimize.ts";
export { moduleExceptionToHost } from "../src/runtime.ts";
export { printConsoleOutput } from "../src/runtime/console-output.ts";
export { withPythonModules } from "../src/compiler/python-modules.ts";

// (#5353) The compile-once `Temporal` provider (#4628/#5248). The SHARDED
// test262 lane (`scripts/test262-worker.mjs`) runs against this bundle with no
// TypeScript loader, so a `src/` import there is impossible: the only way that
// lane can link the provider is for the bundle to publish it.
//
// The worker namespace-imports the bundle and feature-DETECTS these names, so a
// bundle built from an older entry (or straight from `src/index.ts`, which some
// helper scripts still do) degrades to the unlinked lane rather than failing to
// load.
export {
  buildTemporalProvider,
  compileWithTemporalGlobal,
  temporalProviderCacheKey,
  TEMPORAL_PRELUDE_LINES,
} from "../src/temporal-provider.ts";
export type { TemporalProvider } from "../src/temporal-provider.ts";

// (#3451 slice 3) The compile-once Test262 HARNESS provider. Same reason as
// the Temporal exports above: `scripts/test262-worker.mjs` runs against this
// bundle with no TypeScript loader, so the linked-harness shadow lane can only
// reach these through the bundle. The worker feature-DETECTS them, so an older
// bundle degrades to the honest lane rather than failing to load.
export {
  buildHarnessProvider,
  compileHarnessLinkedBody,
  harnessBindingPrelude,
  harnessProviderCacheKey,
  harnessTopLevelNames,
  referencedHarnessNames,
  HARNESS_PACKAGE_NAME,
  HARNESS_STUB_KEY,
} from "../src/test262-harness-provider.ts";
export type { HarnessProvider } from "../src/test262-harness-provider.ts";

// Explicit Test262 whole-program requests use the genuine prepared transaction.
// Omitted requests retain the existing compiler entry behavior.
export {
  compile,
  compileMulti,
  createIncrementalCompiler,
  requiredPreparedEmission,
  requiredPreparedFinalArtifactObservation,
  requiredPreparedFailure,
  requiredPreparedFrontendFailure,
  requiredPreparedAbortBodies,
  requiredPreparedAbortSites,
  linearResult,
} from "../src/test262/test262-prepared-entry.ts";
// (#9904) The worker runs the program for linear memory as a native program too.
export { runObserved } from "../src/native/observed-program.ts";
// (#10056) The Acorn benchmark has a native lane.
export { buildNativeBenchmark, NATIVE_COMPILE, runNativeBenchmark } from "../src/benchmarks/native-program.ts";
export {
  instantiatePreparedArtifact,
  preparedRuntimeExecutionJobObservation,
  preparedRuntimeExecutionObservation,
} from "../src/test262/test262-prepared-runtime.ts";

// (#8759) The pre-warm step compiles a realm library, and the worker reads it.
export { compileRealmLibrary } from "../src/test262/compile-realm-library.ts";
export { decodeLibrary } from "../src/compiler/program-library.ts";
export { wholeIntlLibraryText } from "../src/compiler/intl-library.ts";
export { TEMPORAL_LIBRARY } from "../src/compiler/temporal-library.ts";

// (#8657) The worker turns the Prepared self-checks on for a fixed sample of the Test262 files.
export { setPreparedValidation } from "../src/shared/contracts/prepared-validation.ts";

// (#8054) The one benchmark compile step: the node-only benchmark generators reach the Prepared path through it.
export {
  compilePreparedBenchmark,
  PREPARED_COMPILER_PATH,
  stripTypes,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.ts";
