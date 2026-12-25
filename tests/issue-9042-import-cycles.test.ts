// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9042) Modules on an import cycle: a module reads the others' bindings before and after they are initialized.
// Before that a `var` is undefined, a function exists, and a `let`, `const`, class or default export throws.
import { describe, expect, it } from "vitest";
import {
  modulesAgreeWithNode,
  modulesPrintAsNode,
  modulesRefusal,
  typedModulesAnswer,
  type ModuleFiles,
} from "./helpers/prepared-module-agreement.js";

const PROGRAMS: Record<string, ModuleFiles> = {
  "objects and closures": {
    "a.mjs": `import { b, bf } from "./b.mjs"; export const a = { v: 1 }; export var av = (x) => [x, bf(x)]; export let count = 0; export function bump() { count++; return b.w; }`,
    "b.mjs": `import { a, av, count, bump } from "./a.mjs"; export const b = { w: "w" }; export const bf = (x) => x + 1; export function useA() { bump(); return [a.v, av(3), count].join("|"); }`,
    "entry.mjs": `import { useA } from "./b.mjs"; import { a } from "./a.mjs"; var out = useA() + a.v + useA();`,
  },
  "a const read too early throws": {
    "a.mjs": `import { b } from "./b.mjs"; export const a = { v: 1 }; export const s = b;`,
    "b.mjs": `import { a } from "./a.mjs"; let r; try { r = a.v } catch (e) { r = e.name } export const b = r;`,
    "entry.mjs": `import { s } from "./a.mjs"; var out = s;`,
  },
  "early through a function": {
    "a.mjs": `import { b } from "./b.mjs"; export const a = { v: 1 }; export function get() { return a.v } export const s = b;`,
    "b.mjs": `import { get } from "./a.mjs"; let r; try { r = get() } catch (e) { r = e.name + e.message } export const b = r;`,
    "entry.mjs": `import { s } from "./a.mjs"; var out = s;`,
  },
  "early string and symbol": {
    "a.mjs": `import { b } from "./b.mjs"; export const a = "x", k = Symbol("k"), n = 5; export const s = b;`,
    "b.mjs": `import { a, k, n } from "./a.mjs"; const r = []; for (const f of [() => a, () => k, () => n]) try { r.push(f()) } catch (e) { r.push(e.name) } export const b = r.join();`,
    "entry.mjs": `import { s, a, k, n } from "./a.mjs"; var out = s + a + String(k) + n;`,
  },
  "namespace and default": {
    "a.mjs": `import * as B from "./b.mjs"; import db from "./b.mjs"; export const a = [1]; export function go() { return B.b.w + db.w + Object.keys(B).join(); }`,
    "b.mjs": `import { a } from "./a.mjs"; export const b = { w: 1 }; export default b; export function n() { return a.length }`,
    "entry.mjs": `import { go } from "./a.mjs"; import { n } from "./b.mjs"; var out = go() + n();`,
  },
  "reached from a cycle": {
    "a.mjs": `import { b } from "./b.mjs"; import { c } from "./c.mjs"; export const a = { c }; export { b };`,
    "b.mjs": `import { a } from "./a.mjs"; export const b = () => a.c.z;`,
    "c.mjs": `import { d } from "./d.mjs"; export const c = { z: d.q }; export var cv = [d];`,
    "d.mjs": `export const d = { q: 9 };`,
    "entry.mjs": `import { b, a } from "./a.mjs"; import { cv } from "./c.mjs"; var out = String(b() + a.c.z + cv.length);`,
  },
  "early vars are undefined": {
    "a.mjs": `import { b } from "./b.mjs"; export var v = { x: 1 }, n = 5, { p, q: [z] } = { p: "p", q: [8] }; export var later; for (var i = 0; i < 2; i++); export { i }; if (n) { var nested = "in"; } export { nested }; export const s = b;`,
    "b.mjs": `import { v, n, p, z, later, i, nested } from "./a.mjs"; import * as A from "./a.mjs"; export const read = () => [v && v.x, n, p, z, later, i, nested, typeof n, A.n, A.v === v].map(String).join(); export const b = read();`,
    "entry.mjs": `import { s, n } from "./a.mjs"; import { read } from "./b.mjs"; var out = s + "/" + read() + n;`,
  },
  "an early write of a var": {
    "a.mjs": `import { b } from "./b.mjs"; export var v; export function set(x) { v = x; } export const s = b; export var w = 3; export function setW(x) { w = x; }`,
    "b.mjs": `import { v, w, set, setW } from "./a.mjs"; set("early"); setW("e"); export const b = v + w; export const late = () => v + w;`,
    "entry.mjs": `import { s } from "./a.mjs"; import { late } from "./b.mjs"; var out = s + late();`,
  },
  "early reads through a namespace": {
    "a.mjs": `import { b } from "./b.mjs"; export let l = 1; export const o = { k: 2 }; export class C {} export const s = b;`,
    "b.mjs": `import * as A from "./a.mjs"; const r = []; for (const f of [() => A.l, () => A.o, () => A.C]) try { r.push(f()) } catch (e) { r.push(e.name) } export const late = () => A.l + A.o.k; export const b = r.join();`,
    "entry.mjs": `import { s } from "./a.mjs"; import { late } from "./b.mjs"; var out = s + late();`,
  },
  "a leaf reached from a cycle": {
    "a.mjs": `import { b } from "./b.mjs"; import { leaf } from "./leaf.mjs"; export function get() { return leaf } export const s = b;`,
    "b.mjs": `import { get } from "./a.mjs"; export const b = String(get());`,
    "leaf.mjs": `export var leaf = 7;`,
    "entry.mjs": `import { s } from "./a.mjs"; import { get } from "./a.mjs"; var out = s + get();`,
  },
  "a cycle through the entry": {
    "a.mjs": `import { e, f } from "./entry.mjs"; export var seen = String(e); export const get = () => f() + e;`,
    "entry.mjs": `import { seen, get } from "./a.mjs"; export var e = "e"; export function f() { return "f"; } var out = seen + get();`,
  },
  "a default export nobody reads": {
    "log.mjs": `export const log = [];`,
    "a.mjs": `import "./b.mjs"; import { log } from "./log.mjs"; export let y = 1; log.push("a");`,
    "b.mjs": `import { y } from "./a.mjs"; import { log } from "./log.mjs"; log.push("b"); export default log.push("default"); export const late = () => y;`,
    "entry.mjs": `import "./a.mjs"; import { log } from "./log.mjs"; var out = log.join();`,
  },
  "a var not exported, and one read late": {
    "a.mjs": `import { b } from "./b.mjs"; var hidden = { h: 2 }; export var v = [hidden]; export const r = () => b() + hidden.h;`,
    "b.mjs": `import { v } from "./a.mjs"; export const b = () => v[0].h;`,
    "entry.mjs": `import { r } from "./a.mjs"; var out = String(r());`,
  },
  "function values read early": {
    "a.mjs": `import { b, seen } from "./b.mjs"; export function f(x) { return x + 1 } f.tag = "t"; export function* g() { yield 1; yield 2 } export const s = [b, seen(), f.tag, [1, 2].map(f)].join();`,
    "b.mjs": `import { f, g } from "./a.mjs"; const h = f; f.early = "e"; export const b = [typeof f, h(1), f === h, f.tag, [3].map(f), [...g()].join("-"), new f(1) instanceof f].join("|"); export const seen = () => f === h && f.early;`,
    "entry.mjs": `import { s, f } from "./a.mjs"; var out = s + f.name + f.length;`,
  },
  "a default export read early and late": {
    "a.mjs": `import { b, late } from "./b.mjs"; export default { v: 1 }; export const s = b; export { late };`,
    "b.mjs": `import a from "./a.mjs"; let r; try { r = a } catch (e) { r = e.name } export const b = r; export const late = () => a.v;`,
    "entry.mjs": `import { s, late } from "./a.mjs"; var out = s + late();`,
  },
  "a default function and its name": {
    "a.mjs": `import { b } from "./b.mjs"; export default function f(n) { return n ? b(n - 1) : "end" } f.top = 1;`,
    "b.mjs": `import f from "./a.mjs"; export const early = f.name + f(0); export const b = (n) => early + [n].map(f);`,
    "entry.mjs": `import f from "./a.mjs"; var out = f(2);`,
  },
  "a namespace read early": {
    "a.mjs": `import { b, ns } from "./b.mjs"; import * as self from "./a.mjs"; export let x = 1; export var v = 2; export function f() { return x } export const s = [b, ns === self, ns.x, "s" in self].join("|"); export const keys = () => Object.keys(self).join();`,
    "b.mjs": `import * as A from "./a.mjs"; const r = [Object.keys.length, typeof A, "f" in A, A["f"].name, String(A["v"])]; try { A["x"] } catch (e) { r.push(e.name) } export const b = r.join(); export const ns = A;`,
    "entry.mjs": `import { s, keys } from "./a.mjs"; var out = s + keys();`,
  },
  "a leaf's homes read before it ran": {
    "a.mjs": `import { b } from "./b.mjs"; import { lf } from "./leaf.mjs"; import * as L from "./leaf.mjs"; import d from "./leaf.mjs"; export function get() { return [typeof lf, lf(1), "lf" in L, "zz" in L].join() } export function def() { return d.q } export const s = b + def();`,
    "b.mjs": `import { get, def } from "./a.mjs"; let r; try { r = def() } catch (e) { r = e.name } export const b = get() + r;`,
    "leaf.mjs": `export function lf(x) { return x * 2 } export default { q: 1 };`,
    "entry.mjs": `import { s, get } from "./a.mjs"; var out = s + get();`,
  },
  "a this-reading function": {
    "a.mjs": `import { b } from "./b.mjs"; export function f() { return this === undefined ? "u" : this.k } export const s = b + f();`,
    "b.mjs": `import { f } from "./a.mjs"; export const b = f() + f.call({ k: 1 }) + { k: 2, f }.f();`,
    "entry.mjs": `import { s } from "./a.mjs"; var out = s;`,
  },
  "a cycle an import() loads": {
    "a.mjs": `import * as B from "./b.mjs"; export function f() { return "f" } export default 7; export const s = B.b + B["b"];`,
    "b.mjs": `import * as A from "./a.mjs"; import { f } from "./a.mjs"; let r; try { r = A.default } catch (e) { r = e.name } export const b = [f].map((g) => g()).join() + r + ("s" in A) + typeof A;`,
    "entry.mjs": `export {}; var out = "sync"; const p = import("./a.mjs"); p.then((m) => { console.log(m.s, m.f()); return import("./b.mjs") }).then((n) => console.log(n.b));`,
  },
  "a cycle an import() loads that throws": {
    "a.mjs": `import { b } from "./b.mjs"; export var v = 1; console.log("a", b); null.x;`,
    "b.mjs": `import * as A from "./a.mjs"; export const b = String(A.v); console.log("b");`,
    "entry.mjs": `var out = "sync"; const load = () => import("./a.mjs").then(() => console.log("loaded"), (e) => console.log(e.name));
      load().then(load).then(() => import("./b.mjs")).then((m) => console.log("b", m.b), (e) => console.log("b", e.name));`,
  },
  "classes that use each other": {
    "a.mjs": `import { B } from "./b.mjs"; export class A { static make() { return new B() } who() { return "A" } }`,
    "b.mjs": `import { A } from "./a.mjs"; let r; try { new A() } catch (e) { r = e.name } export class B { who() { return "B" + r + new A().who() } }`,
    "entry.mjs": `import { A } from "./a.mjs"; var out = A.make().who();`,
  },
};

