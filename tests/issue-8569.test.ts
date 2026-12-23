// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8569 — the top-level bindings of a module that imports other modules on the Prepared whole-program path: they have
// the homes a leaf module's have, unless a module on an import cycle may read them before the module's prologue ran.
import { describe, expect, it } from "vitest";
import { modulesAgreeWithNode, modulesRefusal, typedModulesAnswer } from "./helpers/prepared-module-agreement.js";

const LEAF = `export function read(o) { return o.x; } export var count = 0; export function bump() { count += 1; }`;

describe("#8569 top-level bindings of an importing module", { timeout: 240_000 }, () => {
  it("homes an entry's var, let, const and function values", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import { read, count, bump } from "./leaf.mjs";
        function kind() { return typeof v; } var before = kind();
        var v = { x: 1 }; let l = { x: 2 }; const c = [3, 4];
        if (read(v) === 1) { var nested = { x: 5 }; }
        var alias = kind; bump();
        var out = before + kind() + read(l) + c[1] + read(nested) + (alias === kind) + count;`,
    });
  });

  it("homes the bindings of a module in the middle of a diamond", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "left.mjs": `import { read, bump } from "./leaf.mjs"; bump();
        var state = { x: 10 }; export function left() { state.x += 1; return read(state); }`,
      "right.mjs": `import { bump, count } from "./leaf.mjs"; bump();
        let seen = [count]; export function right() { return seen[0]; }`,
      "entry.mjs": `import { left } from "./left.mjs"; import { right } from "./right.mjs";
        import { count } from "./leaf.mjs";
        var parts = [left(), left(), right(), count]; var out = parts.join();`,
    });
  });

  it("throws a ReferenceError for a let and a const read before their declarations ran", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import { read } from "./leaf.mjs";
        function name(f) { try { return String(f()); } catch (e) { return e.name; } }
        function early() { return l; } function late() { return c; }
        var out = name(early) + name(late); let l = { x: 1 }; const c = { x: 2 };
        out += read(early()) + read(late());`,
    });
  });

  it("homes the exported bindings of an importing entry", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "entry.mjs": `import { read } from "./leaf.mjs"; import { box as self } from "./entry.mjs";
        var early = typeof self + scalar; export var box = { x: 7 }; export let list = [1, 2]; export var scalar = 23;
        var out = early + read(self) + list.length + scalar;`,
    });
  });

  it("homes an entry that imports itself", async () => {
    await modulesAgreeWithNode({
      "entry.mjs": `import { f as g } from "./entry.mjs"; export function f() { return typeof o; }
        var before = g(); var o = { x: 1 }; var out = before + g();`,
    });
  });

  const NAME = "function name(f) { try { return String(f()); } catch (e) { return e.name; } }";

  it("throws a ReferenceError for a module's own default export read before its statement", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "middle.mjs": `import { count } from "./leaf.mjs"; import own from "./middle.mjs"; ${NAME}
        function read() { return own; } export var early = name(read) + name(() => own.x);
        export default { x: count }; export var late = name(() => read().x);`,
      "entry.mjs": `import { count } from "./leaf.mjs"; import { early, late } from "./middle.mjs";
        import own from "./entry.mjs"; import * as self from "./entry.mjs"; ${NAME}
        var out = early + late + name(() => own) + name(() => self.default);
        export default count + 4; out += name(() => own + self.default);`,
    });
  });

  it("reads undefined from a module's own exported var before its initializer", async () => {
    await modulesAgreeWithNode({
      "leaf.mjs": LEAF,
      "middle.mjs": `import { count } from "./leaf.mjs"; import * as self from "./middle.mjs";
        function kind() { return typeof self.n; } export var early = kind() + self.n; export var n = 5 + count;
        export var late = kind() + self.n;`,
      "entry.mjs": `import { early, late } from "./middle.mjs"; import * as self from "./entry.mjs";
        var out = early + late + self.n; export var n = 3; out += self.n;`,
    });
  });

  it.each([
    ["n++", "an exported number"],
    ["--o", "an exported object"],
    ["c += 1", "an exported const"],
    ["f++", "an exported function"],
    ["d -= 1", "a default export"],
    ["[n] = [1]", "a pattern target"],
    ["n = 2", "a plain assignment"],
  ])("refuses `%s`, a write to an imported binding: %s", async (write) => {
    const refusal = await modulesRefusal({
      "leaf.mjs": `export var n = 1; export var o = { x: 1 }; export const c = { x: 1 }; export function f() {} export default 4;`,
      "entry.mjs": `import d, { n, o, c, f } from "./leaf.mjs"; var out = "no";
        try { ${write}; } catch (e) { out = e.name; }`,
    });
    expect(refusal).toContain("writes an import binding");
  });

  it.each([
    [`import { nope } from "./leaf.mjs";`, "import of nope resolves to no binding (missing)"],
    [`import nope from "./leaf.mjs";`, "import of nope resolves to no binding (missing)"],
    [`import "./missing.mjs";`, "export of nope resolves to no binding (missing)"],
    [`import "./ambiguous.mjs";`, "export of x resolves to no binding (ambiguous)"],
    [`import { x } from "./stars.mjs";`, "import of x resolves to no binding (ambiguous)"],
  ])("refuses a name that does not link: %s", async (head, refusal) => {
    const files = {
      "leaf.mjs": `export var x = 1;`,
      "other.mjs": `export var x = 2;`,
      "stars.mjs": `export * from "./leaf.mjs"; export * from "./other.mjs";`,
      "missing.mjs": `export { nope } from "./leaf.mjs";`,
      "ambiguous.mjs": `export { x } from "./stars.mjs";`,
      "entry.mjs": `${head} var out = "ran";`,
    };
    const reached = Object.entries(files).filter(
      ([name]) => name === "entry.mjs" || head.includes(name) || (name !== "missing.mjs" && name !== "ambiguous.mjs"),
    );
    expect(await modulesRefusal(Object.fromEntries(reached) as typeof files)).toContain(refusal);
  });

  it("names the file of a re-export that does not link, although its module runs no code", async () => {
    expect(
      await modulesRefusal({
        "c.mjs": `export var x = 1;`,
        "b.mjs": `export { nope } from "./c.mjs";`,
        "entry.mjs": `import "./b.mjs"; var out = "ran";`,
      }),
    ).toContain("b.mjs: export of nope resolves to no binding (missing)");
  });

  const TYPES = `export interface T { a: number } export const v = 1;`;
  it.each([
    [`import { T, v } from "./barrel.ts";`, `export type { T } from "./types.ts"; export { v } from "./types.ts";`],
    [`import { T, v } from "./barrel.ts";`, `export { type T, v } from "./types.ts";`],
    [`import { T, v } from "./barrel.ts";`, `interface T { a: number } const v = 1; export { type T, v };`],
    [`import { T, v } from "./barrel.ts";`, `export type * from "./types.ts"; export { v } from "./types.ts";`],
    [`import T, { v } from "./barrel.ts";`, `export default interface T { a: number } export const v = 1;`],
    [`import { T, v } from "./barrel.ts";`, `export interface T { a: number } export const T = 1; export const v = T;`],
  ])("links an ordinary import of a type: %s of %s", async (head, barrel) => {
    const entry = `${head} var out = String(v);`;
    await typedModulesAnswer({ "types.ts": TYPES, "barrel.ts": barrel, "entry.ts": entry }, "1");
  });

  it("refuses the bindings of a module on a cycle, and of a module reached from one", async () => {
    const ring = `import { back } from "./entry.mjs"; import { d } from "./dep.mjs"; back(d());
      export function a() { return 1; }`;
    expect(
      await modulesRefusal({
        "a.mjs": ring,
        "dep.mjs": `import { one } from "./one.mjs"; export function d() { return one(); }`,
        "one.mjs": `export function one() { return 1; }`,
        "entry.mjs": `import { a } from "./a.mjs"; export function back(x) { return typeof o + x; }
          var o = { x: a() };`,
      }),
    ).toContain("module binding o has no exact typed storage: not-direct");
    expect(
      await modulesRefusal({
        "a.mjs": ring,
        "dep.mjs": `import { one } from "./one.mjs"; var o = { x: one() }; export function d() { return o.x; }`,
        "one.mjs": `export function one() { return 1; }`,
        "entry.mjs": `import { a } from "./a.mjs"; export function back(x) { return x; } a();`,
      }),
    ).toContain("module binding o has no exact typed storage: not-direct");
  });
});
