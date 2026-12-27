// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import ts from "typescript";
import { expect, it } from "vitest";
import { statementsThroughReturn } from "../src/shared/function-returns.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  'var n=0; function f(){n=n+1; return; n=n+1;} f(); var out=""+n;',
  'var n=0; function f(){return n=n+1; throw 7;} var out=""+f()+n;',
  'var n=0; function f(){n++; return; return 7;} var out=f()===undefined ? ""+n : "wrong";',
  'var n=0; function f(x){if(x) return 1; n=n+1; return 2; n=n+1;} var out=""+f(true)+f(false)+n;',
  'var x=7;function f(){function read(){return x;}return read();var x=1;}var out=f()===undefined?"local":"wrong";',
  'var n=0; function f(){n++; return; return 7;} var out=""+(f()==null)+typeof f()+f()+n;',
  'var n=0; function f(){n++; return; return "a";} var o={a:f()}; var out=""+o.a+n;',
  'function f(x){if(x) return; return 7;} var out=""+(f(true)===undefined)+f(false)+f(true)+typeof f(true);',
  'function f(x){return; var y=1; return 7;} var out=""+(f(true)===undefined)+f(true)+typeof f(true);',
])("preserves execution through the return", async (body) => {
  await agreesWithNode(body, true, runnerOptions(), freshRealmOut);
});

it.each(["var x=1;", "if (false) {var x;}", "function x(){}", "let x;", "class x {}"])(
  "retains following declarations for binding analysis (%s)",
  (suffix) => {
    const file = ts.createSourceFile("case.js", "function f(){return x;" + suffix + "}", ts.ScriptTarget.ESNext, true);
    const stmts = (file.statements[0] as ts.FunctionDeclaration).body!.statements;
    expect(statementsThroughReturn(stmts)).toBe(stmts);
  },
);
