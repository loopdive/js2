// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8828 — the Prepared whole-program path evaluates modules in the order of ECMA-262 §16.2.1.6.1.3.1: the requested
// modules in source order, depth first, each after its own requests, on import cycles too. A read that this order puts
// before the exporting module has run is a ReferenceError or refused by name, never the empty storage.
import { describe, expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import { moduleRequests } from "../src/ir/modules/module-requests.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import {
  type ModuleFiles,
  modulesAgreeWithNode,
  modulesRefusal,
  typedModulesAnswer,
} from "./helpers/prepared-module-agreement.js";

/** A module that notes its name, after the given head. `a-log` sorts first and is asked for first. */
const notes = (name: string, head = "") => `import { log } from "./a-log.mjs"; ${head} log.push("${name}");`;
const LOG = `export const log = [];`;
const entry = (head: string) => `import { log } from "./a-log.mjs"; ${head} var out = log.join();`;

describe("#8828 evaluation order of an acyclic graph", { timeout: 240_000 }, () => {
  it.each<[string, ModuleFiles]>([
    [
      "side-effect imports, not in the order of their names",
      { "z.mjs": notes("z"), "c.mjs": notes("c"), "entry.mjs": entry(`import "./z.mjs"; import "./c.mjs";`) },
    ],
    [
      "a diamond, and a module requested twice",
      {
        "z.mjs": notes("z", `import "./shared.mjs";`),
        "c.mjs": notes("c", `import "./shared.mjs"; import "./b.mjs";`),
        "b.mjs": notes("b"),
        "shared.mjs": notes("shared"),
        "entry.mjs": entry(`import "./z.mjs"; import "./c.mjs"; import "./b.mjs"; import "./z.mjs";`),
      },
    ],
    [
      "every form of re-export at its place among the imports",
      {
        "z.mjs": notes("z", `export const z = 1;`),
        "y.mjs": notes("y", `export const y = 1;`),
        "c.mjs": notes("c", `export const c = 1;`),
        "b.mjs": notes("b", `export const b = 1;`),
        "middle.mjs": `export * from "./z.mjs"; import "./y.mjs"; export { c } from "./c.mjs"; import { b } from "./b.mjs";`,
        "entry.mjs": entry(`import { z, c } from "./middle.mjs";`),
      },
    ],
    [
      "a deep graph",
      {
        "z.mjs": notes("z", `import "./y.mjs"; import "./b.mjs";`),
        "y.mjs": notes("y", `import "./x.mjs";`),
        "x.mjs": notes("x", `import "./b.mjs";`),
        "b.mjs": notes("b"),
        "c.mjs": notes("c", `import "./w.mjs"; import * as ns from "./d.mjs";`),
        "w.mjs": notes("w"),
        "d.mjs": notes("d", `export const d = 1;`),
        "entry.mjs": entry(`import "./z.mjs"; import "./c.mjs";`),
      },
    ],
  ])("%s", async (_label, files) => {
    await modulesAgreeWithNode({ "a-log.mjs": LOG, ...files });
  });

  const T = `export interface T { a: number }`;
  const Q = `export const q: number = 1;`;
  /** `z` runs before `c` only if the head, which names it first, requests it. */
  it.each([
    ["import type", T, `import type { T } from "./z.ts"; type U = T;`, "cz"],
    ["a name used as a type", T, `import { T } from "./z.ts"; type U = T;`, "cz"],
    ["an inline type name", T, `import { type T } from "./z.ts"; type U = T;`, "cz"],
    ["a default interface", `interface D { a: number } export default D;`, `import D from "./z.ts"; type U = D;`, "cz"],
    ["a namespace used in types", T, `import * as N from "./z.ts"; type U = N.T;`, "cz"],
    ["a value in a type-level typeof", Q, `import { q } from "./z.ts"; type U = typeof q;`, "cz"],
    ["a value no code uses", Q, `import { q } from "./z.ts";`, "cz"],
    ["a value a parameter shadows", Q, `import { q } from "./z.ts"; function f(q: number): number { return q; }`, "cz"],
    ["no names", T, `import {} from "./z.ts";`, "cz"],
    ["export type", T, `export type { T } from "./z.ts";`, "cz"],
    ["an inline type re-export", T, `export { type T } from "./z.ts";`, "cz"],
    ["a re-exported interface", T, `export { T } from "./z.ts";`, "cz"],
    ["a side-effect import", T, `import "./z.ts";`, "zc"],
    ["export *", T, `export * from "./z.ts";`, "zc"],
    ["a value in a shorthand", Q, `import { q } from "./z.ts"; const o = { q };`, "zc"],
  ])("a TypeScript file requests a module for %s as tsc does", async (_label, declaration, head, order) => {
    const log = `let log = ""; export function note(name: string) { log += name; } export function noted() { return log; }`;
    const noting = (name: string) => `import { note } from "./a-log.ts"; note("${name}");`;
    await typedModulesAnswer(
      {
        "a-log.ts": log,
        "z.ts": `${declaration} ${noting("z")}`,
        "c.ts": noting("c"),
        "entry.ts": `import { noted } from "./a-log.ts"; ${head} import "./c.ts"; import "./z.ts"; var out = noted();`,
      },
      order,
    );
  });
});

