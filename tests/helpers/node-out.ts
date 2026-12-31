// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The `out` of a program in node, for tests that do not need the compiler (#8712).
import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";

/** node's `out` for `body` (a script that assigns the string `out`). */
export const nodeOut = (body: string): string => String(new Function(`${body}\nreturn out;`)());

/**
 * (#7354 G1) node's `out` for `body` in a fresh realm: for a program that writes a built-in (`TypeError.prototype.name
 * = …`), which must reach neither this worker nor a later program.
 */
export const freshRealmOut = (body: string): string => String(runInNewContext(`${body}\n;String(out);`, {}));

/** `out` of the Script `body`, which the function `run` over `vm` runs in a process of its own. */
const processOut = (body: string, run: string, flags: readonly string[] = []): string =>
  execFileSync(
    process.execPath,
    [
      ...flags,
      "-e",
      `const { stdout } = process, vm = require("node:vm"); stdout.write(String((${run})(require("node:fs").readFileSync(0, "utf8"))))`,
    ],
    { input: `${body}\n;out;`, encoding: "utf8" },
  );

/**
 * (#8045) node's `out` for the Script `body` in a fresh realm of a process of its own: for a program that enumerates
 * the global object, to which the vitest worker's V8 flags add an enumerable `gc` in every realm.
 */
export const scriptRealmOut = (body: string): string => processOut(body, "vm.runInNewContext", ["--no-expose-gc"]);

/**
 * (#9030) The same in the main realm of the process: for a program that changes the attributes of the global object's
 * properties, which the object of a `node:vm` context answers in its own way.
 */
export const mainRealmOut = (body: string): string => processOut(body, "vm.runInThisContext");

/** (#9787) The same in a fresh realm whose global object is an ordinary one: for a program that freezes it. */
export const ordinaryRealmOut = (body: string): string =>
  processOut(body, "(text) => vm.runInNewContext(text, vm.constants.DONT_CONTEXTIFY)");
