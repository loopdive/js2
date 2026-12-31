// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9750) A variable's name in a JavaScript file means what TypeScript's checker says.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { ownChecker } from "../src/checker/own-checker.js";
import type { OwnProgram } from "../src/checker/source-program.js";
import { standaloneSourceAnalysis } from "../src/compiler/prepared-source-analysis.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { laneOptions } from "./helpers/backend-parity.js";

const PROGRAMS: Readonly<Record<string, string>> = {
  "blocks, loops and catch": `let x = 1; { const x = 2; use(x); } for (let x = 0; x < 1; x++) use(x);
    try { use(x); } catch (x) { use(x); } switch (x) { case 1: let x = 3; use(x); }
    function use(value) { return value; } export { x as y };`,
  "parameters do not see the body": `const x = 1; export function f(a = x, b = () => x, { c = a } = {}) { var x = 2; return a + b() + c + x; }`,
  "a computed name does not see the parameters": `const k = "a"; export const o = { [k](k) { return k; } }; export class C { [k](k) { return k; } }`,
  "names of function and class expressions": `const f = function g(n) { return n ? g(n - 1) : 0; }; const g = class D { static make() { return new D(); } }; export const out = [f, g];`,
  exports: `export var a = 1; export default function named() { return a + named.length; } export class B {} use(B, a); function use() { return arguments.length; }`,
  "leading underscores": `var __proto = 1; function __f() { return __proto; } export const r = __f();`,
  "a global script": `var shared = 1, name = 2; function read() { return shared + name; } function escape() { return read(); } escape();`,
};

/** (#9962) js2 takes the types out of it before it asks. */
const TYPED = `interface A { x: number } let count: number = 1; const step = <T,>(a: T, by = count): T => { count += by; return a; };
  class B<T> implements A { constructor(public x: number) {} static of(x: number): B<A> { return new B<A>(x); } }
  export function run(x: number): A { for (const y of [x]) step<number>(y as number); return B.of(x); }
  export { step as renamed, count, B }; export default step;`;

/** Names in an enum or a namespace mean its members before anything around it. */
const MEMBERS = `const A = "o", x = 9, q = 0; enum E { A = 1, B = A } enum E { C = A } namespace N { export const x = 1, Math = 2, q = 3; }
  namespace N { export const y = [x, Math, A]; } namespace M { const y = 2; export { y as x }; export const t = x; } export const all = [E, N, M, x];`;

const IMPORTS = `import { theirs as b, c } from "./n.js"; import d, * as all from "./n.js"; export const sum = [b, c, d, all]; export { b, c as e };`;

/** (#9801) `Promise` has several declarations, `WeakKey` no value, and the binder escapes `__proto__`. */
const GLOBALS = `const all = [Math, Number, NaN, Promise, globalThis, undefined]; function f() { return all[Math.floor(arguments[0])]; } export const none = [typeof WeakKey, typeof __proto__, typeof missing, f(1)];`;

/** A property of `exports` or `this` is no variable: these names stay globals. */
const EXPORTED_PROPERTIES = `function never() { exports.Set = 1; module.exports.Map = 2; } this.Math = 3; const all = [Set, Map, Math]; all.pop();`;

describe("names of variables", () => {
  it.each([
    ...Object.entries(PROGRAMS).map(([name, source]) => [name, "./m.js", source] as const),
    ["a TypeScript file", "./m.ts", TYPED],
    ["enums and namespaces", "./m.mts", MEMBERS],
    ["imports", "./m.js", IMPORTS],
    ["imports of a TypeScript file", "./m.ts", IMPORTS],
    [
      "names of another module",
      "./m.mjs",
      `const c = 4; export { "c" as d }; export { theirs as f, default } from "./n.js";`,
    ],
    ["globals", "./globals.js", GLOBALS],
    ["exports of an .mjs file", "./m.mjs", EXPORTED_PROPERTIES],
    ["exports of a .cjs file", "./m.cjs", EXPORTED_PROPERTIES],
  ])("%s", (_name, file, source) => {
    const files = { [file]: source, "./n.js": "export const theirs = 1; export let c = 2; export default theirs;" };
    const { entryFile, checker, program } = analyzeMultiSource(files, file, undefined, {
      ...standaloneSourceAnalysis(),
      findTypes: undefined,
      provenTypes: undefined,
      allowJs: true,
    });
    const names = ownChecker(program as OwnProgram, entryFile);
    const wrong: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        const where = `${node.text} in ${node.parent.getText()}`;
        const compare = (what: string, ask: (asked: ts.TypeChecker) => ts.Symbol | undefined): void => {
          const [own, theirs] = [ask(names), ask(checker)];
          if (own?.valueDeclaration !== theirs?.valueDeclaration || !own !== !theirs) wrong.push(`${what} ${where}`);
        };
        compare("symbol of", (asked) => asked.getSymbolAtLocation(node));
        if (ts.isExportSpecifier(node.parent)) {
          const specifier = node.parent;
          compare("exported", (asked) => asked.getExportSpecifierLocalTargetSymbol(specifier));
        } else if ((node.parent as { readonly name?: ts.Node }).name !== node)
          compare("resolved", (asked) => asked.resolveName(node.text, node, ts.SymbolFlags.Value, false));
      }
      ts.forEachChild(node, visit);
    };
    visit(entryFile);
    expect(wrong).toEqual([]);
  });
});

describe.each(["wasmgc", "linear"] as const)("a script's own declaration instead of a built-in's on %s", (backend) => {
  it.each([
    `function Array() { return { a: 1 }; } if (Array().a !== 1) throw 1;`,
    `function Set() { this.a = 1; } if (new Set().a !== 1) throw 1;`,
    `class Map { get() { return 9; } } if (new Map().get() !== 9) throw 1;`,
  ])("%s", async (source) => {
    const result = await compileMulti({ "main.js": source }, "main.js", {
      ...laneOptions(backend),
      allowJs: true,
      skipSemanticDiagnostics: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    expect(() => (exports.__module_init as (() => void) | undefined)?.()).not.toThrow();
  });
});
