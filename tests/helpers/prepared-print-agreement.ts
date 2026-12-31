// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8071, #8091) Node agreement of a program's printed lines once its jobs have run: the Prepared program prints
// through `print` (console.log, the native stdout sink the test262 worker reads) and its initializer drains the
// realm's job queue; node runs the same source and prints once its microtasks have run.
import { runInNewContext } from "node:vm";
import { expect } from "vitest";
import { captureNativeStdout } from "../../scripts/test262-native-drain.mjs";
import { instantiatePreparedArtifact } from "../../src/test262/test262-prepared-runtime.js";
import { laneOptions } from "./backend-parity.js";
import type { Backend } from "./neutral-programs.js";
import { compileAfterRpc } from "./prepared-compile-after-rpc.js";
import { runnerOptions } from "./prepared-node-agreement.js";

// Only text reaches the console: a program that may print an object holds the console library, most of a compile (#7172).
const PRINT = "var print = function (value) { console.log(`${value}`); };\n";

/** `body` with its `print`, after the directive that makes it strict code. */
const printing = (body: string): string => body.replace(/^(\s*"use strict";)?/, `$1${PRINT}`);

/**
 * The lines node prints for `body`, after `prelude`, once its jobs have run. A realm of its own, because the compiler
 * trusts no check it has made once a program has changed the prototypes of the realm it runs in.
 */
export async function nodeLines(body: string, prelude = ""): Promise<string[]> {
  const lines: string[] = [];
  runInNewContext(prelude + body, { print: (value: unknown) => lines.push(String(value)) });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return lines;
}

/** The lines the Prepared program of `body` prints on `backend`; its initializer drains the jobs. */
export async function preparedLines(body: string, backend: Backend = "wasmgc"): Promise<string[]> {
  const result = await compileAfterRpc(printing(body), { ...runnerOptions(), ...laneOptions(backend) });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const exports = instantiatePreparedArtifact(result).instance.exports;
  (exports.__module_init as () => void)();
  const lines: string[] = [];
  captureNativeStdout(exports, (line: string) => lines.push(line));
  return lines;
}

/** `body` prints `lines` on the Prepared path: node's, or those of a program node may not parse or answers otherwise. */
export const prints = async (body: string, lines: readonly string[]): Promise<void> =>
  expect(await preparedLines(body)).toEqual(lines);

/**
 * `body` prints more than one line, and the same lines in node and on the Prepared path of each of `backends`.
 * `nodePrelude` gives node a built-in it lacks.
 */
export async function printsAsNode(
  body: string,
  backends: readonly Backend[] = ["wasmgc"],
  nodePrelude = "",
): Promise<void> {
  const expected = await nodeLines(body, nodePrelude);
  expect(expected.length).toBeGreaterThan(1);
  for (const backend of backends) expect(await preparedLines(body, backend), backend).toEqual(expected);
}

/**
 * A program's prelude: `ticks(n)` numbers `n` microtasks and `on` prints a promise's result with the number it falls in,
 * so a missing or an extra await changes the output.
 */
export const TICKS = `var tick = 0;
function ticks(n) { if (n) Promise.resolve().then(function () { tick++; ticks(n - 1); }); }
function on(name, promise) {
  promise.then(
    function (r) { print(tick + " " + name + " " + (Array.isArray(r) ? r.join() : typeof r === "object" ? r.value + ":" + r.done : r)); },
    function (e) { print(tick + " " + name + " threw " + (e && e.name ? e.name : e)); });
}
`;
