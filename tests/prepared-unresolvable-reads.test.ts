// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../src/ts-api.js";
import { absentProgramGlobal } from "../src/ir/builtin-global-binding.js";
import { expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("throws the intrinsic ReferenceError after the left operand and before the right operand", async () => {
  const source = `var log = {s:""};
function first() { log.s = log.s + "L"; return 1; }
function last() { log.s = log.s + "R"; return 2; }
var out = "returned";
try { first() + missingOperand + last(); } catch(e) {
  out = log.s + (e instanceof ReferenceError) + (e instanceof Error);
}`;
  await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
}, 180000);

it("uses the intrinsic constructor when a parameter shadows ReferenceError", async () => {
  await agreesWithNode(
    "function read(ReferenceError) { try { missingOperand; } catch(e) { return e.name; } } var out=read(1);",
    true,
    runnerOptions(),
    freshRealmOut,
  );
});

it("throws before evaluating the arguments of an unresolvable callee", async () => {
  await agreesWithNode(
    'var n=0; var out="returned"; try {missingCallee(n=1);} catch(e) {out=""+n+(e instanceof ReferenceError);}',
    true,
    runnerOptions(),
    freshRealmOut,
  );
});

it("shares the absence proof between typeof and a throwing void operand", async () => {
  await agreesWithNode(
    'var out = typeof missingTarget; try { void missingTarget; } catch (e) { out += ":" + e.name; }',
    true,
    runnerOptions(),
    freshRealmOut,
  );
});

it.each(["Iterator", "toString"])("keeps unsupported global %s unresolved at compile time", async (name) => {
  expect(await refusal(`var out = ${name};`)).toContain(name);
});

it("preserves reads of the realm's Array constructor", async () => {
  await agreesWithNode("var out = typeof Array;", true, runnerOptions(), freshRealmOut);
});

// (#7919) A sloppy assignment to an undeclared name creates the global property, which a later read finds.
it("keeps a sloppy assignment that could introduce the global out of the absent-name path", async () => {
  await agreesWithNode("missingHome = 1; var out = String(missingHome);", true, runnerOptions(), freshRealmOut);
});

it("preserves the value and storage of a bound self-assignment", async () => {
  await agreesWithNode('var n = 7; var out = String(n = n) + ":" + n;', true, runnerOptions(), freshRealmOut);
});

it.each([
  ["", true],
  ["var missingOperand;", false],
  ["if (true) { function missingOperand() {} }", false],
  ["function writer(missingOperand) { missingOperand=1; }", true],
  ["function owner() { var missingOperand; function writer() { missingOperand=1; } }", true],
  ["function owner() { { function missingOperand() {} } missingOperand=2; }", true],
  ["function writer(x=(missingOperand=1)) { var missingOperand; }", false],
  ["function writer() { class Local { static { var missingOperand; } } missingOperand=2; }", false],
  ["function owner() { function nested() { var missingOperand; } missingOperand=2; }", false],
  ["function writer() { globalThis.missingOperand=1; }", false],
  ["{ let missingOperand = 1; }", true],
  ["try {throw {}} catch ({missingOperand}) {}", true],
  ["(function missingOperand() {})", true],
  ["(class missingOperand {})", true],
  ["{ let missingOperand; {function missingOperand(){}} }", true],
  ["{ let missingOperand; {function missingOperand(){}} } {function missingOperand(){}}", false],
  ["let missingOperand;", false],
  ["missingOperand = 1;", false],
  ["missingOperand = missingOperand;", true],
  ["missingOperand = (missingOperand);", true],
  ["missingOperand = 1; missingOperand = missingOperand;", false],
  ["var missingOperand = 1; missingOperand = missingOperand;", false],
  ["missingOperand = other = missingOperand;", false],
  ["with ({}) { missingOperand = missingOperand; }", false],
  ['this["missing" + "Operand"] = 1;', false],
  ['eval("var missingOperand");', false],
  ["Object.assign(Object.prototype, { missingOperand: 1 });", false],
  ['var object = {}; object["constr" + "uctor"];', false],
  ["var object = {}; var index = 0; index++; object[index];", true],
] as const)("checks all script files before declaring a name absent (%s)", (other, expected) => {
  const sources = ["missingOperand;", other].map((text, i) =>
    ts.createSourceFile(`/script${i}.js`, text, ts.ScriptTarget.ES5, true, ts.ScriptKind.JS),
  );
  const options = { allowJs: true, noLib: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (path) => sources.find((file) => file.fileName === path);
  const checker = ts
    .createProgram(
      sources.map((file) => file.fileName),
      options,
      host,
    )
    .getTypeChecker();
  const read = (sources[0]!.statements[0] as ts.ExpressionStatement).expression as ts.Identifier;
  expect(absentProgramGlobal(checker, sources, new Set())(read)).toBe(expected);
});
