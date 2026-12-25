// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9270) An exported function is compiled as its JavaScript, whatever types it declares. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { ts } from "../src/ts-api.js";

type Files = Readonly<Record<string, string>>;
type Graphs = Readonly<Record<string, Files>>;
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

const FIB = "function fib(n: number): number { return n < 2 ? n : fib(n - 1) + fib(n - 2); }";

/** The ways a function of numbers gets from its module to the exports of the entry module. */
const EXPORTED: Graphs = {
  "a name": { "m.ts": `export ${FIB}`, "entry.ts": "export { fib } from './m';" },
  "an import": { "m.ts": `export ${FIB}`, "entry.ts": "import { fib } from './m'; export { fib };" },
  "a star": { "m.ts": `export ${FIB}`, "entry.ts": "export * from './m';" },
  "a default function": { "m.ts": `export default ${FIB}`, "entry.ts": "export { default as fib } from './m';" },
  "a default value": { "m.ts": `${FIB} export default fib;`, "entry.ts": "export { default as fib } from './m';" },
  "a list of names": { "m.ts": `${FIB} export { fib as f };`, "entry.ts": "export { f as fib } from './m';" },
  "two modules": { "a.ts": `export ${FIB}`, "m.ts": "export { fib } from './a';", "entry.ts": "export * from './m';" },
};

const M = "export function f(x: number): number { return x + 1; }";

/** Exports of the type of a function, beside `g`. */
const TYPES_ONLY: Graphs = {
  "an imported type": { "m.ts": M, "entry.ts": "import type { f } from './m'; export { f };" },
  "an import of a type": { "m.ts": M, "entry.ts": "import { type f } from './m'; export { f };" },
  "an export of types": { "m.ts": M, "entry.ts": "export type { f } from './m';" },
  "an export of a type": { "m.ts": M, "entry.ts": "export { type f } from './m';" },
  "a star of types": { "m.ts": M, "entry.ts": "export type * from './m';" },
  "a type through a star": { "a.ts": M, "m.ts": "export type { f } from './a';", "entry.ts": "export * from './m';" },
};

describe.each(["standalone", "linear"] as const)("#9270 exported functions (%s)", (target) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, [f, calls]) => {
    const source = `export function ${f} export function run(): number { return ${calls}; }`;
    const { exports } = await built({ "entry.ts": source }, target);
    expect(exports.run!()).toBe(await inNode(source));
  });

  it.each(Object.entries(EXPORTED))("%s: a function of numbers needs no dynamic value", async (_name, files) => {
    const { exports, size } = await built(files, target);
    expect(exports.fib!(20)).toBe(6765);
    // Three levels of `fib` in itself (#9381) are 900 bytes; the dynamic values alone are several thousand.
    expect(size).toBeLessThan(1000);
  });

  it.each(Object.entries(TYPES_ONLY))("%s is no function for the host", async (_name, files) => {
    const entry = `${files["entry.ts"]} export function g(x: number): number { return x; }`;
    const { exports } = await built({ ...files, "entry.ts": entry }, target);
    expect([exports.f, exports.g!(3)]).toEqual([undefined, 3]);
  });

  it("names that a source could hold, and one that is no identifier", async () => {
    const files = {
      "m.ts": M,
      "entry.ts":
        "const host$f0 = 5; export { f as 'a-b' } from './m'; export default function (x: number): number { return x + host$f0; } export function g<T>(x: number): number { return x; }",
    };
    const { exports } = await built(files, target);
    expect([exports["a-b"]!(1), exports.default!(1), exports.g!(1)]).toEqual([2, 6, 1]);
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
