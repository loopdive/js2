// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * One test262 row: compile an assembled test, run it, give the verdict. The fork worker (./test262-worker.mjs) and the
 * in-process runner (tests/test262-runner.ts) both ask here, so a row has one verdict whichever of them runs it.
 *
 * oracle-version-exempt: (#8896) the removed compiler's verdict arms went; the rows of the IR path score as before.
 */
import { drainAndCaptureNativeStdout } from "./test262-native-drain.mjs";
import { negativeCompileSucceededVerdict } from "./negative-verdict.mjs";
import { poisonRecycleReason } from "./test262-poison-error.mjs";
import {
  compileResultHasErrors,
  observePreparedExecutionJobResult,
  observePreparedFrontendJobResult,
  preparedJobOptions,
} from "./test262-prepared-request.mjs";
import { asyncRowVerdict, runtimeNegativeThrowAccepted } from "./test262-runtime-verdict.mjs";
import { hasPinnedEntryValueSelfImport, hasPinnedNamespaceSelfModuleImport } from "./test262-fixture-graph.mjs";
import { readThrownValue } from "./lib/wasm-exn-render.mjs";

/**
 * (#4035, #7453) The runner reads a thrown payload and the native print sink of every module it runs, so it asks for the
 * exports that a deployed module leaves out.
 */
const HARNESS_INSPECTION = { hostBridge: "always", exceptionKindExport: true };

const ASYNC_COMPLETION_MS = 1_000;

function summarizeImports(imports = []) {
  const names = imports.flatMap((desc) => {
    const name = desc?.name ?? desc?.field ?? desc?.fieldName ?? desc?.importName;
    return name ? [`${desc.module ?? desc.moduleName ?? desc.module_name ?? "env"}::${name}`] : [];
  });
  return [...new Set(names)].sort();
}

function classifyHostImportLeak(importNames) {
  if (importNames.length === 0) return undefined;
  const joined = importNames.join(" ");
  if (
    /__extern_|__object_|__defineProperty|__get_builtin|__new_plain_object|__register_|__proto_method_call/.test(joined)
  )
    return "dynamic_object_property";
  if (/__iterator|__array_from_iter|__gen_|generator|async_iterator/.test(joined)) return "iterator_protocol";
  if (/RegExp_|regexp/i.test(joined)) return "regexp";
  if (/JSON_/i.test(joined)) return "json";
  if (/__extern_eval|__dynamic_import|Function_new/.test(joined)) return "dynamic_code";
  if (/wasm:js-string/.test(joined)) return "js_string";
  if (/wasi_snapshot_preview1/.test(joined)) return "wasi";
  return "host_import";
}

function resultMetadata(compiler, result, reachedTest) {
  const imports = summarizeImports(result.imports);
  const hostImportLeakClass = classifyHostImportLeak(imports);
  // (#7354 U) The functions whose body is the run-time abort, on every row of a compiled program.
  const abortBodies = compiler.requiredPreparedAbortBodies(result);
  return {
    ...(imports.length > 0 ? { imports } : {}),
    ...(hostImportLeakClass ? { hostImportLeakClass } : {}),
    ...(abortBodies?.length ? { abortBodies } : {}),
    reachedTest,
  };
}

const isFileRecord = (files) => files !== null && typeof files === "object" && !Array.isArray(files);

/**
 * Whether the row is compiled as a module graph. A self-import has no fixture to show for it: the source and the
 * canonical name prove it, never the caller's flag alone.
 */
function isModuleGraph({ fixtureFiles, entryFile, source, selfModuleGraph, requiresEntrySelfImportGraph }) {
  if (!isFileRecord(fixtureFiles)) return false;
  if (Object.keys(fixtureFiles).length > 0) return true;
  return (
    (selfModuleGraph === true && hasPinnedNamespaceSelfModuleImport(entryFile, source)) ||
    (requiresEntrySelfImportGraph === true && hasPinnedEntryValueSelfImport(entryFile, source))
  );
}

function compileRow(compiler, job, request, realmLibraries) {
  const moduleGraph = isModuleGraph(job);
  const resolutionNegative = job.negativePhase === "resolution";
  const options = {
    ...HARNESS_INSPECTION,
    allowJs: true,
    emitWat: false,
    sourceMap: false,
    skipSemanticDiagnostics: true,
    inferModuleStrictArguments: job.inferModuleStrictArguments,
    scriptGoal: job.scriptGoal === true,
    // (#2860 F3) A top-level throw needs a live instance to be read, so the row calls `__module_init` itself.
    ...(request.target === "wasi" ? {} : { deferTopLevelInit: true }),
    ...request,
    ...preparedJobOptions(job, moduleGraph),
    realmLibraries,
    besideLinear: job.besideLinear === true,
  };
  if (!moduleGraph) return compiler.compile(job.source, { fileName: "test.js", ...options });
  const { entryFile, fixtureFiles } = job;
  if (typeof entryFile !== "string" || entryFile.length === 0)
    throw new Error("fixture graph requires an original-harness entryFile");
  if (Object.hasOwn(fixtureFiles, entryFile)) throw new Error(`fixture graph collides with entry file: ${entryFile}`);
  return compiler.compileMulti({ ...fixtureFiles, [entryFile]: job.source }, entryFile, {
    ...options,
    // #3506: a parse or early negative needs the grammar and early-error rejection, a resolution negative the
    // diagnostics of the linked program (a fixture's missing export).
    strictJsSyntax: job.isNegative,
    enforceJsEarlyErrors: job.isNegative && !resolutionNegative,
    skipSemanticDiagnostics: !resolutionNegative,
  });
}

/** What the program prints, line by line. */
function printedLines() {
  const lines = [];
  const print = (...values) => lines.push(values.map(String).join(" "));
  return {
    append: (line) => lines.push(line),
    console: { log: print, error: print, warn: print },
    find: (prefix) => lines.find((line) => line.includes(prefix)),
  };
}

/** The verdict of an async row whose module body has run: undefined for a pass, else the row's error text. */
async function asyncError(exports, printed, readText) {
  // (#3469) The continuations wait in the module's own microtask ring, and what they print in its own sink.
  const drainError = drainAndCaptureNativeStdout(exports, printed.append);
  const failed = () => printed.find("Test262:AsyncTestFailure");
  const completed = () => printed.find("Test262:AsyncTestComplete") !== undefined;
  const deadline = Date.now() + ASYNC_COMPLETION_MS;
  while (Date.now() < deadline && !completed() && !failed())
    await new Promise((resolveTurn) => setTimeout(resolveTurn, 10));
  const verdict = asyncRowVerdict({ failureMarker: failed(), completed: completed(), drainError });
  if (verdict === "pass") return undefined;
  if (verdict === "failure-marker") return failed();
  if (verdict === "threw-after-completion") return `async continuation threw after completion: ${readText(drainError)}`;
  return drainError == null
    ? "async completion marker not observed"
    : `async continuation threw before completion: ${readText(drainError)}`;
}

/** Instantiate and run a compiled row; `own` receives the execution, which the report is made from. */
async function executeRow(compiler, job, result, own) {
  const printed = printedLines();
  const aborts = {
    abortBodies: compiler.requiredPreparedAbortBodies(result),
    abortSites: compiler.requiredPreparedAbortSites(result),
  };
  const read = (error, instance) => readThrownValue(error, { instance, ...aborts });
  const threw = (error, instance, extra) => {
    const thrown = read(error, instance);
    return job.isRuntimeNegative && runtimeNegativeThrowAccepted(error, thrown, job.expectedErrorType)
      ? { status: "pass", runtimeNegativePass: true }
      : { status: "fail", error: thrown.text, isException: true, ...extra };
  };

  let instance;
  try {
    const execution = compiler.instantiatePreparedArtifact(result, { console: printed.console });
    own(execution);
    instance = job.asNative ? { exports: compiler.runObserved(result.binary) } : execution.instance;
  } catch (error) {
    // A module that the engine or clang rejects is the compiler's fault. A throw of the start function is a run-time throw.
    const isUnbuilt = error?.name === "NativeBuildError" || error?.name === "NativeUnsupportedError";
    if (isUnbuilt || error instanceof WebAssembly.CompileError || error instanceof WebAssembly.LinkError)
      return { status: "compile_error", error: error.message, instantiateError: true, reachedTest: false };
    return { ...threw(error, null, { instantiateError: true }), reachedTest: false };
  }

  try {
    instance.exports.__module_init?.();
  } catch (error) {
    return { ...threw(error, instance), reachedTest: true };
  }
  if (job.isRuntimeNegative)
    return {
      status: "fail",
      error: `expected runtime ${job.expectedErrorType || "error"} but succeeded`,
      runtimeNegativeNoThrow: true,
      reachedTest: true,
    };
  const error = job.asyncTest
    ? await asyncError(instance.exports, printed, (thrown) => read(thrown, instance).text)
    : undefined;
  return error === undefined
    ? { status: "pass", ret: 1, reachedTest: true }
    : { status: "fail", error, reachedTest: true };
}

/**
 * @param {typeof import("./compiler-bundle.mjs")} compiler the namespace that compiles, with its own reporters
 * @param {object} job the row, as `CompilerPool.runTest` sends it
 * @param {{ request: object, realmLibraries: readonly object[], workerPid: number, compiled?: object, keepProgram?: (id: number, result: object | undefined) => void }} context
 *   (#9668) `compiled`: the program, where the row before compiled it; `keepProgram` gets the one for the row behind, by the id
 *   of the row that compiled it: a `besideLinear` row's for linear memory, and (#9904) a `keepsProgram` row's own
 * @returns {Promise<object>} the row's payload; `recycleReason` asks for a new worker
 */
export async function runTest262Row(compiler, job, context) {
  const { id, source } = job;
  const { request, realmLibraries, workerPid } = context;
  const compileStart = performance.now();
  let result, execution, compileMs;
  let compiled = false;
  let recycleReason;

  /** Every verdict carries the compiler's own report about this very program; without one the row is no measurement. */
  const owned = (payload) => {
    const row = { id, compileMs, ...payload };
    const recycle = recycleReason ? { recycle: true, recycleReason } : {};
    if (row.preparedFrontendReport) return { ...row, ...recycle };
    try {
      const preparedExecutionReport = observePreparedExecutionJobResult(
        compiler,
        result,
        execution,
        request,
        source,
        id,
        workerPid,
      );
      return { ...row, preparedExecutionReport, ...recycle };
    } catch (error) {
      return {
        id,
        status: "compile_error",
        compileMs,
        compilerPathFailureKind: compiled ? "execution-unavailable" : "compilation",
        error: `${row.error ? `${row.error}; ` : ""}${error?.message ?? String(error)}`,
        ...recycle,
      };
    }
  };

  try {
    result = context.compiled ?? (await compileRow(compiler, job, request, realmLibraries));
    if (job.besideLinear) context.keepProgram(id, compiler.linearResult(result));
    if (job.keepsProgram) context.keepProgram(job.compiledWith, result);
  } catch (error) {
    compileMs = performance.now() - compileStart;
    if (error instanceof WebAssembly.Exception) {
      recycleReason = "wasm exception during compile (poisoned built-in)";
      return owned({ status: "fail", error: recycleReason, isException: true });
    }
    const message = error?.message ?? String(error);
    recycleReason = poisonRecycleReason(message);
    return owned({ status: "compile_error", error: message });
  }
  compileMs = performance.now() - compileStart;
  compiled = !compileResultHasErrors(result);

  if (!compiled) {
    const failure = compiler.requiredPreparedFrontendFailure(result);
    if (!job.isNegative || job.isRuntimeNegative || !failure) {
      const messages = result.errors.map((row) => `L${row.line}:${row.column} ${row.message}`).join("; ");
      return owned({
        status: "compile_error",
        error: `${messages || "unsuccessful compiler result"}; no matching owned static SyntaxError negative verdict is available`,
      });
    }
    try {
      const preparedFrontendReport = observePreparedFrontendJobResult(
        compiler,
        result,
        request,
        source,
        id,
        workerPid,
        job,
      );
      const errorCodes = failure.diagnostics.filter((row) => row.code).map((row) => row.code);
      return owned({ status: "pass", errorCodes, preparedFrontendReport });
    } catch (error) {
      const messages = result.errors.map((row) => row.message).join("; ");
      return owned({ status: "compile_error", error: `${messages}; ${error?.message ?? String(error)}` });
    }
  }

  const metadata = resultMetadata(compiler, result, false);
  if (!WebAssembly.validate(result.binary))
    return owned({
      status: "compile_error",
      error: "invalid prepared Wasm binary: WebAssembly.validate failed",
      ...metadata,
    });
  // (#2920) The compiler did not reject the program, so the early error is missing, whatever the module does.
  if (job.isNegative) return owned({ ...negativeCompileSucceededVerdict(job.expectedErrorType), ...metadata });
  if (metadata.imports) {
    if (request.target !== "wasi")
      return owned({
        status: "compile_error",
        error: `${request.target} target emitted host imports: ${metadata.imports.join(", ")} (#2961)`,
        ...metadata,
      });
    // Such a program reaches this process's built-ins and may have changed them (#9453).
    recycleReason = "the program had host imports";
  }

  const execStart = performance.now();
  try {
    const verdict = await executeRow(compiler, job, result, (made) => {
      execution = made;
      observePreparedExecutionJobResult(compiler, result, execution, request, source, id, workerPid);
    });
    return owned({ ...metadata, ...verdict, execMs: performance.now() - execStart });
  } catch (error) {
    return owned({
      status: "compile_error",
      error: error?.message ?? String(error),
      execMs: performance.now() - execStart,
      ...metadata,
    });
  }
}
