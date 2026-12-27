// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { verifyLiteralDynamicCodeSources } from "../src/ir/eval/literal-dynamic-code.js";
import { ts } from "../src/ts-api.js";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

function privateCount(source: string) {
  const entry = ts.createSourceFile("script.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return verifyLiteralDynamicCodeSources([], [entry], entry, true).privateEvalSites.size;
}

it.each(["eval", "(0,eval)"])(
  "keeps lexical and class declarations local to %s",
  async (callee) => {
    const source = `let x=11; ${callee}("let x;const y=null;class C {}");${callee}('"use strict";let x=3;'); if(x!==11||typeof y!=="undefined"||typeof C!=="undefined")throw 1;`;
    expect(() => runInNewContext(source)).not.toThrow();
    expect(privateCount(source)).toBe(2);
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  60000,
);

it.each([
  "let x=sideEffect();",
  "let x=x;",
  "let [x]=[];",
  "let x; let x;",
  "const x;",
  "class C extends f() {}",
  "class C {static {f()}}",
  "class C {[f()](){}}",
  "let x=1; out=x;",
  "var x=1;",
  "let let;",
  "let x,;",
  "await using x=null;",
  "let y: number=2;",
  "class C{} class C{}",
  "let x;class x{}",
  "class arguments{}",
  "let x,x;",
  "'use strict';let n=010;",
  "'use strict';let yield;",
  "class C{}; class C{}",
  "let x=1;throw x;",
  "'use strict'; let arguments;",
])("does not discard %s", (body) => {
  expect(privateCount("eval(" + JSON.stringify(body) + ");")).toBe(0);
});

it.each([
  'var r=eval("let x;");',
  'function f(eval){eval("let x;");}',
  'with(obj){eval("let x;");}',
  'eval(sideEffect(),"let x;");',
])("requires a discarded, exact global call in %s", (source) => {
  expect(privateCount(source)).toBe(0);
});

// #8896 gap: a property stored through an alias of `this` is no global name (`var g = this; g.q = 7; q`), as on main.
it.fails(
  "calls the function that replaced eval",
  async () => {
    const source = 'var g=this;g.eval=function(){throw 1;};eval("let x;");';
    expect(() => runInNewContext(source)).toThrow();
    expect(await runPrepared(source, runnerOptions())).toBe("threw");
  },
  60000,
);
