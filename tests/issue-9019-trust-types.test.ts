// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9019) With `trustTypes` the compiler relies on declared types, but not on a value the source marks as unsure. Such a
 * program still answers what its JavaScript answers in Node, and one whose types hold gets smaller. `BELIEVED` lists
 * where TypeScript itself is wrong and the option believes it.
 */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, type PreparedBenchmarkOptions } from "../src/benchmarks/prepared-compile.js";
import { ts } from "../src/ts-api.js";

/** Each has a value of another type than TypeScript says, or one that TypeScript is only told to believe. */
const PROGRAMS: Record<string, string> = {
  any: "function f(s: string): string { return typeof s + s; } export function run(): number { return f('5' as string).length + f(5 as any).length; }",
  "an element that is not there":
    "function u(q: number): number { return q === undefined ? 1 : 2; } export function run(): number { const a: number[] = [1,2]; return u(a[5]); }",
  "a type guard that lies":
    "function isS(x: unknown): x is string { return true; } function h(s: string): string { return typeof s; } export function run(): number { const v: unknown = 5; return isS(v) ? h(v).length : 0; }",
  "a narrowing that is out of date":
    "class S { v: string | number = 'a'; set(): void { this.v = 5; } } function h(s: string): string { return typeof s; } export function run(): number { const s = new S(); if (typeof s.v === 'string') { s.set(); return h(s.v as string).length * 10 + (s.v === 'a' ? 1 : 0); } return 0; }",
  "a value that may be missing":
    "function l(s: string): number { return s === undefined ? 3 : s.length; } export function run(): number { const m = new Map<string, string>(); return l(m.get('a')!); }",
  "any for a Boolean":
    "function b(x: boolean): string { return '' + x; } export function run(): number { return b(1 as any).length + b(true).length; }",
  "an optional parameter":
    "function o(x?: number): string { return typeof x; } export function run(): number { return o().length * 100 + o(1).length; }",
  "a variable without a value":
    "let t: number; function r(): string { return typeof t; } export function run(): number { return r().length; }",
  "a field that holds a string":
    "interface P { x: number } function mk(o: any): P { return o; } function rd(p: P): string { return '' + (p.x + 1); } export function run(): number { return rd(mk({ x: 'abc' })).length; }",
  "a type argument that lies":
    "function id<T>(x: any): T { return x; } function n(x: number): string { return typeof x; } export function run(): number { return n(id<number>('a')).length; }",
  "a caught value":
    "function n(x: string): string { return typeof x; } export function run(): number { try { throw 5; } catch (e: any) { return n(e).length; } }",
  "a key for a number":
    "function n(x: number): string { return typeof x; } export function run(): number { let s = 0; for (const k in { a: 1 }) s = s + n(k as any).length; return s; }",
  null: "function f(s: string): string { return typeof s; } export function run(): number { return f(null).length * 100 + f('a').length; }",
  "a number for a string":
    "function f(s: string): string { return typeof s; } export function run(): number { return f(5).length; }",
  "a number for a Boolean":
    "function f(s: boolean): string { return '' + s; } export function run(): number { return f(5).length; }",
  "a number answered for a string":
    "function f(): string { return 5; } export function run(): number { return (typeof f()).length * 10 + ('' + (f() + 1)).length; }",
  "no answer for a string":
    "function f(k: number): string { if (k > 1) return 'a'; } export function run(): number { return (typeof f(0)).length * 10 + (typeof f(2)).length; }",
  "no answer for a Boolean":
    "function f(k: number): boolean { if (k > 1) return true; } export function run(): number { return ('' + f(0)).length * 10 + ('' + f(2)).length; }",
  "a missing argument":
    "function f(a: string, b: string): string { return typeof b; } export function run(): number { return f('a').length; }",
  "an argument too many":
    "function f(a: string): string { return a; } export function run(): number { return f('a', 5).length; }",
  "a generic function":
    "function id<T>(x: T): T { return x; } function n(s: string): string { return typeof s; } export function run(): number { return n(id<string>(5 as any)).length + n(id('a')).length * 10; }",
  "a parameter written through arguments":
    "function f(a: number): string { arguments[0] = 'abc'; return typeof a; } export function run(): number { return f(1).length; }",
  "a character that is not there":
    "function f(c: string): string { return typeof c; } export function run(): number { const s = 'ab'; return f(s[7]).length * 100 + f(s.charAt(7)).length; }",
  "a closure":
    "export function run(): number { const f = (x: string): string => typeof x; return f('a').length * 10 + f(3 as any).length; }",
  "a closure that is replaced":
    "export function run(): number { let f = (x: string): string => 'a' + x; const g: any = (x: any): any => 5; f = g; return (typeof f('a')).length; }",
};

