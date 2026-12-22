// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { verifyLiteralDynamicCodeSources } from "../src/ir/eval/literal-dynamic-code.js";
import { ts } from "../src/ts-api.js";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

function outcomes(source: string) {
  const entry = ts.createSourceFile("script.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return [...verifyLiteralDynamicCodeSources([], [entry], entry, true).privateEvalSites.values()];
}

it.each(["eval", "(0,eval)"])(
  "throws a realm ReferenceError at %s before the declaration",
  async (callee) => {
    const source = `var x=42, hits=0;
 function probe(){
   try { ${callee}("typeof x; let x;"); } catch(e) { if(e instanceof ReferenceError)hits++; }
   try { ${callee}('"use strict";x; const x=null;'); } catch(e) { if(e instanceof ReferenceError)hits++; }
   try { ${callee}("typeof x; class x {}"); } catch(e) { if(e instanceof ReferenceError)hits++; }
 }
 if(false) ${callee}("typeof x; let x;");
 probe();if(x!==42||hits!==3)throw 1;`;
    expect(() => runInNewContext(source)).not.toThrow();
    expect(outcomes(source)).toEqual(["tdz", "tdz", "tdz", "tdz"]);
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  60000,
);

it.each([
  "typeof x; let y;",
  "let x; typeof x;",
  "x;let x;let x;",
  "typeof x; const x;",
  "typeof x;class x extends Y{}",
  "f();typeof x;let x;",
  "x.y;let x;",
  "typeof y;typeof x;let x;",
  "x;var x;",
  "typeof x;let x=effect();",
  "x;let x;var x;",
  "typeof x;let x;throw 1;",
])("does not infer an unconditional early read for %s", (body) => {
  expect(outcomes("eval(" + JSON.stringify(body) + ");")).toEqual([]);
});
it.each(['function f(eval){eval("typeof x;let x;");}', 'with(obj){eval("typeof x;let x;");}'])(
  "requires the unshadowed callee in %s",
  (source) => {
    expect(outcomes(source)).toEqual([]);
  },
);
