// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10009) A TypeScript file without its types is a JavaScript file: js2 finds what its values are, and a compile that
// asks TypeScript for a program throws.
import { describe, expect, it, vi } from "vitest";
import { compile, compileMulti } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { compileMulti as compilePrepared } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { laneOptions } from "./helpers/backend-parity.js";

vi.mock("../src/type-checker.js", async (original) => ({
  ...(await original<typeof import("../src/type-checker.js")>()),
  createProgram() {
    throw new Error("asked TypeScript");
  },
}));

/** Each has a `run` that answers a number. */
const PROGRAMS: Readonly<Record<string, string>> = {
  "classes with fields and parameter properties": `
    interface Shape { area(): number }
    abstract class Named implements Shape { constructor(readonly name: string) {} abstract area(): number; }
    class Rect extends Named { constructor(private w: number, public h = 2) { super("rect"); } area(): number { return this.w * this.h; } }
    export function run(): number { const shapes: Shape[] = [new Rect(3), new Rect(4, 5)]; let sum = 0; for (const s of shapes) sum += s.area(); return sum; }`,
  "generic functions and callbacks": `
    function map<T, U>(xs: readonly T[], f: (x: T, i: number) => U): U[] { const r: U[] = []; for (let i = 0; i < xs.length; i++) r.push(f(xs[i]!, i)); return r; }
    export function run(): number { return map(["a", "bc"], (x, i) => x.length * 10 + i).reduce((a, b) => a + b, 0); }`,
  "a wrong annotation": `
    const n: number = "4" as any; function add(a: number, b: number): number { return a + b; }
    export function run(): number { return add(n, 1) as any === "41" ? 1 : 0; }`,
  "a closure that writes its parameter": `
    function total(v: number): number { const g = (x: number): number => { let s = 0; while (x > 0) { s += x; x--; } return s; }; return g(v); }
    let calls = 0; export function run(): number { calls++; return total(calls + 3); }`,
  "enums, namespaces and unions": `
    enum Kind { A = 2, B } namespace Units { export const k = 100; }
    type Value = { kind: Kind.A; n: number } | { kind: Kind.B; s: string };
    const size = (v: Value): number => (v.kind === Kind.A ? v.n : v.s.length);
    export function run(): number { return size({ kind: Kind.A, n: 5 }) + size({ kind: Kind.B, s: "abc" }) * Units.k; }`,
  "arguments, undefined and globalThis": `
    function count(this: void, ..._rest: unknown[]): number { return arguments.length; }
    export function run(): number { let x: number | undefined; return count(1, 2) + (x === undefined ? 10 : 0) + (typeof globalThis === "object" ? 100 : 0); }`,
};

const asJavaScript = (source: string): string =>
  ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;

const run = (binary: Uint8Array): unknown => {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  return (exports.run as () => unknown)();
};

describe.each(["wasmgc", "linear"] as const)("on %s", (backend) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, source) => {
    const { errors, binary } = await compile(source, { ...laneOptions(backend), ir: true, fileName: "main.ts" });
    expect(errors).toEqual([]);
    const { run: inNode } = await import(
      `data:text/javascript,${encodeURIComponent(`${asJavaScript(source)}//${backend}`)}`
    );
    expect(run(binary)).toBe(inNode());
  });

  it("modules", async () => {
    const files = {
      "./shapes.ts": `export interface Point { x: number } export let made = 0; export default function point(x: number): Point { made++; return { x }; }`,
      "./main.ts": `import point, { made, type Point } from "./shapes.ts"; import * as shapes from "./shapes.ts";
        export function run(): number { const p: Point = point(4); shapes.default(1); return p.x * 10 + made; }`,
    };
    const { errors, binary } = await compileMulti(files, "./main.ts", { ...laneOptions(backend), ir: true });
    expect(errors).toEqual([]);
    expect(run(binary)).toBe(42);
  });
});

const prepared = (files: Record<string, string>, entry: string) =>
  compilePrepared(files, entry, {
    ...laneOptions("wasmgc"),
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });

it("compiles to the bytes of its JavaScript", async () => {
  const typed = `export function sum(a: number, b: number): number { return a * b + 1; }`;
  const main = (from: string): string => `import { sum } from "${from}"; export function run() { return sum(3, 4); }`;
  const ofTyped = await prepared({ "sum.ts": typed, "main.js": main("./sum.ts") }, "main.js");
  const ofScript = await prepared({ "sum.js": typed.replace(/: number/g, ""), "main.js": main("./sum.js") }, "main.js");
  expect(ofTyped.errors).toEqual([]);
  expect(ofTyped.binary).toEqual(ofScript.binary);
});

