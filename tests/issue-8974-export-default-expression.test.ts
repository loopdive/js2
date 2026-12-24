// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8974 — `export default <expression>` is evaluated at its statement whether or not a module reads it, and may define
// functions and classes. Only a value nobody can observe is left out.
import { describe, expect, it } from "vitest";
import {
  modulesAgreeWithNode,
  modulesFailAsInNode,
  modulesRefusal,
  typedModulesAnswer,
  type ModuleFiles,
} from "./helpers/prepared-module-agreement.js";

const PROGRAMS: Readonly<Record<string, ModuleFiles>> = {
  "an arrow function": {
    "lib.mjs": `export default (x) => x + 1;`,
    "entry.mjs": `import f from "./lib.mjs"; var out = String(f(1));`,
  },
  "a function expression, named `default`": {
    "lib.mjs": `export default (function () { return 7; });`,
    "entry.mjs": `import f from "./lib.mjs"; var out = String(f() + f.name + f.length);`,
  },
  "an unread function beside another export": {
    "lib.mjs": `export const f = (x) => x; export default (x) => x;`,
    "entry.mjs": `import { f } from "./lib.mjs"; var out = String(f(1));`,
  },
  "a function read off the namespace": {
    "lib.mjs": `export const f = (x) => x; export default (x) => x;`,
    "entry.mjs": `import * as ns from "./lib.mjs"; var out = String(ns.f(1) + ns.default(2));`,
  },
  "an unread call with an effect": {
    "lib.mjs": `let c = 0; export function get() { return c; } export default (() => { c = 5; return 1; })();`,
    "entry.mjs": `import { get } from "./lib.mjs"; var out = String(get());`,
  },
  "an assignment": {
    "lib.mjs": `let c = 0; export function get() { return c; } export default (c = 5);`,
    "entry.mjs": `import d, { get } from "./lib.mjs"; var out = String(get() + ":" + d);`,
  },
  "an object with methods, an accessor, an arrow and a class": {
    "lib.mjs": `let n = 0; export default { inc() { return ++n; }, get n() { return n; }, f: () => n, C: class { m() { return 3; } } };`,
    "entry.mjs": `import o from "./lib.mjs"; o.inc(); var out = String([o.n, o.f(), new o.C().m(), o.f.name].join());`,
  },
  "a class expression, named `default`": {
    "lib.mjs": `export default (class { m() { return 3; } });`,
    "entry.mjs": `import C from "./lib.mjs"; var out = String(new C().m() + C.name);`,
  },
  "the object a function call answers": {
    "lib.mjs": `export default (function () { var p = 2; return { p: p, g: function () { return p * 2; } }; })();`,
    "entry.mjs": `import o from "./lib.mjs"; var out = String(o.p + ":" + o.g());`,
  },
  "a default import passed on by name and as the default": {
    "a.mjs": `export default (function E() { this.v = 1; });`,
    "lib.mjs": `import E from "./a.mjs"; export { E }; export default E;`,
    "entry.mjs": `import E, { E as F } from "./lib.mjs"; var out = String(new E().v + ":" + (E === F));`,
  },
  "an awaited `new` with a function argument": {
    "entry.mjs": `var out = "1"; export default await new Promise(function (res, rej) { res(1); });`,
  },
  "an awaited function": { "entry.mjs": `var out = "1"; export default await function () {};` },
  "an awaited call of an arrow": { "entry.mjs": `var out = "1"; export default await (() => 1)();` },
  "the entry's own default function": { "entry.mjs": `var out = "1"; export default () => 2;` },
  "an arrow over a module binding": {
    "lib.mjs": `const m = new Map(); export default (k) => { m.set(k, m.size); return m.size; };`,
    "entry.mjs": `import f from "./lib.mjs"; f(1); var out = String(f(2));`,
  },
  "a generator expression": {
    "lib.mjs": `export default (function* () { yield 1; yield 2; });`,
    "entry.mjs": `import g from "./lib.mjs"; var out = String([...g()].join());`,
  },
  "an async arrow": {
    "lib.mjs": `export default async () => 1;`,
    "entry.mjs": `import g from "./lib.mjs"; var out = String(g() instanceof Promise);`,
  },
  "statement order, evaluated once": {
    "lib.mjs": `export const log = []; log.push("a"); export default log.push("b"); log.push("c");`,
    "entry.mjs": `import d, { log } from "./lib.mjs"; import e from "./lib.mjs"; var out = log.join() + d + e;`,
  },
  "an unread function in a module on an import cycle": {
    "a.mjs": `import { g } from "./b.mjs"; export function k() { return g(); } export default 1;`,
    "b.mjs": `import { k } from "./a.mjs"; export function g() { return 5; } export function z() { return k(); }
export default () => 3;`,
    "entry.mjs": `import { k } from "./a.mjs"; var out = String(k());`,
  },
  "an unread function whose body has no lowering": {
    "lib.mjs": `export let k = 1; export default () => import.meta.url;`,
    "entry.mjs": `import { k } from "./lib.mjs"; var out = String(k);`,
  },
};

describe("#8974 export default <expression>", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_, files) => modulesAgreeWithNode(files), 120_000);

  it("one that throws ends the program, a BigInt's `+` included", async () => {
    for (const value of ["null.x", "+1n"])
      await modulesFailAsInNode({
        "lib.mjs": `console.log("before"); export default ${value};`,
        "entry.mjs": `import "./lib.mjs"; console.log("no");`,
      });
  }, 120_000);

  it("refuses a read of a name whose `var` is initialized after the statement", async () => {
    const entry = `import d from "./lib.mjs"; var out = String(d);`;
    const files = { "lib.mjs": `export default x; var x = 1;`, "entry.mjs": entry };
    expect(await modulesRefusal(files)).toContain("whose binding is written");
  });

  it("a function under a TypeScript cast is named `default`", async () => {
    const entry = `import f from "./lib.js"; import C from "./c.js"; var out = f.name + ":" + C.name;`;
    const files = { "lib.ts": `export default (function () {}) as any;`, "c.ts": `export default (class {}) as any;` };
    await typedModulesAnswer({ ...files, "entry.ts": entry }, "default:default");
  }, 120_000);
});
