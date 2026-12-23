// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The `out` of a program in node. Without an import of the compiler, which takes half a minute to load (#8712).
import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";

/** node's `out` for `body` (a script that assigns the string `out`). */
export const nodeOut = (body: string): string => String(new Function(`${body}\nreturn out;`)());

/**
 * (#7354 G1) node's `out` for `body` in a fresh realm: for a program that writes a built-in (`TypeError.prototype.name
 * = …`), which must reach neither this worker nor a later program.
 */
export const freshRealmOut = (body: string): string => String(runInNewContext(`${body}\n;String(out);`, {}));

/**
 * (#8045) node's `out` for the Script `body` in a fresh realm of a process of its own: for a program that enumerates
 * the global object, to which the vitest worker's V8 flags add an enumerable `gc` in every realm.
 */
export const scriptRealmOut = (body: string): string =>
  execFileSync(
    process.execPath,
    [
      "--no-expose-gc",
      "-e",
      'process.stdout.write(String(require("node:vm").runInNewContext(require("node:fs").readFileSync(0, "utf8"))))',
    ],
    { input: `${body}\n;out;`, encoding: "utf8" },
  );
