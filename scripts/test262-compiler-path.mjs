import { frontendPhaseMatches, unitsMatchBinary } from "./test262-prepared-request.mjs";

/**
 * The compiler a test262 run or report names. There is one, `ir`; reports made before #8896 may name the removed one,
 * and only `summarizeTest262CompilerPaths` still reads those.
 */
export function requireTest262CompilerPath(raw) {
  if (raw === undefined || raw === "" || raw === "ir") return "ir";
  if (raw === "legacy") throw new Error("The old AST-to-Wasm compiler is gone (#8896); the only compiler path is ir");
  throw new Error(`Invalid compiler path: ${raw}; expected ir`);
}

/** What a row says before the worker has proven which compiler made it. */
export const TEST262_REQUESTED_COMPILER = Object.freeze({
  compilerPath: "ir",
  requestedCompilerPath: "ir",
  compilerPathVerified: false,
  executionCompilerPath: "unknown",
  configuredCompilerPath: "ir",
});

/** Serialized reports describe producer observations; this function cannot issue runtime ownership. */
export function summarizeTest262CompilerPaths(records, requested) {
  if (requested !== undefined) requireTest262CompilerPath(requested);
  const paths = new Set(),
    configurations = new Set();
  let attemptedCases = 0,
    skippedCases = 0,
    compileErrorCases = 0,
    compileTimeoutCases = 0,
    verifiedExecutionCases = 0,
    verifiedFrontendCases = 0;
  let infrastructure = false;
  for (const record of records) {
    const path = record.compilerPath ?? "unknown";
    const execution = record.executionCompilerPath ?? "unknown";
    if (!["legacy", "ir", "unknown"].includes(path)) throw new Error(`Invalid result compilerPath: ${path}`);
    if (!["legacy", "hybrid", "ir", "unknown"].includes(execution))
      throw new Error(`Invalid executionCompilerPath: ${execution}`);
    if (requested !== undefined && path !== "unknown" && path !== requested)
      throw new Error("Compiler path request contradicts result rows");
    const verified = record.compilerPathVerified === true;
    if (verified || execution === "ir") {
      const proof = record.preparedExecutionReport;
      if (
        path !== "ir" ||
        execution !== "ir" ||
        !verified ||
        !proof ||
        proof.schema !== "test262-prepared-execution-report-v1" ||
        !Number.isSafeInteger(proof.jobId) ||
        proof.jobId < 0 ||
        !Number.isSafeInteger(proof.workerPid) ||
        proof.workerPid <= 0 ||
        !unitsMatchBinary(proof.emittedUnits, proof.binaryBytes) ||
        !/^[a-f0-9]{64}$/.test(proof.sourceSha256 ?? "")
      )
        throw new Error(`Missing same-job Prepared execution report: ${record.file}`);
    }
    // Syntax/early rejection is conformance evidence for negative tests,
    // independently from constructing and executing a prepared Wasm program.
    if (record.frontendPathVerified === true) {
      const proof = record.preparedFrontendReport;
      if (
        path !== "ir" ||
        verified ||
        execution !== "unknown" ||
        record.status !== "pass" ||
        !proof ||
        proof.schema !== "test262-prepared-frontend-report-v1" ||
        proof.requestVersion !== 1 ||
        proof.errorType !== "SyntaxError" ||
        !frontendPhaseMatches(proof.phase, proof.expectedPhase) ||
        !Number.isSafeInteger(proof.jobId) ||
        proof.jobId < 0 ||
        !Number.isSafeInteger(proof.workerPid) ||
        proof.workerPid <= 0 ||
        !/^[a-f0-9]{64}$/.test(proof.sourceSha256 ?? "") ||
        !Array.isArray(proof.sources) ||
        proof.sources.length === 0 ||
        !Array.isArray(proof.diagnostics) ||
        proof.diagnostics.length === 0
      )
        throw new Error(`Missing distinct same-job Prepared frontend report: ${record.file}`);
      verifiedFrontendCases++;
    }
    paths.add(path);
    const configuration = record.configuredCompilerPath ?? "unknown";
    if (!["legacy", "hybrid", "ir", "unknown"].includes(configuration))
      throw new Error(`Invalid configuredCompilerPath: ${configuration}`);
    configurations.add(configuration);
    if (record.status === "skip") skippedCases++;
    else if (verified) verifiedExecutionCases++;
    if (record.status === "compile_error") compileErrorCases++;
    if (record.status === "compile_timeout") compileTimeoutCases++;
    const attempts = record.compilerAttempts ?? 0;
    if (!Number.isSafeInteger(attempts) || attempts < 0) throw new Error("Invalid compiler attempt count");
    attemptedCases += attempts;
    infrastructure ||=
      record.compilerPathFailureKind === "transport" || record.compilerPathFailureKind === "infrastructure";
  }
  const identity = (values) =>
    values.size === 1 ? values.values().next().value : values.size > 1 ? "mixed" : "unknown";
  const unverifiedExecutionCases = records.length - skippedCases - verifiedExecutionCases;
  const compilerPathVerified = verifiedExecutionCases > 0 && unverifiedExecutionCases === 0;
  return {
    compilerPath: identity(paths),
    compilerPathVerified,
    executionCompilerPath: compilerPathVerified ? "ir" : "unknown",
    configuredCompilerPath: identity(configurations),
    ...(requested === undefined ? {} : { requestedCompilerPath: requested }),
    measurementState: attemptedCases > 0 && !infrastructure ? "measured" : "unavailable",
    attemptedCases,
    completedCases: records.length,
    skippedCases,
    compileErrorCases,
    compileTimeoutCases,
    verifiedExecutionCases,
    verifiedFrontendCases,
    unverifiedExecutionCases,
  };
}
