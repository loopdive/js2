// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { withRuntimeEval } from "../src/test262/runtime-eval.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { assembleOriginalHarness } from "./test262-original-harness.js";
import { modulesPrint } from "./helpers/prepared-module-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

it("distinguishes a string receiver from its element key and handles Annex B escapes", () =>
  printsAsNode(
    String.raw`
    print("abc"?.["length"]);
    print("abc"["slice"](1));
    print(/\u{3}/.test("uuu"));
    print(/\u{4A}/.test("u{4A}"));
    print(/\u{4A}/u.test("J"));
  `,
    ["wasmgc", "linear"],
  ));

it("retains the active arguments of a function stored in an object literal", () =>
  printsAsNode(`
    var o = { run: function(n) {
      if (n) o.run(n - 1);
      print(o.run.arguments[0]);
    } };
    o.run(2);
    print(o.run.arguments);
  `));

it("links a single source across re-exports and dynamic imports without evaluating the target", () =>
  modulesPrint(
    {
      "sample?js2-module-source.js": "export const moduleSource = { data: 23 };",
      "sample.js": "throw new Error('evaluated');",
      "reexport.mjs": 'import source value from "sample"; export { value };',
      "entry.mjs": `import { value } from "./reexport.mjs";
      console.log(String(value.data));
      import.source("sample").then(source => console.log(String(source === value)));`,
    },
    ["23", "true"],
  ));

it("builds fresh, mutable string tables without calling the program's JSON.parse", { timeout: 120000 }, () => {
  const rows = Array(4096)
    .fill(String.raw`["a\u0000", "\ud800"]`)
    .join(",");
  return printsAsNode(
    `
    JSON.parse = () => { throw new Error("observable parse"); };
    function make() { return [${rows}]; }
    const a = make();
    a[0][0] = "changed";
    print(a.length);
    print(a[1][0].length);
    print(a[0][1].charCodeAt(0));
    print(make()[0][0].length);
  `,
    ["wasmgc", "linear"],
  );
});

it("keeps the strictness of the test independent of the harness Script", async () => {
  const { primary, strictRerun } = assembleOriginalHarness(
    `assert.sameValue(completesNormally("010"), true);
     assert.sameValue(raisesException(SyntaxError)("'use strict'; 010"), true);
     (function () { return this === undefined; })();`,
    { includes: ["sm/non262-strict-shell.js"] },
  );
  expect(runInNewContext(primary.source)).toBe(false);
  expect(runInNewContext(strictRerun!.source)).toBe(true);
  const options = runnerOptions();
  expect(await withRuntimeEval(primary.source, "test.js", options)).toBe(options);
});

it("runs generated code beyond the trial interpreter's string budget", { timeout: 120000 }, () =>
  printsAsNode(`
    function read(input) { return eval(" ".repeat(60000) + "input + 1"); }
    print(read(41));
    print(read(-1));
  `),
);
