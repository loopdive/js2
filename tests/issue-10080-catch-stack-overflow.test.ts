// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10080) A recursion without end throws a RangeError that the program can catch, on both backends as in Node.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { strongComponents } from "../src/shared/contracts/strong-components.js";
import { VALUES } from "../src/wasm/physical/call-targets.js";
import { countingPlaces } from "../src/wasm/physical/counting-places.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`${source}\nprint("end");`, ["wasmgc", "linear"]));
};

const names = (length: number): string[] => Array.from({ length }, (_, at) => `o${at}`);

/** `call` recurses without end. The program goes on, also with a recursion that ends. */
const caught = (before: string, call: string): string =>
  `${before} for (var i = 0; i < 3; i++) { try { ${call}; print("went on"); } catch (e) { print(e instanceof RangeError); } }
   function deep(n) { return n ? 1 + deep(n - 1) : 0; } try { print(deep(900)); } catch (e) { print("too early"); }`;

describe("#10080 a recursion without end is caught", () => {
  agree({
    "a function": caught(`function f() { f(); }`, `f()`),
    "its error": `function f() { f(); } try { f(); } catch (e) { print(e.name); print(e.message); print(e.constructor === RangeError); }`,
    "with work behind the call": caught(`function f(a) { return a < 0 ? 1 : 1 + f(a + 1); }`, `f(0)`),
    "three functions": caught(
      `function a(x) { return b(x + 1) + 1; } function b(y) { return y % 2 ? a(y) : c(y) * 2; } function c(z) { return a(z) - 1; }`,
      `a(1)`,
    ),
    "with more arguments than registers (#11041)": caught(
      `function f(${names(45)}) { return 1 + f(${[...names(45).slice(1), "o0"]}); }`,
      `f(${names(45).map(() => "{}")})`,
    ),
    "with many numbers as arguments (#11041)": caught(
      `function f(${names(45)}) { return o0 + f(${names(45).map((name) => `${name} * 1.5`)}); }`,
      `f(${names(45).map(() => "0.5")})`,
    ),
    "in many handlers (#11041)": caught(
      `function f(n) { ${"try { ".repeat(15)} return 1 + f(n + 1); ${"} catch (e) { if (n < 0) print(e); throw e; }".repeat(15)} }`,
      `f(0)`,
    ),
    "a constructor": caught(`class A { constructor() { this.k = new A(); } }`, `new A()`),
    "a getter": caught(`var o = { get a() { return this.a + 1; } };`, `o.a`),
    "a setter": caught(`var o = { set a(v) { this.a = v; } };`, `o.a = 1`),
    "a toString": caught(`var c = {}; c.toString = function () { return "" + c; };`, `"" + c`),
    "a method named at run time": caught(`var t = { f(k) { return this[k](k) + 1; } };`, `t.f("f")`),
    "a closure": caught(`function mk(k) { return (z) => k + mk(z)(k); }`, `mk(1)(2)`),
    "a proxy's handler": caught(`var p = new Proxy({}, { get(t, k, r) { return r[k]; } });`, `p.x`),
    "a callback of forEach": caught(`function s() { [1, 2].forEach(s); }`, `s()`),
    "a callback of sort": caught(`function s() { return [2, 1].sort(s)[0]; }`, `s()`),
    "a callback of replace": caught(`function f() { return "abc".replace(/b/, f) + 1; }`, `f()`),
    toJSON: caught(`var o = { toJSON() { return JSON.stringify(o) + 1; } };`, `JSON.stringify(o)`),
    "an iterator": caught(`var it = { [Symbol.iterator]() { return [...it]; } };`, `[...it]`),
    "a generator": caught(`function f() { for (var i of g()); } function* g() { f(); yield 1; }`, `f()`),
    "apply, bind and Reflect": caught(
      `function f() { return Reflect.apply(g, this, [1]) + 1; } function g() { return f.bind(this, 1).apply(this, arguments) + 1; }`,
      `f()`,
    ),
  });
});

const chain = (length: number): string =>
  Array.from({ length }, (_, at) => {
    const next = at + 1 < length ? `l${at + 1}(s)` : `table[s.x](s)`;
    return `function l${at}(s) { var a = s.x, b = s.y; var r = ${next}; return r + a + b; }`;
  }).join("\n");

