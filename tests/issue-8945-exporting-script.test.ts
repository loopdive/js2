// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8945 — on the Prepared path `exportingScript` keeps an entry that writes `export` a classic Script: the `export`s only
// mark the typed functions the host calls. Each program is called through its export; node evaluates the same text
// without the `export`s and types as a Script of a fresh realm.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileDeferredModule, preparedOptions, refusal } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const SCRIPT = { inferModuleStrictArguments: false, exportingScript: true };
/** The host calls `run(3)`, then `run(2)`: the state of the script stays between two calls. */
const RUN = `
export function run(reps: number): number { for (var i = 0; i < reps; i++) work(); return count; }`;

async function hostAnswers(program: string, options: object): Promise<number[]> {
  const exports = instantiatePreparedArtifact(await compileDeferredModule(program + RUN, options)).instance.exports;
  (exports.__module_init as () => void)();
  const run = exports.run as (reps: number) => number;
  return [run(3), run(2)];
}

const nodeAnswers = (program: string): number[] =>
  runInNewContext(`${program}${RUN.replace("export ", "").replace(/: number/g, "")}\n[run(3), run(2)].join();`)
    .split(",")
    .map(Number);

describe("#8945 — a Script with exports the host calls", () => {
  it.each([
    [
      "a call's `this` is the global object",
      `var count = 0; function work() { count += this === globalThis ? 1 : 100; }`,
    ],
    [
      "a top-level `var` and function are properties of the global object",
      `var count = 0; function work() { count += globalThis.count === count && "work" in globalThis ? 1 : 100; }`,
    ],
    [
      "a function declared twice is the last one",
      `var count = 0; function work() { count += 1; } function work() { count += 2; }`,
    ],
    [
      "names a Module reserves",
      `var count = 0, await = 3; function work() { var yield = 2, let = 3, static = 4; count += yield + let + static + await; }`,
    ],
    [
      "sloppy syntax: octal, `with`, a repeated parameter, a deleted name, an implicit global",
      `var count = 0; function last(a, a) { return a; }
function work() { implicit = 010; with ({ inner: 3 }) count += inner; count += last(1, 2) + implicit + (delete count ? 100 : 0); }`,
    ],
    [
      "literal global eval at the top level reads and declares the script's names",
      `var count = 0; eval("var declared = count + 5"); function work() { count += declared; }`,
    ],
    [
      "a strict Script: `this` of a call is undefined, the top level's is the global object",
      `"use strict"; var count = 0, top = this === globalThis ? 1 : 100; function work() { count += top + (this === undefined ? 1 : 100); }`,
    ],
  ])("%s", async (_, program) => expect(await hostAnswers(program, SCRIPT)).toEqual(nodeAnswers(program)), SLOW);

  it(
    "without the option an `export` makes a Module of the same text",
    async () => {
      const options = { ...preparedOptions(), fileName: "test.ts", inferModuleStrictArguments: false };
      expect(await refusal(`var await = 3;${RUN}`, options)).toMatch(/reserved word .* in module code/);
    },
    SLOW,
  );
});
