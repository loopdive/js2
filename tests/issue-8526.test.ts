// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8526) A Script that stores a function writing `this.x` under a Symbol, which TypeScript 5.9.3's checker crashes on.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { programTypeChecker } from "../src/checker/program-type-checker.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const ITERATOR = `var o = { i: 0, next: function () { return { value: this.i, done: this.i++ >= 2 }; } };
o[Symbol.iterator] = function () { this.i = 0; return this; };`;

it.each([
  ["an iterator that is its own object", `${ITERATOR} var out = ""; for (var v of o) out += v;`],
  [
    "each kind of write through this",
    `var o = {}, x = [5, "a"];
o[Symbol.iterator] = function (v) { this.v = v; this.w = x[1]; this.k = this.n = 3; this.k += 2; this.k++; [this.d] = [6]; };
o[Symbol.iterator](7); var out = o.v + o.w + o.k + o.n + o.d;`,
  ],
  [
    "a member's member under a user Symbol",
    `const s = Symbol("s"); const o = { c: { v: 4 } }; o.c[s] = function () { this.v = 5; }; o.c[s](); var out = "" + o.c.v;`,
  ],
])("agrees with node: %s", (_name, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut), 600000);

/** The type TypeScript gives each expression of `source`, and its diagnostics. */
function answers(source: string) {
  const { sourceFile, checker, diagnostics } = analyzeSource(source, "test.js", { allowJs: true });
  const types: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isExpression(node))
      types.push(`${node.getText()}: ${checker.typeToString(checker.getTypeAtLocation(node))}`);
    ts.forEachChild(node, visit);
  };
  sourceFile.statements.filter((statement) => !ts.isExportDeclaration(statement)).forEach(visit);
  return { types, diagnostics: diagnostics.map(({ code, start }) => `${code} at ${start}`) };
}

it.each([
  ITERATOR,
  `const o = {}; o[Symbol.iterator] = function () { this.a = 1; }; const f = o[Symbol.iterator];`,
  `const k = "x", o = {}; o[k] = function () { this.a = 1; }; const a = o.x;`,
])(
  "types and diagnoses a Script as the same Module: %#",
  (source) => {
    expect(answers(source)).toEqual(answers(`${source}\nexport {};`));
  },
  600000,
);

it("completes a source file once, whichever programs share it", () => {
  const file = ts.createSourceFile("a.js", ITERATOR, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  const options = { allowJs: true, noLib: true };
  const host = {
    ...ts.createCompilerHost(options),
    getSourceFile: (name: string) => (name === "a.js" ? file : undefined),
  };
  const member = (file.statements[1] as ts.ExpressionStatement).expression as ts.Expression & {
    readonly symbol: { readonly parent?: ts.Symbol };
  };
  programTypeChecker(ts.createProgram(["a.js"], options, host));
  const { parent } = member.symbol;
  expect(parent?.declarations).toEqual([file]);
  programTypeChecker(ts.createProgram(["a.js"], options, host));
  expect(member.symbol.parent).toBe(parent);
});

it("leaves a member inside a function and a Module alone", () => {
  const inFunction = `function f() { var o = {}; o[Symbol.iterator] = function () { this.i = 0; }; return o; }`;
  for (const source of [inFunction, `${ITERATOR}\nexport {};`]) {
    const { sourceFile } = analyzeSource(source, "test.js", { allowJs: true });
    const parents: unknown[] = [];
    const visit = (node: ts.Node): void => {
      const { symbol } = node as { readonly symbol?: { readonly escapedName: string; readonly parent?: ts.Symbol } };
      if (ts.isBinaryExpression(node) && symbol?.escapedName === "__computed") parents.push(symbol.parent?.flags);
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    expect(parents).toHaveLength(1);
    expect(parents[0]).not.toBe(ts.SymbolFlags.None);
  }
});

it("is the only place of src that takes a program's checker", () => {
  const root = join(import.meta.dirname, "../src");
  const takers = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts"))
    .filter((path) => readFileSync(join(root, path), "utf8").includes(".getTypeChecker()"));
  expect(takers).toEqual([join("checker", "program-type-checker.ts")]);
});