/** What tsc emits for `head`, which imports from `z`, and what `moduleRequests` says of it. */
function requestsOf(head: string): { readonly emitted: string[]; readonly requested: string[] } {
  const files = new Map([
    [
      "/r/z.ts",
      `export interface T { a: number } export const q = "q"; export class C { a = 1; } export function f() {}`,
    ],
    ["/r/mid.ts", `export type { C } from "./z.ts";`],
    ["/r/m.ts", `${head} export {};`],
  ]);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    noLib: true,
  };
  const host = ts.createCompilerHost(options, true);
  host.fileExists = (file) => files.has(file);
  host.directoryExists = () => true;
  host.getSourceFile = (file, target) =>
    files.has(file) ? ts.createSourceFile(file, files.get(file)!, target, true) : undefined;
  const program = () => ts.createProgram([...files.keys()], options, host);
  const specifiers = (statements: readonly ts.Statement[]) =>
    statements.flatMap((node) => {
      const specifier = (node as ts.ImportDeclaration | ts.ExportDeclaration).moduleSpecifier;
      return specifier ? [(specifier as ts.StringLiteral).text] : [];
    });
  // A program of its own: the emitter's check leaves marks in the checker.
  const asked = program();
  let output = "";
  const emitting = program();
  emitting.emit(emitting.getSourceFile("/r/m.ts"), (_file, text) => (output = text));
  const requests = moduleRequests(asked.getTypeChecker());
  return {
    emitted: specifiers(ts.createSourceFile("m.js", output, ts.ScriptTarget.ES2022, true).statements),
    requested: specifiers(asked.getSourceFile("/r/m.ts")!.statements.filter(requests)),
  };
}

describe("#8828 the requests of a TypeScript file", { timeout: 60_000 }, () => {
  it.each([
    [`import { C } from "./z.ts"; let c: C;`, 0],
    [`import { C } from "./z.ts"; class K implements C { a = 1; }`, 0],
    [`import { C } from "./z.ts"; declare class K extends C {}`, 0],
    [`import { C } from "./z.ts"; class K extends C {}`, 1],
    [`import { C } from "./z.ts"; ({}) instanceof C;`, 1],
    [`import { T, q } from "./z.ts"; let t: T; q;`, 1],
    [`import { q } from "./z.ts"; ({ q: 1 }).q;`, 0],
    [`import { q } from "./z.ts"; if (false) q;`, 1],
    [`import { q } from "./z.ts"; interface I { [q]: number }`, 1],
    [`import { q } from "./z.ts"; export { q };`, 1],
    [`import { T } from "./z.ts"; export { T };`, 0],
    [`import { q } from "./z.ts"; export type { q };`, 0],
    [`import { q } from "./z.ts"; export default q;`, 1],
    [`import { f } from "./z.ts"; type R = typeof f; f\`x\`;`, 1],
    [`import * as N from "./z.ts"; class K extends N.C {}`, 1],
    [`import * as N from "./z.ts"; let c: N.C;`, 0],
    [`import * as N from "./z.ts"; import Q = N.C; let c: Q;`, 0],
    [`import * as N from "./z.ts"; import Q = N.C; new Q();`, 1],
    [`import { C } from "./z.ts"; import Q = C; import R = Q; new R();`, 1],
    [`import * as N from "./z.ts"; export import Q = N.C;`, 1],
    [`export { C } from "./z.ts";`, 1],
    [`export { C } from "./mid.ts";`, 0],
    [`export {} from "./z.ts";`, 0],
    [`export * as N from "./z.ts";`, 1],
    [`export type * as N from "./z.ts";`, 0],
    [`import { x } from "elsewhere"; x;`, 1],
    [`export { x } from "elsewhere";`, 1],
  ])("%s", async (head, count) => {
    await yieldToRpc();
    const { emitted, requested } = requestsOf(head);
    expect(requested).toEqual(emitted);
    expect(requested).toHaveLength(count);
  });
});

