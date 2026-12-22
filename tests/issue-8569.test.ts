// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8569 — the top-level bindings of a module that imports other modules on the Prepared whole-program path: they have
// the homes a leaf module's have, unless a module on an import cycle may read them before the module's prologue ran.
import { describe, expect, it } from "vitest";
import { modulesAgreeWithNode, modulesRefusal } from "./helpers/prepared-module-agreement.js";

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