const KIND =
  "function kind(v: any): number { return v === undefined ? 1 : typeof v === 'string' ? 2 : typeof v === 'number' ? 3 : 4; } ";
const LENGTH = "function f(s: string): number { return s.length; } ";

/** What reviews of earlier versions found: values that have their type but do not show it, and calls that hide one. */
const REVIEWED: Record<string, string> = {
  "a string built in a loop":
    "export function run(): number { let s = ''; for (let i = 0; i < 4; i++) s = s + 'a'; return f(s); }",
  "a string read from an object":
    "export function run(): number { const o = { t: 'abc', n: 2 }; const v = o.t; return f(v) * 100 + f(o.t + '!') * 10 + f(`v${o.n}`); }",
  "a string or another":
    "export function run(): number { const o = { t: '' }; return f(o.t || 'zz') + f(('a', 'bcd')); }",
  "a stored parameter":
    "function g(s: string): number { s = s + '!'; return s.length; } export function run(): number { return g('ab'); }",
  "a function that may end without an answer":
    "function g(k: 'a' | 'b'): string { switch (k) { case 'a': return 'x'; case 'b': return 'y'; } } export function run(): number { return kind(g('c' as any)) * 10 + kind(g('a')); }",
  "a loop that only ends in an answer":
    "function g(k: number): string { while (true) { k = k + 1; if (k > 5) return 'a' + k; } } export function run(): number { return f(g(0)); }",
  "an overload":
    "function g(x: string): number; function g(x: string, y: number): number; function g(x: string, y: number = 1): number { return kind(x) + y; } export function run(): number { return g(5 as any) * 10 + g('a', 2); }",
  "what the library only claims":
    "export function run(): number { return g(JSON.stringify(undefined)); } function g(s: string): number { return kind(s) * 10 + (s === undefined ? 1 : 2); }",
  "a function that is replaced":
    "function g(s: boolean): number { return kind(s); } export function run(): number { function h(): boolean { return true; } (h as any) = () => 5; return g(h()); }",
  "a template in a module with dynamic strings":
    "let log = ''; function g(s: string): string { log += s; return `<${s}>`; } export function run(): number { log = ''; return f(g('a')) + log.length; }",
  "a rest parameter beside it":
    "function join(sep: string, ...p: string[]): string { return p.join(sep); } export function run(): number { return f(join(',', 'a', 'b')); }",
  "its arguments object":
    "function g(s: string): number { return kind(arguments[0]); } export function run(): number { return g('a'); }",
  "a constant of the module": "const K = 'abc'; export function run(): number { return f(K); }",
  "a method of the program behind a method of strings":
    "export function run(): number { const q: any = /b/; q[Symbol.replace] = () => 5; const z: RegExp = q; return g('abc'.replace(z, 'x')); } function g(s: string): number { return kind(s); }",
  "a field read before it is stored":
    "let s = 0; class A { constructor() { this.init(); } init(): void {} } class B extends A { x: string = 'a'; init(): void { s = g(this.x); } } function g(x: string): number { return kind(x); } export function run(): number { new B(); return s; }",
};

