// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 lever SR: string methods whose receiver and arguments are other values, and prototypes that a program patches.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { isAlwaysUndefinedVar } from "../src/shared/always-undefined-binding.js";
import { ts } from "../src/ts-api.js";
import { allAnswersWith, js2Exports } from "./helpers/both-answers.js";

const CALLS = [
  '"lego".concat(null)',
  '"lego".concat(undefined)',
  '"lego".concat(function () {}())',
  '"lego".concat(hoisted)',
  '"a".concat(initialized)',
  '"a".concat(written)',
  '"a".concat(function () { return 1; }())',
  '"abundefined".indexOf()',
  '"undefinedxundefined".lastIndexOf()',
  '"undefinedxundefined".lastIndexOf(undefined)',
  '"abc".search()',
  '"abc".search(undefined)',
  '"gnulluna".search(null)',
  '"abcbc".search("bc")',
  '"a/b".search("/")',
  '"a.b".search(".")',
  '"atrue".search(true)',
  '"abc".search("c", 0)',
  '"abc".charAt("1")',
  '"abc".charAt("x")',
  '"abcdef".slice("1", "3.9")',
  '"abc".substring(null, "2")',
  "String.prototype.concat.call(5, null)",
  "new String(12).charAt(1)",
  "new String(true).slice(1)",
  'new String("ab").concat("c")',
  "new String(-0).concat(undefined)",
  'new String({ toString() { return "o"; } }).charAt(0)',
  "new String(null).charAt(0)",
  'new String().concat("a")',
  'new String("ab").valueOf()',
  // The receiver's effect comes before the argument's: `"101".charAt(2)`, not `"102".charAt(1)`.
  "new String(100 + (counted = counted + 1)).charAt((counted = counted + 1))",
];

const BINDINGS = "var hoisted: any; var initialized: any = 5; var written: any; written = 7; let counted = 0;";
const NO_MATCH = "exec = function () { return null; }";

/** Programs that change what a method answers: what runs first, and the call. */
const PATCHED: readonly (readonly [prelude: string, call: string])[] = [
  ['String.prototype.charAt = function () { return "patched"; };', 'new String("ab").charAt(0)'],
  [`RegExp.prototype.${NO_MATCH};`, '"abc".search("b")'],
  [`RegExp.prototype.${NO_MATCH};`, '"abc".search()'],
  [`RegExp.prototype.${NO_MATCH};`, 'String.prototype.search.call("abc")'],
  [`var R: any = RegExp; R.prototype.${NO_MATCH};`, '"abc".search("b")'],
  ['var S: any = String; S.prototype.charAt = function () { return "P"; };', 'String.prototype.charAt.call("ab", 0)'],
  [`(globalThis as any)["RegExp"].prototype.${NO_MATCH};`, '"abc".search("b")'],
  ["function declares() { var elsewhere: any; }", '"a".concat(elsewhere)'],
];

function outcome(call: (...args: any[]) => unknown): unknown {
  try {
    return call();
  } catch (error) {
    return `!${(error as Error).name}`;
  }
}

describe("#7106 lever SR: string receivers and arguments", () => {
  it("answer as in Node", async () => {
    const rows = CALLS.map((call, index) => `export function call${index}() { return ${call}; }`);
    const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, [BINDINGS, ...rows].join("\n"));
    expect(js2).toEqual(node);
  });

  it.each(PATCHED)("answer as in Node after `%s`: %s", async (prelude, call) => {
    const row = `row = function () { return ${call}; }`;
    const { row: inJs2 } = await js2Exports(`${prelude}\nexport const ${row};`, { skipSemanticDiagnostics: true });
    // In a realm of its own, since the program patches it.
    const inNode = runInNewContext(ts.transpile(`${prelude}\nvar ${row}; row;`));
    expect(outcome(inJs2!)).toEqual(outcome(inNode));
  });

  // Review round 2: a parameter initializer cannot see a body `var` (the IR refuses such a
  // function on its parameters first, so the proof is checked directly).
  it("proves a function's var only inside its body", () => {
    const read = (text: string): ts.Identifier => {
      const file = ts.createSourceFile("proof.js", text, ts.ScriptTarget.Latest, true);
      const find = (node: ts.Node): ts.Identifier | undefined =>
        ts.isIdentifier(node) && node.text === "v" && ts.isCallExpression(node.parent)
          ? node
          : ts.forEachChild(node, find);
      return find(file)!;
    };
    expect(isAlwaysUndefinedVar(read('function f(a = "x".concat(v)) { var v; return a; }'))).toBe(false);
    expect(isAlwaysUndefinedVar(read('function f() { var v; return "x".concat(v); }'))).toBe(true);
  });
});
