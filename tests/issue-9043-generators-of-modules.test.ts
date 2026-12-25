// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9043) Generator and async function declarations of one module, called and used as values in another.
import { describe, it } from "vitest";
import { modulesPrintAsNode, type ModuleFiles } from "./helpers/prepared-module-agreement.js";

const GENERATORS = `export function* g(n) { for (let i = 0; i < n; i++) yield i } g.prototype.x = "p";
  export default function* () { yield* g(2); return 9 } export const own = [...g(3)].join();`;
const ASYNC = `export async function f(x) { await null; return x + 1 } export const s = typeof f;
  export default async function () { return f(2) } export async function* ag() { yield 1; yield await f(1) }`;

const PROGRAMS: Record<string, ModuleFiles> = {
  "a generator's calls and objects": {
    "a.mjs": GENERATORS,
    "entry.mjs": `import { g, own } from "./a.mjs"; import * as A from "./a.mjs";
      var out = own + [...g(2)] + g().x + [...A.g(1)].join() + (g() instanceof g) + g.name;`,
  },
  "a default generator without a name that returns a value": {
    "a.mjs": GENERATORS,
    "entry.mjs": `import d from "./a.mjs"; const it = d();
      var out = JSON.stringify([it.next(), it.next(), it.next(), [...d()], d.name]);`,
  },
  "a generator that an exported one delegates to": {
    "a.mjs": `const own = Object.hasOwn; export function* pairs(o) { for (const k in o) if (own(o, k)) yield [k, o[k]]; }`,
    "entry.mjs": `import { pairs } from "./a.mjs"; export function* all() { yield* pairs({ a: 1, b: 2 }); }
      var out = JSON.stringify([...all()]);`,
  },
  "async functions called": {
    "a.mjs": ASYNC,
    "entry.mjs": `import d, { f, s } from "./a.mjs"; var out = s + (f(1) instanceof Promise);
      f(1).then((v) => console.log("f", v)); d().then((v) => console.log("d", v));`,
  },
  "async functions as values": {
    "a.mjs": ASYNC,
    "entry.mjs": `import d, { f, ag } from "./a.mjs"; var out = [f, d, ag].map((x) => x.name).join();
      (async () => { for await (const v of ag()) console.log(v); const h = f; console.log(await h(5)) })();`,
  },
  "generators on a cycle": {
    "a.mjs": `import { b } from "./b.mjs"; export function* g() { yield 1; yield 2 } export async function h() { return 3 } export const s = b;`,
    "b.mjs": `import { g, h } from "./a.mjs"; export let later = ""; h().then((v) => { later = v }); export const b = [...g()].join("-") + (g() instanceof g);`,
    "entry.mjs": `import { s } from "./a.mjs"; import { later } from "./b.mjs"; var out = s; Promise.resolve().then(() => 0).then(() => console.log(later));`,
  },
};

describe("#9043 generators and async functions across modules", { timeout: 240_000 }, () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_label, files) => {
    await modulesPrintAsNode({ ...files, "entry.mjs": `${files["entry.mjs"]}\nconsole.log(out);` });
  });
});