/** The same for fields and methods: `any`, an assertion or a silenced error reaches the value. */
const MEMBERS: Record<string, string> = {
  "any stored through a method":
    "class M { k: number = 1; put(n: number): void { this.k = n; } } export function run(): number { const m = new M(); m.put('z' as any); return kind(m.k); }",
  "any stored into a field":
    "class M { k: number = 1; } export function run(): number { const m = new M(); (m.k as any) = 'z'; return kind(m.k); }",
  "any stored by a pattern with a default":
    "export function run(): number { const p = { x: 1 }; [p.x = 5] = ['s'] as any; return kind(p.x); }",
  "a field that is never stored":
    "class U { k!: number; } export function run(): number { const u = new U(); const z = u.k; return kind(z); }",
  "an optional field":
    "interface T { a: number; b?: number } function k(o: T): number { return kind(o.b); } export function run(): number { return k({ a: 1 }) * 10 + k({ a: 1, b: 2 }); }",
  "a deleted field":
    "class D { x: number = 1; } export function run(): number { const d: any = new D(); delete d.x; const e: D = d; return kind(e.x); }",
  "a defined property":
    "class D { x: number = 1; } export function run(): number { const d = new D(); Object.defineProperty(d, 'x', { value: 'abc' }); return kind(d.x); }",
  "Object.assign behind a string":
    "export function run(): number { const p = { x: 1 }; const O: any = Object; O['assign'](p, { x: 's' }); return kind(p.x); }",
  "a wider type that stores a string":
    "class Q { x: number = 1; } function w(o: { x: number | string }): void { o.x = 'long'; } export function run(): number { const q = new Q(); w(q); return kind(q.x); }",
  "a getter with any":
    "class G { get v(): number { return 'abc' as any; } } export function run(): number { return kind(new G().v); }",
  "an overriding method with any":
    "class A { m(): number { return 1; } } class B extends A { m(): any { return 'abc'; } } export function run(): number { const a: A = new B(); return kind(a.m()); }",
  "an overriding field with any":
    "class A { v: number = 1; } class B extends A { v: any = 'abc'; } export function run(): number { const a: A = new B(); return kind(a.v); }",
  "a spread of any":
    'interface C { w: number } function load(s: string): C { return { w: 1, ...JSON.parse(s) }; } export function run(): number { const z = load(\'{"w":"5"}\'); const w = z.w; return kind(w); }',
  "an assertion in parentheses":
    "interface P { x: number } const w: P = { x: 1 }; export function run(): number { const p = ({} as P); const q = p.x; return kind(q) * 10 + kind(w.x); }",
  "Object.assign taken by a pattern":
    "export function run(): number { const p = { x: 1 }; const { 'assign': a } = Object as any; a(p, { x: 's' }); const q = p.x; return kind(q); }",
  "Object.assign taken by a key":
    "export function run(): number { const p = { x: 1 }; const k = 'assign'; const a = (Object as any)[k]; a(p, { x: 's' }); const q = p.x; return kind(q); }",
  "a method among the values of its object":
    "const o = { m(x: number): number { const q = x; return kind(q); } }; export function run(): number { const f: any = Object.values(o)[0]; return f('a') * 10 + o.m(1); }",
  "a static field without a value":
    "class C { static x: number; x: number; constructor() { this.x = 1; } } export function run(): number { const q = C.x; return kind(q) * 10 + kind(new C().x); }",
  "a constructor that returns early":
    "class P { x!: number; constructor(k: number) { if (k === 1) return; this.x = k; } g(): number { const q = this.x; return kind(q); } } export function run(): number { return new P(1).g(); }",
  "a constructor behind an object":
    "class P { x: number; constructor(x: number) { this.x = x; } g(): number { const q = this.x; return kind(q); } } export function run(): number { const a = new P(1); const C: any = a.constructor; return new C('s').g(); }",
  "a constructor behind this":
    "class P { x: number; static made: P; static { this.made = new (this as any)('s'); } constructor(x: number) { this.x = x; } g(): number { const q = this.x; return kind(q); } } export function run(): number { return P.made.g() * 10 + new P(1).g(); }",
  "a constructor called by this":
    "let s = 0; class P { x: number; constructor(x: number) { this.x = x; const q = x; s = s * 10 + kind(q); } static { new this('a' as any); } } const p = new P(1); export function run(): number { return s; }",
  "a method taken by a pattern":
    "class P { m(v: number): number { const q = v; return kind(q); } } export function run(): number { const p = new P(); let f: any; ({ m: f } = p); return f('s') * 10 + p.m(1); }",
  "a method taken by a key":
    "class P { m(v: number): number { const q = v; return kind(q); } } export function run(): number { const p = new P(); const k = 'm' + ''; const f: any = (p as any)[k]; return f('s') * 10 + p.m(1); }",
  "a method taken from its class":
    "class A { x: number = 1; toString(): string { const q = this.x; return q === undefined ? 'none' : 'k'; } } export function run(): number { const a = new A(); const o: { toString(): string } = { toString: a.toString }; return o.toString().length * 10 + a.toString().length; }",
  "an object made from a prototype":
    "class P { x: number = 1; g(): number { const q = this.x; return kind(q); } } export function run(): number { const p = new P(); return Object.create(Object.getPrototypeOf(p)).g() * 10 + p.g(); }",
  "a variable that later takes an element":
    "class S { lo: number = 1; a: number[] = [4, 9]; max(): number { let m = this.lo; for (let i = 0; i < 2; i++) { if (this.a[i] > m) m = this.a[i]; } return m; } } export function run(): number { return new S().max(); }",
  "a silenced error":
    "export function run(): number { const p = { x: 1 };\n// @ts-ignore\nconst o: { x: number } = {};\nreturn kind(o.x) * 10 + p.x; }",
  "an error TypeScript reports":
    "function m(): { x: number } { return {}; } export function run(): number { const p = { x: 1 }; return kind(m().x) * 10 + p.x; }",
  "a guard that lies about an object":
    "function isC(o: object): o is { x: number } { return true; } function k(o: { x: number }): number { return kind(o.x); } export function run(): number { const p = { x: 1 }; const q = {}; if (isC(q)) return k(q) * 10 + p.x; return 0; }",
  "a method that may end without an answer":
    "class S { k: 'a' | 'b' = 'a'; area(): number { switch (this.k) { case 'a': return 1; case 'b': return 2; } } } export function run(): number { const s = new S(); return s.area() + 1; }",
};

