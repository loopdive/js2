// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { verifyLiteralDynamicCodeSources } from "../src/ir/eval/literal-dynamic-code.js";
import { ts } from "../src/ts-api.js";

afterEach(() => vi.restoreAllMocks());

// ES5 11.13.1 and 11.13.2 A6. Node 25.9.0 re-resolves the pending
// reference after eval, so assert the original Test262 expectations here.
it.each([
  ["x += (eval('var x = 2;'), x)", "2:9"],
  ["x = (eval('var x;'), 5)", "undefined:5"],
  ["x *= (eval('var x = 2;'), 4)", "2:28"],
])(
  "preserves the pending reference in %s",
  async (assignment, expected) => {
    const source = (answer: string) => `function run(){
 var x=7;
 var inner=(function(){${assignment}; return x;})();
 return inner + ":" + x;
 }
 if(run()!== "${answer}" || run()!== "${answer}")throw 1;`;
    expect(await runPrepared(source(expected), runnerOptions())).toBe("returned");
    expect(await runPrepared(source(expected + "!"), runnerOptions())).toBe("threw");
  },
  180000,
);

it.each([
  '(() => {"use strict"; return function(){eval("var x=2;");return x;};})();',
  '({get prop() {"use strict";return function(){eval("var x=2;");return x;};}});',
  'function f(){eval("var x=2,;");}',
  'function f(x){eval("var x=2;");}',
])("does not claim %s", (source) => expect(localCount(source)).toBe(0));

function localCount(source: string, enabled = true) {
  const entry = ts.createSourceFile("script.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return verifyLiteralDynamicCodeSources([], [entry], entry, enabled).localEvalVars.size;
}
const call = 'eval("var x = 2;")';
it("requires a standalone receipt", () => {
  const source = `function outer(){var x; return function(){x += (${call}, 3); return x;};}`;
  expect(localCount(source)).toBe(1);
  expect(localCount(source, false)).toBe(0);
});
it.each([
  `if (flag) ${call};`,
  `x ||= ${call};`,
  `flag && ${call};`,
  `"use strict"; ${call};`,
  `var x; ${call};`,
  `let x; ${call};`,
  `function read(){return x;} ${call};`,
  `${call}; delete x;`,
  `with(obj){${call};}`,
  `${call}; ${call};`,
  'eval("var x = sideEffect();");',
  '(0,eval)("var x = 2;");',
])("declines %s", (body) => {
  expect(localCount(`function outer(){var x; return function(){${body} return x;};}`)).toBe(0);
});
it("refuses a replaced eval before emission", async () => {
  const result = await compileAfterRpc(
    `globalThis.eval=function(){}; function outer(){var x=3; return (function(){x += (${call}, 1);return x;})();} outer();`,
    runnerOptions(),
  );
  expect(result.success).toBe(false);
  expect(result.errors.map((e) => e.message).join(" ")).toMatch(/"eval" is not in scope/);
}, 180000);
