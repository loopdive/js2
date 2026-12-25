// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9205, #9568) Programs with an object that nothing keeps, or that something does, and what they answer. */
import binaryen from "binaryen";
import { compilePreparedBenchmark, typedEntryProgram } from "../../src/benchmarks/prepared-compile.js";
import { analyzeMultiSource } from "../../src/checker/index.js";
import { knownTypes } from "../../src/ir/analysis/object-flow/known-types.js";
import { sealedLayouts } from "../../src/ir/analysis/object-flow/sealed-layouts.js";
import { temporaries } from "../../src/ir/analysis/object-flow/temporaries.js";

/** `D` with two fields, and what the program does with one. `run` sums up what it finds. */
export const program = (code: string): string => `
function D(a, b) { this.a = a; this.b = b; }
function other() { var d = new D(1000, 2000); return d.a + d.b; }
function sum(d) { return d ? d.a * 10 + d.b : 0; }
${code}
export function run() { var found = test(); other(); other(); return found; }`;

/** The names of the constructors whose instances the analysis takes for temporary. */
export function temporaryIn(source: string): string[] {
  const { entryFile, checker } = analyzeMultiSource({ "./a.js": source }, "./a.js", undefined, { allowJs: true });
  const known = knownTypes(entryFile, checker, { isCompiled: true });
  return [...temporaries(known, sealedLayouts(known).ofInstance.keys())].map(({ name }) => name).sort();
}

export const engineAnswer = (source: string): number =>
  new Function(`${source.replace("export ", "")}\nreturn run();`)();

/** Runs the program twice or more: each call from the host but the first starts with the memory of the one before. */
export async function answers(
  source: string,
  runs = 2,
): Promise<{ answers: number[]; reuses: boolean; megabytes: number; bytes: number }> {
  const options = { target: "linear", optimizeLevel: 0 } as never;
  const built = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 0 }]), options);
  if (!built.ok) throw new Error(`${built.stage}: ${built.error}`);
  const module = binaryen.readBinary(built.binary);
  module.setFeatures(binaryen.Features.All);
  module.addMemoryExport("0", "memory");
  const { instance } = await WebAssembly.instantiate(module.emitBinary() as BufferSource, {});
  const { run, memory } = instance.exports as { run(): number; memory: WebAssembly.Memory };
  const found = Array.from({ length: runs }, () => run());
  const names = new TextDecoder("latin1").decode(built.binary);
  return {
    answers: found,
    reuses: names.includes("__new_temporary_"),
    megabytes: memory.buffer.byteLength / 2 ** 20,
    bytes: built.binary.length,
  };
}

export type Case = readonly [name: string, code: string];

export const PASSING: readonly Case[] = [
  ["handed to a function and read", "function test() { var d = new D(1, 2); return sum(d); }"],
  [
    "next to properties with the names of a local and of `arguments`",
    `function f(o, d) { o.arguments = o.d; return function () { return { d: o.arguments }.d; }; }
     function test() { var d = new D(1, 2), o = { d: 5 }; return f(o, d)() + sum(d) + o.arguments; }`,
  ],
  ["never given a name", "function test() { return sum(new D(1, 2)) + sum(new D(3, 4)); }"],
  [
    "written by a callee",
    "function set(d) { d.a = 7; d.b += 2; } function test() { var d = new D(1, 2); set(d); return sum(d); }",
  ],
  [
    "made or handed in",
    `function deep(n, d) { var own = !d; if (own) d = new D(0, 0); d.a += n; if (n > 0) deep(n - 1, n % 2 ? d : null);
     return own ? d.a : -1; } function test() { return deep(7, null); }`,
  ],
  [
    "held by several names, tested and compared",
    `function test() { var d = new D(1, 2), e = d, f; f = e; if (f === d && !(typeof e === "undefined")) f.a = 5;
     for (; e; e = null) f.b = 3; return sum(f || d) + (e ? 1 : 0); }`,
  ],
  [
    "the `this` of a method",
    `D.prototype.twice = function () { this.a *= 2; return this.half(); }; D.prototype.half = function () { return this.a / 4; };
     function test() { var d = new D(6, 2); return d.twice() + d.a; }`,
  ],
  [
    "made in a loop",
    "function test() { var s = 0, last; for (var i = 0; i < 5; i++) { var d = new D(i, s); if (i === 2) last = d; s += d.a; } return s + sum(last) + sum(d); }",
  ],
  [
    "still in use when an inner function throws",
    `function fail(d) { d.a = 9; throw d.b; } function test() { var d = new D(1, 2), n = 0; try { fail(d); } catch (e) { n = e; }
     return other() + sum(d) + n; }`,
  ],
  [
    "in the arguments of a call that ends the function",
    "function last(d, n) { return n ? last(new D(n, d.a), n - 1) : sum(d); } function test() { return last(new D(1, 2), 5); }",
  ],
];