describe("#10080 what lies between two counts", () => {
  agree({
    "a run-time RegExp": caught(
      `function f(k) { return new RegExp("(a|b)*" + (k % 7)).test("ab") + f(k + 1); }`,
      `f(0)`,
    ),
    "a chain of named functions": caught(`${chain(8)} var table = [l0, (s) => l0(s) + 1];`, `table[1]({ x: 1, y: 2 })`),
    "a function with many variables": caught(
      `function m(a) { var r = []; var { x, y, ...w } = a; for (const [k, v] of Object.entries(w)) r.push(k + v);
         try { r.push(m({ x: y, y: x, u: 1 })); } finally { r.push(x, y); } return \`${"$"}{x}${"$"}{r}\`; }`,
      `m({ x: 1, y: 2, z: 3 })`,
    ),
    "a chain with a value in it": caught(`${chain(8)} var table = [l0, l7];`, `l0({ x: 0, y: 2 })`),
    "a short chain that only a value leads back to": caught(
      `${chain(3)} var table = [(s) => l0(s) + 1];`,
      `l0({ x: 0, y: 2 })`,
    ),
    "an evaluator whose last function has a short way, too": caught(
      `function expr(p) { return and(p) + 0; } function and(p) { var a = add(p); while (p.z) a += add(p); return a; }
       function add(p) { var a = mul(p); while (p.z) a += mul(p); return a; }
       function mul(p) { var a = un(p); while (p.z) a += un(p); return a; }
       function un(p) { return p.z ? -prim(p) : prim(p); } function prim(p) { return H[p.k](p); }
       var H = { num: prim, group: expr, call: (p) => p.args.map(prim) };`,
      `expr({ k: "group", z: 0 })`,
    ),
    "a tail call to what calls back": caught(
      `"use strict"; const a = (n, cb) => run(n, cb), b = (n, cb) => run(n, cb), c = (n, cb) => run(n, cb);
       function run(n, cb) { const r = cb(n, cb); n.x = r; return r; }`,
      `[a, b, c][i]({}, b)`,
    ),
    "async functions": `var n = 0; async function f(k) { n++; return 1 + (await f(k + 1)); }
      try { f(0).then(print, (e) => print(e.name)); } catch (e) {} print(n > 100);`,
  });
});

describe("#10080 a recursion that ends is not cut", () => {
  const ends = (before: string, call: string): string =>
    `${before} try { print(${call}); } catch (e) { print(e.name); }`;
  agree({
    "by way of reduce and apply": ends(
      `var r = (n) => (n ? [n].reduce((a, x) => 1 + r.apply(null, [x - 1]), 0) : 0);`,
      `r(300)`,
    ),
    "by way of a proxy": ends(
      `var p = new Proxy((n) => (n ? 1 + p(n - 1) : 0), { apply: (t, h, a) => Reflect.apply(t, h, a) });`,
      `p(300)`,
    ),
    "by way of generators": ends(`function* g(n) { if (n) yield* g(n - 1); else yield 7; }`, `[...g(300)][0]`),
    "by way of async functions, without a try": `async function f(n) { return n ? 1 + (await f(n - 1)) : 0; } f(1000).then(print, (e) => print(e.name));`,
    "with many objects in each level (#11041)": ends(
      `function level(n) { ${names(28)
        .map((name) => `var ${name} = { n };`)
        .join(" ")}
         return n ? level(n - 1) + [${names(28)}].length : 0; }`,
      `level(1100)`,
    ),
    "nested groups of a RegExp": ends(`var s = "(".repeat(300) + "a" + ")".repeat(300);`, `new RegExp(s).test("a")`),
  });
});

describe("#10080 handlers in the recursion", () => {
  agree({
    "every level catches": `var most = 0; function r(d) { if (d > most) most = d; try { r(d + 1); } catch (e) {} } r(0); print(most > 100);`,
    "every level has a finally": `var d = 0; function r() { d++; try { r(); } finally { d--; } } try { r(); } catch (e) { print(e.name); } print(d);`,
    "some levels throw it on": `function r(k) { try { r(k + 1); } catch (e) { if (k % 7) throw e; } } r(0); r(1000); print("back");`,
    "the handler recurses again": `function f() { f(); } try { f(); } catch (e) { try { f(); } catch (again) { print(again.name); } }`,
  });
});

/** After `rounds`, a count that was not put back would leave less room, or more than there is. */
const keepsCount = (before: string, round: string): string =>
  `${before} function deep(n) { return n ? 1 + deep(n - 1) : 0; } function f() { f(); }
   for (var i = 0; i < 4000; i++) { ${round} }
   try { print(deep(900)); } catch (e) { print("too early"); } try { f(); } catch (e) { print(e.name); }`;

