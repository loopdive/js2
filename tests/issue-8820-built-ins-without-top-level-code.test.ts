// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8820) A module that runs no top-level code has no initializer to install the realm's built-in caller, so a built-in
// it reads as a value must not bring the caller's dispatcher: the program was refused ("js.closure.call:0 needs runtime
// function materialization"). Each body runs as the module's only function and, as a function expression's, in a script.
import { expect, it } from "vitest";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { agreesWithNode, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;
const MODULE: Test262CompileOptions = { ...preparedOptions(), fileName: "test.ts" };

/** The export `test` of a module that only declares it. */
async function exportedTest(body: string): Promise<() => number> {
  const result = await compile(`export function test(): number { ${body} }`, MODULE);
  expect(result.errors.filter(({ severity }) => severity !== "warning").map(({ message }) => message)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  return instantiatePreparedArtifact(result).instance.exports.test as () => number;
}

it.each([
  "const o = [Array]; return o.length;",
  "const o = [Map]; return o.length;",
  "const o = [Date]; return o.length;",
  "const o = [TypeError]; return o.length;",
  "const o = [Uint8Array]; return o.length;",
  "const o = [String]; return o.length;",
  "const o = [Object]; return o.length;",
  "const C = RegExp; return C.name.length;",
  "const C = Array; return C(3).length;",
  "const C = RegExp; return new C('ab').source.length;",
  "const S = String; return S(5) === '5' ? 1 : 0;",
  "const m = Math.max; return m(1, 7);",
  "const O = Object; return O.keys({ a: 1, b: 2 }).length;",
])(
  "%s",
  async (body) => {
    expect((await exportedTest(body))()).toBe(new Function(body)());
    await agreesWithNode(`var out = String((function () { ${body} })());`, false, runnerOptions());
  },
  SLOW,
);

it(
  "a computed read of Array compiles, and ends at the realm's abort for a member it does not model",
  async () => {
    const test = await exportedTest(
      `const k = ["a", "b"].join(""); const o = Array[k]; return o === undefined ? 1 : 0;`,
    );
    expect(test).toThrow(WebAssembly.RuntimeError);
  },
  SLOW,
);
