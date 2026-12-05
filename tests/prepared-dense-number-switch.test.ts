// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

it("dispatches dense Prepared Number cases with strict equality and exact signed limits", async () => {
  const source = `
    var reads = 0;
    function evaluate(value) { reads++; return value; }
    function classify(value) {
      var mark = 0;
      switch (evaluate(value)) {
        case 0: mark = 1;
        case 2: return mark + 2;
        default: mark = 4;
        case 3: return mark + 8;
        case 2: return 99;
        case 1: return 21;
      }
    }
    function upper(value) {
      switch (value) {
        case 2147483645: return 5;
        case 2147483647: return 7;
        default: return 0;
      }
    }
    function lower(value) {
      switch (value) {
        case -2147483648: return 8;
        case -2147483647: return 7;
      }
      return 0;
    }
    function edge(value) {
      switch (value) {
        case -100: return 1;
        case 27: return 2;
        default: return 3;
      }
    }
    function sparse(value) {
      switch (value) {
        case -100: return 1;
        case 28: return 2;
        default: return 3;
      }
    }
    var throws = 0;
    function bomb() { throws++; throw 17; }
    function lazy(value) {
      switch (value) {
        case 0: return 1;
        default: return 0;
        case 1: return 2;
        case bomb(): return 3;
      }
    }
    var object = { valueOf: function () { throw 17; } };
    var out = String(classify(-0)) + ":" + classify(1) + ":" + classify(2) + ":" + classify(3) +
      ":" + classify("2") + ":" + classify(true) + ":" + classify(undefined) + ":" + classify(null) +
      ":" + classify(object) + ":" + classify(NaN) + ":" + classify(2.5) + ":" + reads +
      ":" + upper(2147483647) + ":" + upper(2147483646) + ":" + upper(2147483648) +
      ":" + upper(Infinity) + ":" + lower(-2147483648) + ":" + lower(-2147483649) + ":" + lower(-Infinity);
    out += ":" + edge(27) + ":" + edge(28) + ":" + sparse(28) + ":" + sparse(27) +
      ":" + lazy(0) + ":" + lazy(1) + ":" + throws;
    try { lazy(2); } catch (e) { out += ":" + e + ":" + throws; }
  `;
  const expected = runInNewContext(`${source}
out;`);
  const result = await compile(
    `${source}
if (out !== ${JSON.stringify(expected)}) throw 1;`,
    {
      fileName: "dense-number-switch.js",
      allowJs: true,
      backend: "wasmgc",
      target: "standalone",
      scriptGoal: true,
      emitWat: true,
      optimize: false,
      sourceMap: false,
      skipSemanticDiagnostics: true,
      deferTopLevelInit: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    },
  );
  expect(result.errors.map((error) => error.message)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
  const wat = result.wat!;
  const upper = watFunction(wat, "upper");
  expect(upper).toContain("i32.trunc_sat_f64_s");
  expect(upper).toContain("br_table");
  expect(watCallTargets(wat, upper).filter((name) => name === "__typeof_number")).toHaveLength(1);
  expect(watFunction(wat, "edge")).toContain("i32.trunc_sat_f64_s");
  expect(watFunction(wat, "sparse")).not.toContain("i32.trunc_sat_f64_s");
  const initialize = instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
  expect(() => initialize()).not.toThrow();
});
