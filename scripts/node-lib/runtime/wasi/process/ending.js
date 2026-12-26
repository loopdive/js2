// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * The end of a command that has Node's `process`: `beforeExit` and `exit` when nothing is left to do, and `process.exit`.
 * `createEntry` is `entry.js`.
 */
const LONGEST = 2 ** 31 - 1;

const textOf = (error) => (Error.isError(error) ? error.stack : `Uncaught ${String(error)}`);

module.exports = function watchEnd(requireBuiltin, createEntry) {
  const { library } = requireBuiltin;
  const { exitCommand, encode, writeBytes } = library.internalBinding("wasi");
  /** The last timer that keeps the program going, so that the program does not end by itself. */
  const last = setInterval(() => {}, LONGEST);
  let check;
  createEntry(
    requireBuiltin,
    (code, ...errors) => {
      if (errors.length > 0) writeBytes(2, encode(`${textOf(errors[0])}\n`));
      exitCommand(code);
    },
    () => !last.isAlone(),
  );
  const checkLater = () => {
    // Behind the jobs that the last callback left.
    check ??= setImmediate(() => {
      check = undefined;
      if (last.isAlone()) library.enter(() => {});
    });
  };
  last.watch({ onAlone: checkLater, onError: (error) => library.fail(error, "uncaughtException") });
  checkLater();
};