describe("#9042 import cycles", { timeout: 240_000 }, () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_label, files) => {
    await modulesPrintAsNode({ ...files, "entry.mjs": `${files["entry.mjs"]}\nconsole.log(out);` });
  });

  it("keeps the typed home of a number var that nothing reads early", async () => {
    const files = {
      "leaf.ts": `var limit = 10; export function sq(x: number): number { return x * x + limit } export function use(): number { return sq(limit) }`,
      "a.ts": `import { l } from "./b.ts"; import { use } from "./leaf.ts"; export function g(): number { return use() + l() } var z = 1;`,
      "b.ts": `import { g } from "./a.ts"; var k = 1; export function l(): number { return k > 5 ? g() : 0 }`,
      "entry.ts": `import { g } from "./a.ts"; var out = String(g());`,
    };
    await typedModulesAnswer(files, "110");
  });

  it("refuses by name an early read of a var that its annotation leaves no home", async () => {
    const files = {
      "a.ts": `import { early } from "./b.ts"; export var n: number = 5; export const s = early;`,
      "b.ts": `import { n } from "./a.ts"; export const early = String(n);`,
      "entry.mjs": `import { s } from "./a.ts"; var out = s;`,
    };
    expect(await modulesRefusal(files)).toContain("module var n may be read before its module has run");
  });

  it("(#9243) reads undefined early from a var that the entry forwards", async () => {
    await modulesAgreeWithNode({
      "a.mjs": `import { early } from "./b.mjs"; export var n = 5; export const s = early;`,
      "b.mjs": `import { n } from "./a.mjs"; export const early = String(n);`,
      "entry.mjs": `import { s, n } from "./a.mjs"; export { s, n } from "./a.mjs"; var out = s + n;`,
    });
  });
});
