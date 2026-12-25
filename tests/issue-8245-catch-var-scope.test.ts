// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { ts } from "../src/ts-api.js";
import { isRepeatedVarBinding } from "../src/ir/functions/function-local-var.js";

it.each([
  'if(x!=="first")throw 1;x=2;if(x!==2)throw 2;',
  'try{throw "second";}catch(x){if(x!=="second")throw 1;x=4;}if(x!=="first")throw 2;',
  '(function(x){x=4;if(x!==4)throw 1;})();if(x!=="first")throw 2;',
])(
  "restores the function var after %s",
  async (body) => {
    const source = `function f(){var x=3;try{throw "first";}catch(x){${body}}finally{if(x!==3)throw 3;}if(x!==3)throw 4;} f();`;
    expect(() => runInNewContext(source)).not.toThrow();
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  60000,
);

it.each([
  ["var x; try{}catch(x){}", false],
  ["var x; try{}catch({x}){}", true],
  ["try{}catch(x){var x=2;}", true],
  ["var x;try{}catch(x){var x=2;}", true],
  ["var x;{let x=2;}", false],
  ["var x;var x;", true],
  ["var x;try{}catch(x){};{var y;}", false],
] as const)("checks overlapping declarations in %s", (body, expected) => {
  const file = ts.createSourceFile(
    "script.js",
    "function f(){" + body + "}",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const vars: ts.VariableDeclaration[] = [];
  function visit(n: ts.Node): void {
    if (ts.isVariableDeclaration(n) && ts.isVariableDeclarationList(n.parent) && ts.isIdentifier(n.name)) vars.push(n);
    ts.forEachChild(n, visit);
  }
  visit(file);
  for (const d of [...vars].reverse()) isRepeatedVarBinding(d, d.name.getText());
  expect(isRepeatedVarBinding(vars[0], "x")).toBe(expected);
});
