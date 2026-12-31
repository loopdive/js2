// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7098 — what a function of the program answers is a JavaScript value outside. The function itself stays inside:
// docs/cli.md says so, and an export that answers one throws.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

const RESULTS: ReadonlyArray<readonly [string, string, unknown]> = [
  ["nothing", `() => { sink.text = "x"; }`, undefined],
  ["undefined", `() => undefined`, undefined],
  ["null", `() => null`, null],
  ["true", `() => true`, true],
  ["false", `() => false`, false],
  ["number", `() => 42`, 42],
  ["string", `() => "lit"`, "lit"],
];

describe("#7098 the results of the program's functions", () => {
  it("are JavaScript values", async () => {
    const exports = await js2Exports(`
      const sink = { text: "" };
      const functions: any[] = [${RESULTS.map(([, body]) => body)}];
      export function call(i: number): any { return functions[i](); }
      export function text(): string { return sink.text; }`);
    for (const [index, [name, , value]] of RESULTS.entries()) expect(exports.call!(index), name).toBe(value);
    expect(exports.text!()).toBe("x");
  });

  it("a function itself is refused with a clear error", async () => {
    const { make } = await js2Exports(`export function make(): any { return () => 1; }`);
    expect(() => make!()).toThrow("cannot hand a function to JavaScript");
  });
});