export const KEPT: readonly Case[] = [
  [
    "returned",
    "function make() { return new D(1, 2); } function test() { var d = make(); other(); other(); return sum(d); }",
  ],
  [
    "a global",
    "var g; function make() { g = new D(1, 2); } function test() { make(); other(); other(); return sum(g); }",
  ],
  [
    "a property",
    "function test() { var o = {}; (function () { o.d = new D(1, 2); })(); other(); other(); return sum(o.d); }",
  ],
  [
    "a shorthand property",
    "function make() { var d = new D(1, 2); return { d }; } function test() { var o = make(); other(); other(); return sum(o.d); }",
  ],
  [
    "an element",
    "function make() { return [new D(1, 2)]; } function test() { var l = make(); other(); other(); return sum(l[0]); }",
  ],
  [
    "pushed",
    "function make(l) { l.push(new D(1, 2)); } function test() { var l = []; make(l); other(); other(); return sum(l[0]); }",
  ],
  [
    "spread",
    "function make() { var d = new D(1, 2); return [...[d]]; } function test() { var l = make(); other(); other(); return sum(l[0]); }",
  ],
  [
    "a field of another instance",
    "function E(d) { this.d = d; } function make() { return new E(new D(1, 2)); } function test() { var e = make(); other(); other(); return sum(e.d); }",
  ],
  [
    "a variable of a closure",
    "function make() { var d = new D(1, 2); return function () { return sum(d); }; } function test() { var f = make(); other(); other(); return f(); }",
  ],
  [
    "a parameter that a closure uses",
    "function hold(d) { return () => sum(d); } function make() { return hold(new D(1, 2)); } function test() { var f = make(); other(); other(); return f(); }",
  ],
  [
    "the `this` of an arrow function",
    "D.prototype.later = function () { return () => sum(this); }; function make() { return new D(1, 2).later(); } function test() { var f = make(); other(); other(); return f(); }",
  ],
  [
    "bound",
    "function make() { return sum.bind(null, new D(1, 2)); } function test() { var f = make(); other(); other(); return f(); }",
  ],
  [
    "the `arguments` of a call",
    "function all() { return arguments; } function make() { return all(new D(1, 2)); } function test() { var l = make(); other(); other(); return sum(l[0]); }",
  ],
  [
    "a rest parameter",
    "function all(...l) { return l; } function make() { return all(new D(1, 2)); } function test() { var l = make(); other(); other(); return sum(l[0]); }",
  ],
  [
    "thrown",
    "function make() { throw new D(1, 2); } function test() { var d; try { make(); } catch (e) { d = e; } other(); other(); return sum(d); }",
  ],
  [
    "the result of a method",
    "D.prototype.self = function () { return this; }; function make() { return new D(1, 2).self(); } function test() { var d = make(); other(); other(); return sum(d); }",
  ],
  [
    "what `||` gives",
    "var g; function make(d) { g = d || new D(1, 2); } function test() { make(null); other(); other(); return sum(g); }",
  ],
  [
    "a default value",
    "function make(d = new D(1, 2)) { return d; } function test() { var d = make(); other(); other(); return sum(d); }",
  ],
  [
    "a key of a Map",
    "var m = new Map(); function make() { m.set(1, new D(1, 2)); } function test() { make(); other(); other(); return sum(m.get(1)); }",
  ],
  [
    "the `super` of a computed key in an arrow function",
    `var B = { s() { return this.a; } };
     D.prototype = { __proto__: B, later() { return () => { var o = { [super.s()]() {} }; return +Object.keys(o)[0]; }; } };
     function make() { var d = new D(1, 2); var f = d.later(); return f; }
     function test() { var f = make(); other(); other(); return f(); }`,
  ],
  [
    "a prototype",
    "function make() { return Object.create(new D(1, 2)); } function test() { var o = make(); other(); other(); return sum(o); }",
  ],
  [
    "the `this` of a setter in a prototype that the analysis does not know",
    `var g, holder = { p: { set z(v) { g = this; } } }; D.prototype = Object(holder.p);
     function make() { var d = new D(1, 2); d.z = 1; return d.a; } function test() { make(); other(); other(); return sum(g); }`,
  ],
  [
    "the `this` of a getter in such a prototype",
    `var g, holder = { p: { get z() { g = this; return 5; } } }; D.prototype = Object(holder.p);
     function make() { var d = new D(1, 2); return d.z; } function test() { make(); other(); other(); return sum(g); }`,
  ],
  [
    "the receiver that a trap gets",
    `var g; D.prototype = new Proxy({}, { set(t, k, v, r) { g = r; return true; } });
     function make() { var d = new D(1, 2); d.z = 1; return 1; } function test() { make(); other(); other(); return g ? 1 : 0; }`,
  ],
];
