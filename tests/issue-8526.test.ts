// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8526) A JS file that stores a function writing `this.x` under a Symbol, in a container without a symbol of its own:
// TypeScript 5.9.3's checker crashes on it.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { programTypeChecker } from "../src/checker/program-type-checker.js";
import { compile, compileFiles } from "../src/index.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const ITERATOR = `var o = { i: 0, next: function () { return { value: this.i, done: this.i++ >= 2 }; } };
o[Symbol.iterator] = function () { this.i = 0; return this; };`;

// The ordinary pipeline, first: `agreesWithNode` blocks it for the rest of the file.
it("compiles a class's static block", async () => {
  const source = `class C { static { const o = { i: 0 }; o[Symbol.iterator] = function () { this.i = 4; }; } }`;
  expect((await compile(source, { fileName: "test.js", allowJs: true })).success).toBe(true);
}, 600000);

it("compiles a CommonJS file that writes the member before its first export", async () => {
  const directory = mkdtempSync(join(tmpdir(), "issue-8526-"));
  const file = join(directory, "a.js");
  writeFileSync(file, `${ITERATOR}\nexports.o = o;`);
  const { success } = await compileFiles(file, { allowJs: true });
  rmSync(directory, { recursive: true });
  expect(success).toBe(true);
}, 600000);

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

/** A program of `file` alone, whose checker is taken. */
function checked(file: ts.SourceFile): void {
  const options = { allowJs: true, noLib: true };
  const getSourceFile = (name: string) => (name === file.fileName ? file : undefined);
  programTypeChecker(ts.createProgram([file.fileName], options, { ...ts.createCompilerHost(options), getSourceFile }));
}

const jsFile = (source: string): ts.SourceFile =>
  ts.createSourceFile("a.js", source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);

it("completes a source file once, whichever programs share it", () => {
  const file = jsFile(ITERATOR);
  const member = (file.statements[1] as ts.ExpressionStatement).expression as ts.Expression & {
    readonly symbol: { readonly parent?: ts.Symbol };
  };
  checked(file);
  const { parent } = member.symbol;
  expect(parent?.declarations).toEqual([file]);
  checked(file);
  expect(member.symbol.parent).toBe(parent);
});

it("walks an expression of any depth", () => {
  expect(() => checked(jsFile(`var y = ${"1 + ".repeat(20000)}1;`))).not.toThrow();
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

it("comes before every question src asks TypeScript's checker", () => {
  const root = join(import.meta.dirname, "../src");
  const sources = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".ts"));
  const callers = (method: string) =>
    sources.filter((path) => readFileSync(join(root, path), "utf8").includes(`.${method}(`)).sort();
  expect(callers("getTypeChecker")).toEqual([
    join("checker", "program-type-checker.ts"),
    join("checker", "source-program.ts"),
    join("reach", "package-reach.ts"),
  ]);
  expect(callers("getSemanticDiagnostics")).toEqual([
    join("checker", "index.ts"),
    join("checker", "source-program.ts"),
    join("shared", "typescript-syntax.ts"),
  ]);
});
