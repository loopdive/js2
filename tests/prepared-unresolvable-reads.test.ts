// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../src/ts-api.js";
import { unboundProgramGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { createContext, runInContext } from "node:vm";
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

// (#7919) A sloppy assignment that introduces the global now runs; it stays out of the absent-name path.
it("runs a sloppy assignment that introduces the global", async () => {
  await agreesWithNode("missingHome = 1; var out = String(missingHome);", true, runnerOptions(), freshRealmOut);
});

it("preserves the value and storage of a bound self-assignment", async () => {
  await agreesWithNode('var n = 7; var out = String(n = n) + ":" + n;', true, runnerOptions(), freshRealmOut);
});

/** node's read of the name in a script after the script `other`, which may throw itself. */
function readAfter(other: string): unknown {
  const realm = createContext({});
  try {
    runInContext(other, realm);
  } catch {}
  return runInContext("missingOperand;", realm);
}

// `undefined`: a source may bind the name, or write it in a way the sources spell. "global-object" (#8004): code may
// create it as a property no source spells, so the read asks the global object when it runs.
it.each([
  ["", "absent"],
  ["var missingOperand;", undefined],
  ["if (true) { function missingOperand() {} }", undefined],
  ["function writer(missingOperand) { missingOperand=1; }", "absent"],
  ["function owner() { var missingOperand; function writer() { missingOperand=1; } }", "absent"],
  ["function owner() { { function missingOperand() {} } missingOperand=2; }", "absent"],
  ["function writer(x=(missingOperand=1)) { var missingOperand; }", undefined],
  ["function writer() { class Local { static { var missingOperand; } } missingOperand=2; }", undefined],
  ["function owner() { function nested() { var missingOperand; } missingOperand=2; }", undefined],
  ["function writer() { globalThis.missingOperand=1; }", undefined],
  ["{ let missingOperand = 1; }", "absent"],
  ["try {throw {}} catch ({missingOperand}) {}", "absent"],
  ["(function missingOperand() {})", "absent"],
  ["(class missingOperand {})", "absent"],
  ["{ let missingOperand; {function missingOperand(){}} }", "absent"],
  ["{ let missingOperand; {function missingOperand(){}} } {function missingOperand(){}}", undefined],
  ["let missingOperand;", undefined],
  ["missingOperand = 1;", undefined],
  ["missingOperand = missingOperand;", "absent"],
  ["missingOperand = (missingOperand);", "absent"],
  ["missingOperand = 1; missingOperand = missingOperand;", undefined],
  ["var missingOperand = 1; missingOperand = missingOperand;", undefined],
  ["missingOperand = other = missingOperand;", undefined],
  ["with ({}) { missingOperand = missingOperand; }", "global-object"],
  ['this["missing" + "Operand"] = 1;', "global-object"],
  ['eval("var missingOperand");', "global-object"],
  ["Object.assign(Object.prototype, { missingOperand: 1 });", "global-object"],
  ['var object = {}; object["constr" + "uctor"];', "global-object"],
  ["var object = {}; var index = 0; index++; object[index];", "absent"],
] as const)("checks all script files before declaring a name absent (%s)", (other, expected) => {
  if (expected === "absent") expect(() => readAfter(other)).toThrow("missingOperand is not defined");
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
  expect(unboundProgramGlobal(checker, sources, new Set())(read)).toBe(expected);
});
