// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8828 — the Prepared whole-program path evaluates modules in the order of ECMA-262 §16.2.1.6.1.3.1: the requested
// modules in source order, depth first, each after its own requests, on import cycles too. A read that this order puts
// before the exporting module has run is a ReferenceError or refused by name, never the empty storage.
import { describe, expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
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

  it("a type-only import requests nothing", async () => {
    await typedModulesAnswer(
      {
        "a-log.ts": `let log = ""; export function note(name: string) { log += name; } export function noted() { return log; }`,
        "z.ts": `import { note } from "./a-log.ts"; export interface T { a: number } note("z");`,
        "c.ts": `import { note } from "./a-log.ts"; note("c");`,
        "entry.ts": `import { noted } from "./a-log.ts"; import type { T } from "./z.ts"; import "./c.ts"; import "./z.ts";
          var out = noted();`,
      },
      "cz",
    );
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
    buildIrUnitInventory(sources, { entrySource: sources[0]!, evaluationOrder }).sources.map((row) => row.sourceKey);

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
