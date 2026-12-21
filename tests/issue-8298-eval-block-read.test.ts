// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { verifyLiteralDynamicCodeSources } from "../src/ir/eval/literal-dynamic-code.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each(["let", "const"])(
  "reads the live %s from the right environment in both strictness modes",
  async (kind) => {
    await agreesWithNode(
      `var a,b,c,d; let key = "outer";
    key="global";
    { ${kind} key = "inner";
      a = eval("key;");
      b = (0,eval)("key;");
      ${kind === "let" ? 'key="changed";' : ""}
      c = eval('"use strict"; key;');
      d = (0,eval)('"use strict"; key;');
    }
    var out = a+"|"+b+"|"+c+"|"+d+"|"+key;`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  60000,
);

it.each([
  'let key=1; { result=eval("key"); let key=2; }',
  '{ let key=2; result=(0,eval)("key"); } let key=1;',
  'let key=1; { let key=2; result=eval("key++"); }',
  'let key=1; { let key=2; result=eval("side(); key"); }',
  'let key=1; { let key=2; let eval=other; result=eval("key"); }',
  'let key=1; { let key=2; result=eval("let key=3; key"); }',
  'let key=1; { let key=2; result=eval("key",side()); }',
])("does not claim an unsafe lexical read in %s", (source) => {
  const entry = ts.createSourceFile(
    "script.js",
    "var result;" + source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const outcomes = verifyLiteralDynamicCodeSources([], [entry], entry, true).privateEvalSites;
  expect([...outcomes.values()].filter((x) => typeof x === "object")).toEqual([]);
});
