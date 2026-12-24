// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9018) A declared type is a hint on the Prepared path: each program answers what its JavaScript answers in Node. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";

type Files = Record<string, string>;

async function run(files: Files, target: "standalone" | "linear"): Promise<unknown> {
  const wholeProgram = { kind: "prepared-program-required", version: 1 } as const;
  const result = await compileMulti(files, "entry.ts", { allowJs: true, target, wholeProgram });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return (instance.exports.run as () => unknown)();
}

async function inNode(source: string): Promise<unknown> {
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext };
  const { outputText } = ts.transpileModule(source, { compilerOptions });
  return (await import(`data:text/javascript,${encodeURIComponent(outputText)}`)).run();
}

/** Programs whose types do not hold at run time. */
const WRONG: Files = {
  "an argument":
    "function f(x: number) { return x + 1; } export function run(): number { return (f('5' as any) as any) === '51' ? 1 : 0; }",
  "an argument that is converted":
    "function f(x: number): number { return x * 2; } export function run(): number { const o: any = { v: '5' }; return f(o.v); }",
  "a variable":
    "export function run(): number { const o: any = { v: '5' }; const x: number = o.v; return (x + 1 as any) === '51' ? 1 : 0; }",
  "a result":
    "function g(): number { const o: any = { v: '5' }; return o.v; } export function run(): number { return (g() + 1 as any) === '51' ? 1 : 0; }",
  "a result that depends on itself":
    "function g(n: number): number { return n > 0 ? g(n - 1) : ('5' as any); } export function run(): number { return (g(3) + 1 as any) === '51' ? 1 : 0; }",
  "a field":
    "class P { x: number; constructor() { this.x = 0; } } export function run(): number { const p = new P(); (p as any).x = '5'; return (p.x + 1 as any) === '51' ? 1 : 0; }",
  "an element past the end":
    "export function run(): number { const a: number[] = [1]; const x: number = a[Number('3')]!; return x === undefined ? 1 : 0; }",
  "an element past the end of a typed array":
    "function f(n: number) { return n === undefined ? 1 : 0; } export function run(): number { const a = new Int32Array(2); return f(a[Number('3')]!); }",
  "a missing key":
    "export function run(): number { const m: Map<string, number> = new Map(); const x: number = m.get('b')!; return x === undefined ? 1 : 0; }",
  "a write through a wider array type":
    "export function run(): number { const a: number[] = [1]; const b: (number | string)[] = a; b.push('x'); return (a[1]! + 1 as any) === 'x1' ? 1 : 0; }",
  "a variable without a value": "export function run(): number { let x!: number; return x === undefined ? 1 : 0; }",
};

/** TypeScript whose types hold, and are no more than its JavaScript. */
const SYNTAX: Files = {
  "an interface":
    "interface P { x: number; y: number } function f(p: P): number { return p.x * p.y; } export function run(): number { return f({ x: 3, y: 4 }); }",
  "an array":
    "function sum(a: number[]): number { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]!; return s; } export function run(): number { return sum([1, 2, 3]); }",
  "a class as a type, and its method":
    "class P { x: number; constructor(x: number) { this.x = x; } add(n: number): number { return this.x + n; } } function f(p: P): number { return p.add(4); } export function run(): number { return f(new P(3)); }",
  "an abstract class":
    "abstract class A { abstract k: number; abstract g(): number; h(): number { return this.g() + 1; } } class B extends A { k: number = 4; g(): number { return this.k; } } export function run(): number { return new B().h(); }",
  overloads:
    "function f(a: number): number; function f(a: string): number; function f(a: any): number { return typeof a === 'string' ? a.length : a; } export function run(): number { return f('abc') + f(4); }",
  "type parameters":
    "function id<T>(x: T): T { return x; } class Box<T> { v: T; constructor(v: T) { this.v = v; } } export function run(): number { return id<number>(3) + new Box<number>(4).v; }",
  "a type guard":
    "function isS(x: unknown): x is string { return typeof x === 'string'; } export function run(): number { const v: unknown = 'abc'; return isS(v) ? v.length : 0; }",
  "typed patterns":
    "function f({ a, b }: { a: number; b: number }, [c]: number[]): number { return a + b + c!; } export function run(): number { return f({ a: 1, b: 2 }, [3]); }",
  "a typed callback":
    "export function run(): number { return [1, 2, 3].reduce((a: number, b: number): number => a + b, 0); }",
  assertions:
    "const c = { a: 1 } satisfies Record<string, number>; export function run(): number { return <number>c.a + c!.a + (c as any).a; }",
  "fields that are only declared":
    "class A { x!: number; y?: string; declare z: number; } export function run(): number { return Object.keys(new A()).length; }",
  "a variable that gets its value later":
    "export function run(): number { let x: number; let s: number = 0; for (let i: number = 0; i < 5; i++) { x = i * 2; s = s + x; } return s; }",
  "a parameter `this`":
    "const o = { a: 2, f(this: { a: number }, b: number): number { return this.a + b; } }; export function run(): number { return o.f(3); }",
};

describe.each(["standalone", "linear"] as const)("#9018 a declared type is a hint (%s)", (target) => {
  it.each(Object.entries({ ...WRONG, ...SYNTAX }))("%s", async (_name, source) => {
    expect(await run({ "entry.ts": source }, target)).toBe(await inNode(source));
  });

  it("a function of another module", async () => {
    const files = {
      "m.ts": "export function f(x: number): number { return x + 1; }",
      "entry.ts":
        "import { f } from './m'; export function run(): number { return (f('5' as any) as any) === '51' ? 1 : 0; }",
    };
    expect(await run(files, target)).toBe(1);
  });

  it("a function the entry module exports from another one keeps its interface", async () => {
    const files = {
      "m.ts": "export function twice(x: number) { return x * 2; }",
      "entry.ts": "export { twice } from './m'; export function run(): number { return 7; }",
    };
    expect(await run(files, target)).toBe(7);
  });

  it("a recursive function of numbers needs no dynamic value", async () => {
    const source =
      "function fib(n: number): number { return n < 2 ? n : fib(n - 1) + fib(n - 2); } export function run(): number { return fib(20); }";
    const built = await compilePreparedBenchmark({ files: { "entry.ts": source }, entry: "entry.ts" }, { target });
    expect(built.ok && built.binary.length).toBeLessThan(400);
    expect(await run({ "entry.ts": source }, target)).toBe(6765);
  });
});