describe("#10080 the count is put back", () => {
  agree({
    "behind continue and break": keepsCount(
      ``,
      `do { try { deep(5); if (i % 2) continue; break; } finally { deep(3); } } while (false);`,
    ),
    "behind a labelled break": keepsCount(
      ``,
      `out: { for (;;) { try { try { deep(4); if (i % 3) break out; } finally { deep(2); } break; } catch (e) {} } }`,
    ),
    "behind a return": keepsCount(
      `function g(n) { try { if (n % 2) return deep(n % 9); deep(3); } finally { if (n % 5 === 0) return 1; } return 2; }`,
      `g(i);`,
    ),
    "behind an exception from below": keepsCount(
      `function t(n) { if (n === 0) throw 1; t(n - 1); }`,
      `try { t(i % 40); } catch (e) {}`,
    ),
    "behind an exception that a finally replaces": keepsCount(
      `function t(n) { if (n === 0) throw 1; try { t(n - 1); } finally { if (n === 3) return 5; } }`,
      `try { t(i % 7); } catch (e) {}`,
    ),
    "behind an exception that a promise takes": keepsCount(
      `function t(n) { if (n === 0) throw 1; new Promise(() => t(n - 1)).catch(() => {}); }`,
      `try { t(1); } catch (e) {}`,
    ),
    "behind a generator that is left": keepsCount(
      `function* g(n) { try { if (n) yield* g(n - 1); yield n; } finally { deep(1); } }`,
      `for (var x of g(3)) break;`,
    ),
    "for tail calls": `"use strict"; function f(n) { return n ? f(n - 1) : "done"; } function u() { return u.call(null, 1) + 1; }
      try { print(f(5000)); } catch (e) { print("too early"); } try { u(); } catch (e) { print(e.name); }`,
  });
});

it("#10080 a quick build catches it too", async () => {
  const source = `function f() { f(); } let caught = 0; try { f(); } catch (e) { caught = 1; } export function run(): number { return caught; }`;
  const { binary } = await compile(source, { target: "standalone", ir: true, prefer: "quick-build" });
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  expect((exports.run as () => number)()).toBe(1);
});

it("#10080 every cycle of calls that takes stack has a place that counts", () => {
  let seed = 1;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (let round = 0; round < 3000; round++) {
    const size = 2 + random(9);
    const targets = (most: number) => new Set(Array.from({ length: random(most) }, () => random(size + 1) - 1));
    const tail = new Map(Array.from({ length: size }, (_, index) => [index, targets(2)] as const));
    const framed = new Map(Array.from({ length: size }, (_, index) => [index, targets(4)] as const));
    const values = new Set([...targets(4)].filter((index) => index !== VALUES));
    const all = new Map([[VALUES, values]]);
    for (const [index, called] of framed) all.set(index, new Set([...called, ...tail.get(index)!]));
    const recursive = new Set(
      strongComponents([...all.keys()], (index) => [...all.get(index)!])
        .filter((group) => group.length > 1 || all.get(group[0]!)!.has(group[0]!))
        .flat(),
    );
    const bytes = Array.from({ length: size }, () => 80 + random(500));
    const { entries, atCall } = countingPlaces(recursive, { all, tail }, (index) => bytes[index]!);
    /** The calls that nothing counts, neither there nor where they lead to. */
    const free = (calls: ReadonlyMap<number, ReadonlySet<number>>, index: number, tails: boolean) =>
      [...(calls.get(index) ?? [])].filter(
        (to) => recursive.has(to) && !entries.has(to) && (tails || atCall(index, to) === undefined),
      );
    const uncounted = strongComponents([...recursive], (index) =>
      index === VALUES ? free(all, index, true) : [...free(framed, index, false), ...free(tail, index, true)],
    );
    for (const group of uncounted)
      for (const index of group)
        if (index !== VALUES) expect(free(framed, index, false).filter((to) => group.includes(to))).toEqual([]);
    for (const index of recursive)
      if (index !== VALUES)
        for (const to of framed.get(index)!) expect(atCall(index, to) ?? 1).toSatisfy((n: number) => n > 0 && n < 1e6);
  }
});

describe("#10080 what does not count", () => {
  const isCounted = async (source: string, backend: "wasmgc" | "linear"): Promise<boolean> => {
    const { wat } = await compileAfterRpc(source, { ...runnerOptions(), ...laneOptions(backend), emitWat: true });
    return wat.includes("__stack_deeper");
  };
  for (const backend of ["wasmgc", "linear"] as const)
    it(`a program without a recursion in a try, on ${backend}`, async () => {
      expect(await isCounted(`function f(n) { return n ? f(n - 1) : 0; } console.log(f(3));`, backend)).toBe(false);
      expect(await isCounted(`function g() { throw 1; } try { g(); } catch (e) { console.log("c"); }`, backend)).toBe(
        false,
      );
      expect(await isCounted(`function f() { f(); } try { f(); } catch (e) { console.log("c"); }`, backend)).toBe(true);
    });
});