// `undefined` is a value of the result; a function without a value has none.
it.each(["export { u }", "export { u as alias }"])("a function that returns undefined: %s", async (how) => {
  const source = `function u() { return undefined; } export function main(): number { u(); return 1; } ${how};`;
  expect((await prepared({ "main.ts": source }, "main.ts")).errors).toEqual([]);
});

it("adds the parameter that a closure writes to a number", async () => {
  const source = `export function total(v: number): number {
    const g = (x: number): number => { let s = 0; while (x > 0) { s += x; x--; } return s; };
    return g(v);
  }`;
  const { binary } = await prepared({ "main.ts": source }, "main.ts");
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  expect((exports.total as (v: number) => number)(4)).toBe(10);
});

// Each link asks what the links before it mean: without memory that doubles the work per link.
it("reads a long chain of calls", async () => {
  const source = `export function f(o) { return o${".next()".repeat(40)}; }`;
  expect((await prepared({ "main.js": source }, "main.js")).errors).toEqual([]);
}, 60_000);

describe("exports whose functions the flow finds", () => {
  const cases: Readonly<
    Record<string, readonly [files: Record<string, string>, args: readonly unknown[], expected: unknown]>
  > = {
    "a function that reads `arguments`": [
      { "./main.js": `export function f() { return arguments.length * 10 + arguments[1]; }` },
      [1, 2, 3],
      32,
    ],
    "a wrapper that hands `arguments` on": [
      {
        "./main.js": `const later = (g) => function () { return g.apply(this, arguments); }; export const f = later((a, b) => a + ":" + b);`,
      },
      [1, 2],
      "1:2",
    ],
    "one of two functions, of which the second takes more": [
      {
        "./main.ts": `const one = (a: number) => a; const two = (a: number, b: number) => a * 10 + b; export const f = [one, two][1];`,
      },
      [1, 2],
      12,
    ],
    "one of two functions, of which one has a rest parameter": [
      {
        "./main.js": `const none = []; export const f = none.length > 0 ? (a, b) => a * 10 + b : (...all) => all.length;`,
      },
      [1, 2, 3, 4],
      4,
    ],
    "a bound method": [
      {
        "./main.ts": `const o = { k: 1, m(a: number, b: number) { return this.k + a * b; } }; export const f = o.m.bind({ k: 2 } as any);`,
      },
      [3, 4],
      14,
    ],
    "a built-in from a pattern": [{ "./main.ts": `export const { min: f } = Math;` }, [4, 2, 3], 2],
    "a member of a module namespace": [
      {
        "./main.ts": `import * as all from "./a.ts"; export const { made: f } = all;`,
        "./a.ts": `const make = (k: number) => (x: number) => x * k; export const made = make(3);`,
      },
      [2],
      6,
    ],
    "a declared function of a module namespace": [
      {
        "./main.ts": `import * as all from "./a.ts"; export const { add: f } = all;`,
        "./a.ts": `export function add(a: number, b: number) { return a + b; }`,
      },
      [2, 3],
      5,
    ],
    "the default export of a module namespace": [
      {
        "./main.ts": `import * as all from "./a.ts"; export const f = all.default;`,
        "./a.ts": `const make = (k: number) => (x: number) => x * k; export default make(5);`,
      },
      [2],
      10,
    ],
    "a member of a nested namespace": [
      {
        "./main.ts": `namespace N { export namespace M { export function h(s: string) { return s + "h"; } } } import M = N.M; export const f = M.h;`,
      },
      ["a"],
      "ah",
    ],
  };
  it.each(Object.entries(cases))("%s", async (_name, [files, args, expected]) => {
    const [entry] = Object.keys(files);
    const result = await compileMulti(files, entry!, { target: "standalone" });
    expect(result.errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    const { f } = wrapCompiledExports(result, instance) as Record<string, (...args: readonly unknown[]) => unknown>;
    expect(f!(...args)).toBe(expected);
  });
});

/** More functions and calls than the flow follows. */
const TOO_LARGE = `const many = [() => {}, ${"{},".repeat(632)}][0] as any; let ${Array.from({ length: 150 }, (_, i) => `x${i}`)}; ${"many();".repeat(1050)}`;

describe("the main of a command", () => {
  it.each([
    ["ends in a callback without a result", `() => Promise.resolve(1).then(() => {})`, true],
    ["is one of two functions", `[1].length > 0 ? () => {} : () => { console.log("other"); }`, true],
    ["answers an object", `async () => ({ a: 1 })`, false],
    ["answers a promise of values", `() => Promise.all([1, 2])`, false],
  ])("%s", async (_name, main, starts) => {
    const { hasMain } = await compile(`export const main = ${main};`, { target: "wasi", fileName: "main.ts" });
    expect(hasMain).toBe(starts);
  });
});

describe("a program that is too large for the flow", () => {
  it.each(["async function main() {", "const main = () => {", "const main = async () => {"])(
    "runs %s",
    async (head) => {
      const { hasMain } = await compile(`${TOO_LARGE} export ${head} console.log("ran"); }`, {
        target: "wasi",
        fileName: "main.ts",
      });
      expect(hasMain).toBe(true);
    },
  );

  it("does not run a main that answers a value", async () => {
    const source = `${TOO_LARGE} export async function main() { return 5; }`;
    expect((await compile(source, { target: "wasi", fileName: "main.ts" })).hasMain).toBe(false);
  });

  it("refuses a store that may be to a field of fixed width", async () => {
    const source = `type u8 = number; class A { v: u8 = 0; }
      export function run(): number { ${TOO_LARGE} const make = () => ({ a: new A() }); const made = make(); made.a.v = 300; return made.a.v; }`;
    const { errors } = await prepared({ "main.ts": source }, "main.ts");
    expect(errors.map(({ message }) => message)).toEqual([
      "a store to a field of this name in a value without a known type",
    ]);
  });
});

describe("stores to a field of fixed width", () => {
  it.each([
    [
      "an interface that extends another",
      `interface I { a: A } interface J extends I { z: 1 } const j: J = JSON.parse('{"a":{}}'); j.a.v = 300; return j.a.v;`,
      44,
    ],
    ["an intersection", `const j: A & { z: number } = JSON.parse("{}"); j.v = 300; return j.v;`, 44],
    [
      "a pattern with another written type",
      `const f = ({ q = new A() }: { q?: { v: number } }) => { q.v = 300.5; return q.v; }; return f({ q: { v: 1 } });`,
      300.5,
    ],
    ["an object of another shape", `const o = { v: 1 }; o.v = 300; return o.v;`, 300],
    ["a record of numbers", `const o: Record<string, number> = {}; o.v = 300; return o.v!;`, 300],
    ["a value reached through any", `const r: any = { a: { v: 1 } }; r.a.v = 300; return r.a.v;`, 300],
    ["a value called any", `let x: any = { v: 1 }; x.v = 300.5; return x.v;`, 300.5],
  ])("%s", async (_name, body, expected) => {
    const source = `type u8 = number; class A { v: u8 = 0; static made = 0; } export function run(): number { ${body} }`;
    const { errors, binary } = await prepared({ "main.ts": source }, "main.ts");
    expect(errors).toEqual([]);
    expect(run(binary)).toBe(expected);
  });
});

it.each([
  ["a call", `kept.get(k)!.v = 300;`],
  ["a parameter typed by its context", `const f: (a: A) => void = (x) => { x.v = 300; }; f(kept.get(k)!);`],
  ["a pattern of a loop", `for (const { a } of [{ a: kept.get(k)! }]) a.v = 300;`],
  ["a written this", `function f(this: A) { this.v = 300; } f.call(kept.get(k)!);`],
])("refuses a store to a member of a value that nothing tells: %s", async (_name, body) => {
  const source = `type u8 = number; class A { v: u8 = 0; }
    export function run(): number { const k = {}; const kept = new WeakMap<object, A>([[k, new A()]]); ${body} return 1; }`;
  const { errors } = await prepared({ "main.ts": source }, "main.ts");
  expect(errors.map(({ message }) => message)).toEqual([
    "a store to a field of this name in a value without a known type",
  ]);
});

it("reads a long chain of aliases", async () => {
  const chain = Array.from({ length: 40 }, (_, i) => `type T${i + 1} = T${i} | T${i};`).join(" ");
  const source = `type T0 = number; ${chain} export function run(x: T40): number { return 1; }`;
  expect((await compile(source, { fileName: "main.ts" })).errors).toEqual([]);
}, 60_000);