describe("#8828 evaluation order of an import cycle", { timeout: 240_000 }, () => {
  it.each<[string, ModuleFiles]>([
    [
      "the example of #8616",
      {
        "x.mjs": notes("x", `import { k } from "./y.mjs"; import "./dep.mjs"; export function back() {}`),
        "y.mjs": notes("y", `import { back } from "./x.mjs"; export function k() {}`),
        "dep.mjs": notes("dep"),
        "entry.mjs": entry(`import "./x.mjs";`),
      },
    ],
    [
      "two cycles with a shared module",
      {
        "x.mjs": notes("x", `import "./y.mjs"; import "./shared.mjs";`),
        "y.mjs": notes("y", `import "./x.mjs";`),
        "b.mjs": notes("b", `import "./c.mjs"; import "./shared.mjs";`),
        "c.mjs": notes("c", `import "./b.mjs";`),
        "shared.mjs": notes("shared"),
        "entry.mjs": entry(`import "./x.mjs"; import "./b.mjs";`),
      },
    ],
    [
      "modules reached from a cycle",
      {
        "x.mjs": notes("x", `import "./y.mjs"; import "./t.mjs";`),
        "y.mjs": notes("y", `import "./x.mjs"; import "./s.mjs";`),
        "s.mjs": notes("s", `import "./r.mjs";`),
        "r.mjs": notes("r"),
        "t.mjs": notes("t", `import "./q.mjs";`),
        "q.mjs": notes("q"),
        "entry.mjs": entry(`import "./x.mjs";`),
      },
    ],
  ])("%s", async (_label, files) => {
    await modulesAgreeWithNode({ "a-log.mjs": LOG, ...files });
  });

  /** `y` runs before `x` and `dep`, and calls `x`'s function, which reads `dep`'s `d`. */
  const early = (dep: string, read = "d", importOfDep = `import { d } from "./dep.mjs";`): ModuleFiles => ({
    "x.mjs": `import { early } from "./y.mjs"; ${importOfDep}
      export function back() { return String(${read}); } export function result() { return early + back(); }`,
    "y.mjs": `import { back } from "./x.mjs"; function name(f) { try { return f(); } catch (e) { return e.name; } }
      export const early = name(() => back());`,
    "dep.mjs": dep,
    "entry.mjs": `import { result } from "./x.mjs"; var out = result();`,
  });

  it.each([
    ["let", `export let d = 5;`],
    ["const", `export const d = 5;`],
    ["const string", `export const d = "5";`],
    ["const object", `export const d = [5];`],
  ])("throws a ReferenceError for an early read of a %s", async (_kind, dep) => {
    await modulesAgreeWithNode(early(dep));
  });

  /** `x` names `y` in types alone, so no cycle is left and `x` runs first; taken for one, `f` would read `V` early. */
  it.each([
    ["import type", `import type { B } from "./y.ts";`],
    ["a name used as a type", `import { B } from "./y.ts";`],
    ["an inline type name", `import { type B } from "./y.ts";`],
    ["a default interface", `import B from "./y.ts";`],
    ["a namespace used in types", `import * as N from "./y.ts"; type B = N.B;`],
    ["a value in a type-level typeof", `import { q } from "./y.ts"; type B = typeof q;`],
    ["an inline type re-export", `export { type B } from "./y.ts"; type B = number;`],
  ])("is no cycle where a module names the other for types: %s", async (_label, head) => {
    for (const kind of ["const", "var"])
      await typedModulesAnswer(
        {
          "x.ts": `${head} export ${kind} V: number = 5; export interface A { b?: B } export function f(): number { return V; }`,
          "y.ts": `import { f, A } from "./x.ts"; export interface B { a?: A } export default B; export const q: number = f();`,
          "entry.ts": `import { V } from "./x.ts"; import { q } from "./y.ts"; var out = String(q + V);`,
        },
        "10",
      );
  });

  it("calls a function of a module that has not run", async () => {
    await modulesAgreeWithNode(
      early(`let n = 5; export function d(x) { return x ? n : 7; }`, "d(0) + d(typeof early)"),
    );
  });

  const REFUSAL = "is read in code that may run before its module has run (an import cycle, #8616)";
  it.each([
    ["an exported number", early(`export var d = 5;`)],
    ["an exported object", early(`export var d = [5];`)],
    ["through a re-export", early(`export { d } from "./var.mjs";`), `export var d = 5;`],
    ["through a function of its module", early(`var n = 5; export function d() { return n; }`, "d()")],
    [
      "through a namespace import's function",
      early(`var n = 5; export function d() { return n; }`, "ns.d()", `import * as ns from "./dep.mjs";`),
    ],
    ["by an update", early(`var n = 5; export function d() { return n++; }`, "d()")],
  ])("refuses an early read of a var: %s", async (_label, files, leaf = `export {};`) => {
    expect(await modulesRefusal({ ...files, "var.mjs": leaf } as ModuleFiles)).toContain(REFUSAL);
  });

  it.each([
    ["called by an earlier module", `var d = 5;`, `back()`],
    ["called by its own module first", `const first = back(); var d = 5;`, `1`],
    ["in top-level code", `const first = d; var d = 5;`, `1`],
  ])("refuses an early read of a var of a module on the cycle: %s", async (_label, code, call) => {
    const files: ModuleFiles = {
      "x.mjs": `import { early } from "./y.mjs"; export function back() { return d; } ${code}`,
      "y.mjs": `import { back } from "./x.mjs"; export const early = ${call};`,
      "entry.mjs": `import "./x.mjs"; import { early } from "./y.mjs"; var out = String(early);`,
    };
    expect(await modulesRefusal(files)).toContain(REFUSAL);
  });

  const D = `export function d(x) { return x + 1; }`;
  /** The function's value has a home in each; a direct call runs its body and does not read it. */
  it.each([
    ["a property", `d.version = 5;`],
    ["an array", `export const all = [d];`],
    ["a default export", `export default { d };`],
    ["a const", `export const e = d;`],
    ["a callback", `[1].map(d);`],
    ["a prototype", `export function K() {} K.prototype.d = d;`],
  ])("calls a function early whose value is used elsewhere: %s", async (_label, use) => {
    await modulesAgreeWithNode(early(`${D} ${use}`, "d(1)"));
  });

  it("calls a function early through a namespace import whose value is used elsewhere", async () => {
    await modulesAgreeWithNode(early(`${D} d.version = 5;`, "ns.d(1)", `import * as ns from "./dep.mjs";`));
  });

  it.each([
    ["of a reassigned function", `${D} d = (x) => x + 10;`, "d(1)"],
    ["with a spread argument", `${D} d.version = 5;`, "d(...[1])"],
    ["by an optional call", `${D} d.version = 5;`, "d?.(1)"],
    ["by a method of the function", `${D} d.version = 5;`, "d.call(null, 1)"],
    ["after a direct call", `${D} d.version = 5;`, "d(1) + d.version"],
    ["in its own body", `export function d(x) { return d.version; } d.version = 5;`, "d(1)"],
    ["of a function with a receiver", `export function d(x) { return this ? 0 : x; } d.version = 5;`, "d(1)"],
    [
      "for its arguments object",
      `export function d(x) { const a = arguments; return a.length; } d.version = 5;`,
      "d(1)",
    ],
    ["held in a var", `${D} export var e = d;`, "e(1)", `import { e } from "./dep.mjs";`],
  ])("refuses an early call that reads a function's value: %s", async (_label, dep, read, importOfDep?: string) => {
    expect(await modulesRefusal(early(dep, read, importOfDep))).toContain(REFUSAL);
  });

  it("throws a ReferenceError for an early call of a function value held in a const", async () => {
    await modulesAgreeWithNode(early(`${D} export const e = d;`, "e(1)", `import { e } from "./dep.mjs";`));
  });

  it("keeps a var on a cycle that is read only after its module has run", async () => {
    await modulesAgreeWithNode({
      "x.mjs": `import { twice } from "./y.mjs"; import { unit } from "./dep.mjs"; var count = 1;
        export function bump() { count += unit; return count; } 
        export function result() { return String(twice() * 100 + bump()); }`,
      "y.mjs": `import { bump } from "./x.mjs"; export function twice() { bump(); return bump(); }`,
      "dep.mjs": `export var unit = 2;`,
      "entry.mjs": `import { result } from "./x.mjs"; var out = result();`,
    });
  });
});

describe("#8828 the inventory's order", () => {
  const source = (name: string, text: string) => ts.createSourceFile(`/r/${name}`, text, ts.ScriptTarget.ES2022, true);
  const keys = (sources: ts.SourceFile[], evaluationOrder: boolean) =>
    buildIrUnitInventory(sources, {
      entrySource: sources[0]!,
      requestsModule: evaluationOrder ? () => true : undefined,
    }).sources.map((row) => row.sourceKey);

  it("follows the requests only where the caller asks, whatever order the sources are given in", () => {
    const main = source("main.js", `import "./z.js"; import "./c.js";`);
    const others = [source("c.js", ``), source("z.js", ``), source("a.js", `import "./c.js";`)];
    for (const rest of [others, [...others].reverse()]) {
      expect(keys([main, ...rest], true)).toEqual(["z.js", "c.js", "main.js", "a.js"]);
      expect(keys([main, ...rest], false)).toEqual(["c.js", "a.js", "z.js", "main.js"]);
    }
  });

  it("keeps the canonical order beside a Script entry, which requests nothing", () => {
    const sources = [source("main.js", `f();`), source("z.js", ``), source("a.js", `function f() {}`)];
    expect(keys(sources, true)).toEqual(keys(sources, false));
  });
});
