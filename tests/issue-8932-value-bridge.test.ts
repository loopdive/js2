// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8932) Strings, arrays and objects through the exports of a standalone module. */
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { compile, compileMulti, type CompileOptions, type CompileResult } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

type Api = Record<string, (...args: any[]) => any>;

async function load(result: CompileResult): Promise<Api> {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary as BufferSource))).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return wrapCompiledExports(result, instance) as Api;
}

const SOURCE = `
interface Tree { v: number; kids: Tree[] }
export function text() { return "é😀"; }
export function len(t: string) { return t.length; }
export function sum(a: number[]) { let r = 0; for (const x of a) r += x; return r; }
export function up(p: { x: number; name: string }) { return { name: p.name.toUpperCase(), x: p.x + 1 }; }
export function join(a: string[], sep = "-") { return a.join(sep); }
export function opt(a: string, b?: string) { return b === undefined ? a + "!" : a + b; }
export function rest(a: string, ...r: number[]) { return a + r.length + r.join(); }
export function nested() { return { l: [1, { k: "v" }, [2, "s"]], r: { a: "x", b: 2, c: [true, null, undefined] } }; }
export function readMap(x: Map<string, number>) { return x.get("k")! + 1; }
export function makeMap() { return new Map([["a", 1]]); }
export function id(x: any) { return x; }
export function flip(x: Uint8Array) { const r = new Uint8Array(x.length); for (let i = 0; i < x.length; i++) r[i] = x[i]! ^ 255; return r; }
export function floats() { return new Float64Array([1.5, 2]); }
export function later(d: Date) { return new Date(d.getTime() + 1000); }
export function bad(s: string): string { throw new RangeError("bad " + s); }
export async function soon(s: string) { await null; return { s: s + "!" }; }
export async function never(s: string): Promise<string> { await null; throw new TypeError(s); }
export function cyclic() { const a: any = { n: 1 }; a.self = a; return a; }
export function kindOf(x: string | number | undefined) { return typeof x; }
export function next(x: number | undefined) { return x === undefined ? "none" : x + 1; }
export function field(x: { a: number | string }) { return typeof x.a; }
export function treeSum(t: Tree): number { let s = t.v; for (const k of t.kids) s += treeSum(k); return s; }
export function total(o: { lines: { qty: number; price?: number }[] }) { return o.lines.reduce((s, l) => s + l.qty * (l.price ?? 1), 0); }
export const arrow = (s: string) => s + "?";
export default function main(s: string) { return "d" + s; }
export function add(a: number, b: number) { return a + b; }
interface Point { x: number; label?: string; size?: number }
interface Named extends Point { name: string }
export function point(s: string): Point { return { x: s.length }; }
export function named(s: string): Named[] { return [{ x: 1, name: s, size: 3 }]; }
export function spread(s: string) { return { ...named(s)[0]!, x: 2 }; }
export function pair(s: string): [string, number] { return [s, s.length]; }
export function entries(o: { a: number }) { return Object.entries(o); }
export function both(a?: string, b?: string) { return String(a) + String(b); }
export function middle(a: string, n = 5, c = "C") { return a + n + c; }
export function a0(s: string) { return s + "0"; }
export async function soonFloats(n: number) { await null; return new Float32Array([n]); }
export function maybeBytes(n: number): Uint8Array | null { return n ? new Uint8Array([n]) : null; }
`;

const CALLS: [name: string, ...args: unknown[]][] = [
  ["text"],
  ["len", "abc"],
  ["sum", [1, 2, 3.5]],
  ["up", { x: 4, name: "bo" }],
  ["join", ["a", "b"]],
  ["join", ["a", "b"], "+"],
  ["opt", "a"],
  ["opt", "a", "b"],
  ["rest", "a"],
  ["rest", "a", 1, 2],
  ["nested"],
  ["readMap", new Map([["k", 4]])],
  ["makeMap"],
  ["id", { a: [1, { b: "c" }], n: null }],
  ["id", undefined],
  ["id", null],
  ["id", false],
  ["id", -0],
  ["id", Number.NaN],
  ["flip", new Uint8Array([1, 2, 255])],
  ["floats"],
  ["later", new Date(5)],
  ["bad", "x"],
  ["soon", "x"],
  ["never", "x"],
  ["cyclic"],
  ["kindOf", 1],
  ["kindOf", "a"],
  ["kindOf"],
  ["next", 1],
  ["next", undefined],
  ["field", { a: 1 }],
  ["field", { a: "x" }],
  [
    "treeSum",
    {
      v: 1,
      kids: [
        { v: 2, kids: [] },
        { v: 3, kids: [{ v: 4, kids: [] }] },
      ],
    },
  ],
  ["total", { lines: [{ qty: 2, price: 1.5 }, { qty: 3 }] }],
  ["arrow", "a"],
  ["default", "a"],
  ["add", 1, 2],
  ["point", "ab"],
  ["named", "ab"],
  ["spread", "ab"],
  ["pair", "ab"],
  ["entries", { a: 5 }],
  ["both", undefined, "b"],
  ["middle", "a", undefined, "c"],
  ["a0", "x"],
  ["soonFloats", 1.5],
  ["maybeBytes", 7],
  ["maybeBytes", 0],
];

