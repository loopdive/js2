// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9270) An exported function is compiled as its JavaScript, whatever types it declares. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { ts } from "../src/ts-api.js";

type Files = Readonly<Record<string, string>>;
type Target = "standalone" | "linear";

async function built(files: Files, target: Target) {
  const result = await compilePreparedBenchmark({ files, entry: "entry.ts" }, { target });
  if (!result.ok) throw new Error(result.error);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return { exports: instance.exports as Record<string, (...args: unknown[]) => unknown>, size: result.binary.length };
}

async function inNode(source: string): Promise<unknown> {
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext };
  const { outputText } = ts.transpileModule(source, { compilerOptions });
  return (await import(`data:text/javascript,${encodeURIComponent(outputText)}`)).run();
}

/** An exported function, and calls of it with values its types allow and with others. */
const PROGRAMS: Readonly<Record<string, readonly [string, string]>> = {
  "a string": ["f(s: string): number { return (typeof s + s.length).length; }", "f('abc') * 100 + f([1, 2] as any)"],
  "a string result": ["f(s: string): string { return s + 1; }", "f('ab').length * 10 + (f(5 as any) as any)"],
  "a string and a number": [
    "f(s: string, n: number): number { return n ? f(s, n - 1) + 1 : s.length; }",
    "f('abc', 5)",
  ],
  "a number and a string result": ["f(n: number): string { return 'n' + n; }", "f(12).length"],
  "an object": [
    "f(p: { x: number }): number { return typeof p.x === 'string' ? 1 : p.x; }",
    "f({ x: 7 }) * 10 + f({ x: 'a' } as any)",
  ],
  "an array": ["f(a: number[]): number { return (typeof a[0]).length; }", "f([1]) * 10 + f([true] as any)"],
  "an optional number": [
    "f(a: number, b?: number): number { return b === undefined ? a : (typeof b).length; }",
    "f(2) * 100 + f(1, 3) * 10 + f(1, true as any)",
  ],
  "a default": ["f(x: number = 3): number { return x; }", "f() * 10 + f(4)"],
  "a default behind a number": [
    "f(a: number, b: number = 3): number { return a + (typeof b).length; }",
    "f(1) * 10 + f(1, true as any)",
  ],
  "a rest parameter": ["f(...a: number[]): number { return a.length + (typeof a[0]).length; }", "f('x' as any, 2)"],
  "a type parameter": ["f<T>(x: T): T { return x; }", "typeof f<any>('a') === 'string' ? 1 : 0"],
  "a union": ["f(x: string | number): number { return typeof x === 'string' ? 1 : 2; }", "f('a') * 10 + f(1)"],
  "a literal type": ["f(x: 0 | 1): number { return x; }", "f(1)"],
  "a bigint": ["f(x: bigint): number { return (typeof x).length; }", "f(5n) * 10 + f(5 as any)"],
  "a callback": ["f(g: (n: number) => number): number { return (typeof g(1)).length; }", "f(() => true as any)"],
  this: ["f(this: void, x: number): number { return x; }", "f(4)"],
};

/** A function of numbers in another module, and the exports of the entry module. */
const EXPORTED: Readonly<Record<string, readonly [string, string, string]>> = {
  "a name": ["export function f(x: number): number { return x + 1; }", "export { f as g } from './m';", "g"],
  "an import": [
    "export function f(x: number): number { return x + 1; }",
    "import { f } from './m'; export { f };",
    "f",
  ],
  "a star": ["export function f(x: number): number { return x + 1; }", "export * from './m';", "f"],
  "the default": [
    "export default function f(x: number): number { return x + 1; }",
    "export { default } from './m';",
    "default",
  ],
};

describe.each(["standalone", "linear"] as const)("#9270 exported functions (%s)", (target) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, [f, calls]) => {
    const source = `export function ${f} export function run(): number { return ${calls}; }`;
    const { exports } = await built({ "entry.ts": source }, target);
    expect(exports.run!()).toBe(await inNode(source));
  });

  it.each(Object.entries(EXPORTED))("%s of another module needs no dynamic value", async (_name, [m, entry, name]) => {
    const { exports, size } = await built({ "m.ts": m, "entry.ts": entry }, target);
    expect(exports[name]!(4)).toBe(5);
    expect(size).toBeLessThan(200);
  });

  it("a recursive function another module calls needs no dynamic value", async () => {
    const files = {
      "m.ts": "export function fib(n: number): number { return n < 2 ? n : fib(n - 1) + fib(n - 2); }",
      "entry.ts": "export { fib } from './m';",
    };
    const { exports, size } = await built(files, target);
    expect(exports.fib!(20)).toBe(6765);
    expect(size).toBeLessThan(400);
  });

  it("a wrong argument to a function the module also exports from elsewhere", async () => {
    const files = {
      "m.ts": "export function f(x: number): number { return (typeof x).length; }",
      "entry.ts": "import { f } from './m'; export { f }; export function run(): number { return f(true as any); }",
    };
    const { exports } = await built(files, target);
    expect([exports.run!(), exports.f!(1)]).toEqual([7, 6]);
  });

  it("many functions through one star", async () => {
    const names = Array.from({ length: 40 }, (_, index) => `f${index}`);
    const m = names.map((name, index) => `export function ${name}(x: number): number { return x + ${index}; }`);
    const { exports } = await built({ "m.ts": m.join("\n"), "entry.ts": "export * from './m';" }, target);
    expect(names.map((name) => exports[name]!(1))).toEqual(names.map((_, index) => index + 1));
  });

  it("one function with two names, a parameter with its name, and one without a name", async () => {
    const source =
      "export function f(f: number): number { return f * 2; } export { f as g }; export default function (x: number): number { return x + 1; }";
    const { exports } = await built({ "entry.ts": source }, target);
    expect([exports.f!(2), exports.g!(3), exports.default!(4)]).toEqual([4, 6, 5]);
  });

  it("the modules run in the order of the source", async () => {
    const files = {
      "log.ts":
        "let n = 0; export function put(x: number): void { n = n * 10 + x; } export function get() { return n; }",
      "a.ts": "import { put } from './log'; put(1); export function f(x: number): number { return x; }",
      "b.ts": "import { put } from './log'; put(2);",
      "entry.ts":
        "export { f } from './a'; import './b'; import { get } from './log'; export function run(): number { return get(); }",
    };
    expect((await built(files, target)).exports.run!()).toBe(12);
  });
});

it("#9270 an exported async function answers a promise on standalone", async () => {
  const source =
    "export async function f(x: string): Promise<string> { return x; } export function run(): number { return typeof f(1 as any).then === 'function' ? 1 : 0; }";
  expect((await built({ "entry.ts": source }, "standalone")).exports.run!()).toBe(1);
});
