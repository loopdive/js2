// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
module.exports.exitCodes = {
  __proto__: null,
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
module.exports.triggerUncaughtException = (error, fromPromise) => {
  const { fail } = requireBuiltin.library;
  // Only an entry of js2's own ends a program; in another the error goes on to what runs it.
  if (!fail) throw error;
  fail(error, fromPromise ? "unhandledRejection" : "uncaughtException");
};
/** V8's `Object::NoSideEffectsToString`: the class of an object without a `toString` of its own, else its kind. */
module.exports.noSideEffectsToString = (value) => {
  if (typeof value !== "object" || value === null) return String(value);
  const { toString } = Object.prototype;
  if (Error.isError(value)) return Reflect.apply(Error.prototype.toString, value, []);
  return value.toString === toString
    ? `#<${requireBuiltin.library.internalBinding("util").getConstructorName(value)}>`
    : Reflect.apply(toString, value, []);
};
absent(module.exports, ["getErrorSourcePositions", "setSourceMapsEnabled"]);
