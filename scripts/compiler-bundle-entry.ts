// Entry point for the compiler bundle — re-exports everything the playground needs.
// Used by `build:compiler-bundle` to produce scripts/compiler-bundle.mjs.
export * from "../src/index.ts";
export { optimizeBinaryAsync, requestedOptimization } from "../src/optimize.ts";
export { moduleExceptionToHost } from "../src/runtime.ts";
export { printConsoleOutput } from "../src/runtime/console-output.ts";
export { moduleIn, withPythonModules } from "../src/compiler/python-modules.ts";
export { compilingSession, warmUp } from "../src/compiler/python-session.ts";

// The test262 worker and the benchmark generators name the strict whole-program request, and get the reporters of that
// same compile. These shadow the package's own `compile` and `compileMulti`.
export {
  compile,
  compileMulti,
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
export { textDriver, textModule } from "../src/benchmarks/text-input.ts";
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
  LINEAR_COMPILE,
  PREPARED_COMPILER_PATH,
  stripTypes,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.ts";
