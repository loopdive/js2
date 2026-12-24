// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's exit codes (`src/node_exit_code.h`).
module.exports.exitCodes = {
  kNoFailure: 0,
  kGenericUserError: 1,
  kInternalJSParseError: 3,
  kInternalJSEvaluationFailure: 4,
  kV8FatalError: 5,
  kInvalidFatalExceptionMonkeyPatching: 6,
  kExceptionInFatalExceptionHandler: 7,
  kInvalidCommandLineArgument: 9,
  kBootstrapFailure: 10,
  kInvalidCommandLineArgument2: 12,
  kUnsettledTopLevelAwait: 13,
  kStartupSnapshotFailure: 14,
  kAbort: 134,
};
absent(module.exports, [
  "getErrorSourcePositions",
  "noSideEffectsToString",
  "setEnhanceStackForFatalException",
  "setGetSourceMapErrorSource",
  "setMaybeCacheGeneratedSourceMap",
  "setPrepareStackTraceCallback",
  "setSourceMapsEnabled",
  "triggerUncaughtException",
]);