/** Accepted without an error or an assertion, and wrong: [program, the answer with the option]. */
const BELIEVED: Record<string, readonly [source: string, answer: number]> = {
  "a field read before its constructor stores it": [
    "let s = 0; class A { constructor() { this.init(); } init(): void {} } class B extends A { x: number = 7; init(): void { s = kind(this.x); } } export function run(): number { new B(); return s; }",
    3,
  ],
  "an object without the field, stored through a wider type": [
    "interface W { p: { x: number } | {} } function put(a: W): void { a.p = {}; } export function run(): number { const b: { p: { x: number } } = { p: { x: 1 } }; put(b); return kind(b.p.x); }",
    3,
  ],
  "a method that overrides one with a wider parameter": [
    "class P { m(o: {}): number { return 0; } } class Q extends P { m(o: { x: number }): number { return kind(o.x); } } export function run(): number { const p: P = new Q(); return p.m({}) + { x: 1 }.x * 0; }",
    3,
  ],
};

/** Types that hold, and the bytes a module with them may have. */
const SOUND: Record<string, readonly [source: string, bytes: number]> = {
  "a string parameter": [
    "function f(s: string, n: number): number { let h = 0; for (let i = 0; i < n; i++) h = (h * 31 + s.charCodeAt(i % s.length)) | 0; return h; } export function run(): number { return f('hello', 20000); }",
    1000,
  ],
  "Boolean results": [
    "function even(n: number): boolean { return n === 0 ? true : odd(n - 1); } function odd(n: number): boolean { return n === 0 ? false : even(n - 1); } export function run(): number { return even(10) ? 1 : 0; }",
    200,
  ],
  "a string result": [
    "function shout(s: string, up: boolean): string { return up ? s + '!' : s; } export function run(): number { return shout('ab', true).length; }",
    1500,
  ],
  "number fields": [
    "class V { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } } function len(a: V): number { return a.x + a.y; } export function run(): number { return len(new V(1, 2)); }",
    25_000,
  ],
  "a method with numbers": [
    "class Acc { t: number = 0; add(n: number, w: number): void { this.t = this.t + n * w; } } export function run(): number { const a = new Acc(); for (let i = 0; i < 9; i++) a.add(i, 3); return a.t; }",
    25_000,
  ],
};

async function build(source: string | Record<string, string>, options: PreparedBenchmarkOptions) {
  const files = typeof source === "string" ? { "entry.ts": source } : source;
  const built = await compilePreparedBenchmark({ files, entry: "entry.ts" }, options);
  if (!built.ok) throw new Error(built.error);
  const { instance } = await WebAssembly.instantiate(built.binary as BufferSource, {});
  return { answer: (instance.exports.run as () => unknown)(), bytes: built.binary.length };
}

async function inNode(source: string): Promise<unknown> {
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext };
  const { outputText } = ts.transpileModule(source, { compilerOptions });
  return (await import(`data:text/javascript,${encodeURIComponent(outputText)}`)).run();
}

describe.each(["standalone", "linear"] as const)("#9019 trusted types (%s)", (target) => {
  it.each(Object.entries(PROGRAMS))("answer what JavaScript answers: %s", async (_name, source) => {
    expect((await build(source, { target, trustTypes: true })).answer).toBe(await inNode(source));
  });

  it.each(Object.entries({ ...REVIEWED, ...MEMBERS }))(
    "answer what JavaScript answers for %s",
    async (_name, source) => {
      const program = KIND + LENGTH + source;
      expect((await build(program, { target, trustTypes: true })).answer).toBe(await inNode(program));
    },
  );

  it.each(Object.entries(BELIEVED))("believe TypeScript for %s", async (_name, [source, believed]) => {
    const program = KIND + source;
    const inJavaScript = await inNode(program);
    expect(believed).not.toBe(inJavaScript);
    expect((await build(program, { target })).answer).toBe(inJavaScript);
    expect((await build(program, { target, trustTypes: true })).answer).toBe(believed);
  });

  it("leave a function alone that a namespace hands out", async () => {
    const files = {
      "m.ts": `${KIND}export let last = 0; function f(v: string): void { last = kind(v); } export { f }; f('a');`,
      "entry.ts":
        "import * as ns from './m'; export function run(): number { const o: any = ns; o.f(5); return ns.last; }",
    };
    expect((await build(files, { target, trustTypes: true })).answer).toBe(3);
  });

  it.each(Object.entries(SOUND))("shrink the module: %s", async (_name, [source, bytes]) => {
    const trusted = await build(source, { target, optimizeLevel: 3, trustTypes: true });
    expect(trusted.answer).toBe(await inNode(source));
    expect(trusted.bytes).toBeLessThan(target === "linear" ? bytes + 15_000 : bytes);
    expect(trusted.bytes * 1.3).toBeLessThan((await build(source, { target, optimizeLevel: 3 })).bytes);
  });
});
