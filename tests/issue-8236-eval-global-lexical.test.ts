// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";
import { ts } from "../src/ts-api.js";
import { verifyLiteralDynamicCodeSources } from "../src/ir/eval/literal-dynamic-code.js";

it("throws at the eval site before running the conflicting text", async () => {
  for (const call of ["eval('touched = true; var x;')", "(0,eval)('touched = true; function x() {}')"]) {
    const source = `let x = 7; var touched = false; var caught = false;
    try { ${call}; } catch (e) { caught = e instanceof SyntaxError; }
    if (!caught || touched || x !== 7) throw 1;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  }
}, 120000);

it("distinguishes Script lexical bindings from strict, local and Annex B declarations", () => {
  for (const [source, expected] of [
    ["let {p:x}={p:1}; eval('var x;');", 1],
    ["eval('var x;'); class x {}", 1],
    ["let x; eval('\\\"use strict\\\"; var x;');", 0],
    ["let x; (function(){eval('var x;')})();", 0],
    ["let x; eval('{ function x(){} }');", 0],
    ["let x; eval('var y;');", 0],
    ["export let x; eval('var x;');", 0],
  ] as const) {
    const entry = ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const receipt = verifyLiteralDynamicCodeSources([], [entry], entry, true);
    expect(receipt.syntaxErrorEvalSites.size, source).toBe(expected);
  }
});