const JAVASCRIPT = ts.transpileModule(SOURCE, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;

async function answers(api: Api): Promise<unknown[]> {
  const results: unknown[] = [];
  for (const [name, ...args] of CALLS) {
    try {
      results.push([name, await api[name]!(...args)]);
    } catch (error) {
      results.push([name, "threw", (error as Error).name, (error as Error).message]);
    }
  }
  return results;
}

const expected = async (): Promise<unknown[]> =>
  answers((await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(JAVASCRIPT)}`)) as Api);

describe("#8932 values through standalone exports", () => {
  it.each<[string, () => Promise<CompileResult>]>([
    ["TypeScript", () => compile(SOURCE)],
    ["optimized", () => compile(SOURCE, { optimize: 3 })],
    ["JavaScript", () => compile(JAVASCRIPT, { fileName: "a.js" })],
    ["IR path", () => compile(SOURCE, { ir: true })],
    [
      "re-exports",
      () =>
        compileMulti({ "./a.ts": `export * from "./b"; export { default } from "./b";`, "./b.ts": SOURCE }, "./a.ts"),
    ],
  ])(
    "gives what JavaScript gives: %s",
    async (_label, build) => {
      expect(await answers(await load(await build()))).toEqual(await expected());
    },
    120_000,
  );

  it("hides its own exports", async () => {
    const result = await compile(SOURCE);
    expect(Object.keys(await load(result)).filter((name) => name.startsWith("__js2b_"))).toEqual([]);
    expect(result.dts).not.toContain("__js2b_");
    expect(JSON.stringify(result.exportSignatures)).not.toContain("__js2b_");
  });

  it("keeps a string function small", async () => {
    const result = await compile(`export function hi(name: string, mark = "!") { return "hi " + name + mark; }`, {
      optimize: 3,
      wit: true,
    });
    const api = await load(result);
    expect([api.hi!("bo"), api.hi!("bo", "?")]).toEqual(["hi bo!", "hi bo?"]);
    expect(() => api.hi!(5)).toThrow("Argument 1 must be a string, got number");
    // (#9434) 2,477 bytes: texts built from pieces share a buffer.
    expect(result.binary.length).toBeLessThan(2_600);
    expect(result.wit).not.toContain("js2b");
  });

  it.each<[string, string, CompileOptions]>([
    ["a module of numbers and booleans", "export function f(a: number, b: boolean) { return b ? a : -a; }", {}],
    ["a WASI module", "export function f(a: string) { return a + 1; }", { target: "wasi" }],
  ])("leaves %s alone", async (_label, source, options) => {
    const automatic = await compile(source, options);
    const off = await compile(source, { ...options, hostBridge: "off" });
    expect(Buffer.from(automatic.binary).equals(Buffer.from(off.binary))).toBe(true);
  });

  it("keeps an untyped JavaScript function's number a number, and its strings strings", async () => {
    const source = `
export function add(a, b) { return a + b; }
export function twice(a) { return add(a, a); }
export function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
export function count(a, b) { return arguments.length; }
export function same(a, b) { return a === b && 1 / a === 1 / b; }`;
    const result = await compile(source, { fileName: "a.js", emitWat: true });
    expect(result.wat).toMatch(/\(func \$fib (?:\(param f64\) \(result f64\)|\(type \d+\)\n\s+\(local \$\$ir)/);
    const api = await load(result);
    expect([api.add!("a", "b"), api.add!(1, 2), api.twice!("x"), api.fib!(20)]).toEqual(["ab", 3, "xx", 6765]);
    expect([api.count!("q"), api.count!(), api.count!(1, 2, 3), api.same!("a", "a")]).toEqual([1, 0, 3, false]);
  });

  it("lets untyped JavaScript number functions work without the wrapper", async () => {
    const source =
      "export function add(a, b) { return a + b; }\nexport function mean(a, b) { return (a + b) / 2; }\n" +
      "export function less(a, b) { return a < b; }";
    const { binary } = await compile(source, { fileName: "add.js" });
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    const { add, mean, less } = instance.exports as Api;
    expect([add!(2, 3), add!(1.5, 1e10), mean!(2, 3), less!(1, 2)]).toEqual([5, 10000000001.5, 2.5, 1]);
  });

  it("exports a function held by a constant", async () => {
    const api = await load(await compile("const add = (a: number, b: number) => a + b;\nexport { add };"));
    expect(api.add!(1.5, 2)).toBe(3.5);
  });

  it("refuses what cannot cross instead of losing it", async () => {
    const api = await load(
      await compile(`export function take(v: any): string { return typeof v; }
export function counter(s: string) { return { n: 1, next() { return 2; } }; }
export async function soon(s: string): Promise<any> { return s === "a" ? Symbol("x") : s; }
export function repeat(s: string, n: number) { return s.repeat(n); }
function hidden(s: string) { return s; }
export { hidden as "a name", hidden as plain };`),
    );
    expect(() => api.take!(/a/)).toThrow("cannot take a RegExp");
    expect(() => api.take!(new ArrayBuffer(1))).toThrow("cannot take a ArrayBuffer");
    expect(() => api.counter!("a")).toThrow("cannot hand a function");
    expect(() => api.repeat!("a", -1)).toThrow(RangeError);
    const symbol = api.soon!("a");
    const text = api.soon!("b");
    await expect(symbol).rejects.toThrow("cannot hand a symbol");
    expect(await text).toBe("b");
    expect(api.plain!("p")).toBe("p");
  });

  it("compiles an object literal with a numeric `done` next to an iterator", async () => {
    const api = await load(
      await compile(`export function f(): number {
  const state: any = { done: 0, value: 1 };
  let n = state.value;
  for (const x of new Set([1, 2])) n += x;
  return n;
}`),
    );
    expect(api.f!()).toBe(4);
  });
});
