// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8930) `type i32 = number;` and `: i32` on the Prepared path: what a program stores is converted, on both backends. */
import { describe, expect, it } from "vitest";
import { compileMulti as compileForUsers } from "../src/index.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";

const TYPES = [
  ...["i8", "u8", "i16", "u16", "i32", "u32", "f32", "f64"].map((name) => `type ${name} = number;`),
  ...["i64", "u64"].map((name) => `type ${name} = bigint;`),
].join("\n");

type Files = Record<string, string>;

async function compile(files: Files, target: "standalone" | "linear") {
  const wholeProgram = { kind: "prepared-program-required", version: 1 } as const;
  return compileMulti(files, "entry.ts", { allowJs: true, target, wholeProgram });
}

/** What a user calls, which compiles the JavaScript of a TypeScript program. */
const compileAsUser: typeof compile = (files, target) => compileForUsers(files, "entry.ts", { target });

async function run(files: Files, target: "standalone" | "linear", make = compile): Promise<unknown> {
  const result = await make(files, target);
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return (instance.exports.run as () => unknown)();
}

/** `body` is the body of `run`, unless the program spells it. */
const program = (source: string): Files => ({
  "entry.ts": `${TYPES}\n${source.includes("function run") ? source : `export function run(): number { ${source} }`}`,
});

const VALUES: readonly (readonly [name: string, source: string, expected: number])[] = [
  // What each type makes of a value it cannot hold.
  ["i8 wraps", "let a: i8 = 127; a = a + 1; return a;", -128],
  ["u8 wraps", "let a: u8 = 255; a = a + 1; return a;", 0],
  ["u8 of a negative number", "const a: u8 = -1; return a;", 255],
  ["i16 wraps", "let a: i16 = 32767; a = a + 1; return a;", -32768],
  ["u16 wraps", "let a: u16 = 0; a = a - 1; return a;", 65535],
  ["i32 wraps", "let a: i32 = 2147483647; a = a + 1; return a;", -2147483648],
  ["i32 of a literal it cannot hold", "const a: i32 = 2147483648; return a;", -2147483648],
  ["i32 drops a fraction", "const a: i32 = -7.9; return a;", -7],
  ["i32 of NaN", "const zero: f64 = 0; const a: i32 = zero / zero; return a;", 0],
  ["i32 has no -0", "const a: i32 = -0; return 1 / a;", Infinity],
  ["u32 is read as a positive number", "let a: u32 = 0; a = a - 1; return a / 2;", 2147483647.5],
  ["f32 rounds", "const a: f32 = 0.1; return a;", Math.fround(0.1)],
  ["f64 keeps the value", "const a: f64 = 0.1; return a;", 0.1],
  ["i64 wraps", "let a: i64 = 9223372036854775807n; a = a + 1n; return Number(a);", -(2 ** 63)],
  ["u64 wraps", "let a: u64 = 0n; a = a - 1n; return Number(a >> 32n);", 4294967295],
  // Arithmetic is the double's until it is stored.
  ["a product before its store", "const a: i32 = 100000; const b: i32 = 100000; return a * b;", 10000000000],
  ["a stored product", "const a: i32 = 100000; const b: i32 = a * a; return b;", 1410065408],
  // Every kind of store.
  ["compound stores", "let a: u8 = 200; a += 100; a *= 3; a <<= 1; return a;", 8],
  ["i64 compound stores", "let a: i64 = 1n; a <<= 63n; a -= 1n; return Number(a >> 32n);", 2147483647],
  ["a right operand with an effect", "let n = 0; let a: i32 = 1; a += (n = 5, 1.5); return a * 10 + n;", 25],
  ["the stored value is the answer", "let a: i32 = 0; const b = (a = 1.5); return a * 10 + b;", 11],
  ["a step nothing reads", "let a: f32 = 1; void a++; return a;", 2],
  [
    "a field of a union of classes",
    "class A { x: i32 = 0; } class B { x: i32 = 0; } const p = Number('1') > 0 ? new A() : new B(); p.x = 1.5; p.x += 1.5; return p.x;",
    2,
  ],
  [
    "a default that reads a parameter of an outer function",
    "const f = (a: i32) => { const g = (b: i32, c = a) => b * 10 + c; return g(1.5); }; return f(2.5);",
    12,
  ],
  [
    "a default with a typed parameter of its own",
    "const f = (a: i32, g = (x: i32) => x) => g(a) + a; return f(1.5);",
    2,
  ],
  [
    "a name like a converted parameter's",
    "function f(a: i32, a_given: i32): number { return a * 10 + a_given; } export function run(): number { return f(1.5, 2.5); }",
    12,
  ],
  ["prefix and postfix steps", "let a: u8 = 255; const b = a++; const c = --a; return b * 1000 + c;", 255255],
  ["a step as a statement", "let a: i32 = 2147483647; a++; return a;", -2147483648],
  ["an i64 step", "let a: i64 = 5n; const b = a++; return Number(a * 10n + b);", 65],
  ["an f32 step", "let a: f32 = 0.1; a++; return a;", Math.fround(Math.fround(0.1) + 1)],
  ["a loop", "let sum: i32 = 0; for (let i: i32 = 0; i < 10; i++) sum += i; return sum;", 45],
  ["a loop that wraps", "let n = 0; for (let i: u8 = 250; i !== 4; i++) n++; return n;", 10],
  ["logical assignment", "let a: i32 = 0; a ||= 2.5; return a;", 2],
  [
    "an array element behind a typed index",
    "const i: i32 = 0; const a = [0.5, 1]; a[i] = 1.5; a[i] += 1.25; a[i]++; return a[0];",
    3.75,
  ],
  ["a field named by a literal", "class P { x: i32 = 0; } const p = new P(); p['x'] = 1.5; return p.x;", 1],
  [
    "an effect-free key",
    "class P { x: i32 = 0; } const ps = [new P(), new P()]; const i = 1; ps[+i].x += 2.5; return ps[1].x;",
    2,
  ],
  ["a second declaration without the type", "var a: i32 = 1; var a = 2.5; return a;", 2],
  ["a type in parentheses", "let a: (u8) = 257; return a;", 1],
  [
    "a value of the type's name",
    "function i32(v: number): number { return v | 0; } export function run(): number { let a: i32 = 1.5; return a + i32(2.5); }",
    3,
  ],
  ["a name the edits use", "let __operand__: i32 = 1; __operand__ += 2.5; __operand__++; return __operand__;", 4],
  ["a comment in a target", "class P { x: i32 = 0; } const p = new P(); p /* __operand__ */ .x += 1.5; return p.x;", 1],
  [
    "a Math the conversions do not call",
    "function f(Math: number): number { return Math + 1; } export function run(): number { const a: i32 = 1.5; return f(a); }",
    2,
  ],
  // Parameters, results and captured variables.
  [
    "a parameter and a result",
    "function f(a: i32): i32 { return a / 2; } export function run(): number { return f(7.9); }",
    3,
  ],
  [
    "an argument of any type",
    "const words = new Int32Array(2); function f(a: i32): i32 { return a + 1; } export function run(): number { words[1] = 5; const i = Number('1'); return f(words[i]) + f(words[i + 9]); }",
    7,
  ],
  [
    "a function that is also a value",
    "const words = new Int32Array(1); words[0] = 1; function f(a: i32): number { return a; } export function run(): number { const g = f; return g(1.5) + f(2.5); }",
    3,
  ],
  [
    "a function called with a spread",
    "function f(a: i32): number { return a; } export function run(): number { return f(...[1.5]); }",
    1,
  ],
  [
    "a function an export list names",
    "function f(a: u8): number { return a; } export { f }; export function run(): number { return f(257); }",
    1,
  ],
  [
    "an exported function",
    "export function f(a: u8): number { return a; } export function run(): number { return f(257); }",
    1,
  ],
  [
    "an argument that is a store",
    "function f(a: u8): number { return a; } export function run(): number { let b: i32 = 0; return f((b = 257.5)) + f(b++) + b; }",
    260,
  ],
  [
    "a written parameter",
    "function f(a: u8): number { a += 1; return a; } export function run(): number { return f(511); }",
    0,
  ],
  [
    "a default",
    "function f(a: i32 = 1.5): f64 { return a; } export function run(): number { return f() + f(2.5); }",
    3,
  ],
  [
    "an i64 parameter",
    "function f(a: u64, n: i32): u64 { return a << BigInt(n); } export function run(): number { return Number(f(-1n, 32) >> 32n); }",
    4294967295,
  ],
  [
    "a result without a parameter",
    "function f(): i32 { if (1 < 2) return 1.5; return 2; } export function run(): number { return f(); }",
    1,
  ],
  [
    "the result of an inner function is its own",
    "function f(): i32 { const g = (): number => 1.5; return g() * 2; } export function run(): number { return f(); }",
    3,
  ],
  ["a nested function", "function f(a: i32, b: number): i32 { a += b; return a; } return f(1.5, 1.7);", 2],
  ["an arrow function", "const f = (a: i32): i32 => a / 2; return f(7.9);", 3],
  ["an arrow function that stores its parameter", "const f = (a: u8): number => { a++; return a; }; return f(255);", 0],
  ["a captured variable", "let n: i32 = 0; const f = () => { n += 1.5; }; f(); f(); return n;", 2],
  ["a module variable", "let g: i32 = 1.5; export function run(): number { g += 1.9; return g; }", 2],
  // Classes.
  [
    "a field",
    "class P { x: i32 = 1.5; } export function run(): number { const p = new P(); p.x += 1.7; return p.x; }",
    2,
  ],
  [
    "a field without an initializer",
    "class P { x: u8; constructor(x: f64) { this.x = x; } } export function run(): number { return new P(257).x; }",
    1,
  ],
  [
    "a step of a field in an array",
    "class P { x: u8 = 255; } export function run(): number { const a = [new P()]; a[0].x++; return a[0].x; }",
    0,
  ],
  [
    "an i64 field",
    "class P { x: i64 = 0n; } export function run(): number { const p = new P(); p.x -= 1n; return Number(p.x); }",
    -1,
  ],
  [
    "a method and an accessor",
    "class P { v: i32 = 0; set x(v: i32) { this.v = v * 2; } get x(): u8 { return this.v; } add(a: i32, b: number): i32 { return a + b; } } export function run(): number { const p = new P(); p.x = 128.9; return p.x * 10 + p.add(1.9, 2.5); }",
    3,
  ],
];

/** A type alias that only looks like one, or a use that keeps its meaning. */
const UNCHANGED: typeof VALUES = [
  [
    "an alias of another name",
    "type int = number; export function run(): number { const a: int = 1.5; return a; }",
    1.5,
  ],
  ["an element type", "const a: i32[] = [1.5]; return a[0];", 1.5],
  ["a cast", "return (1.5 as i32);", 1.5],
];

describe("#8930 fixed-width number types", () => {
  for (const target of ["standalone", "linear"] as const)
    for (const [name, source, expected] of [...VALUES, ...UNCHANGED])
      it(`${target}: ${name}`, async () => {
        expect(await run(program(source), target)).toBe(expected);
      });

  it.each([...VALUES, ...UNCHANGED])("for a user: %s", async (_name, source, expected) => {
    expect(await run(program(source), "standalone", compileAsUser)).toBe(expected);
  });

  it("names the place that a user cannot give such a type", async () => {
    const { errors } = await compileAsUser(program("let a: i32 = 1; ({ a } = { a: 1.5 }); return a;"), "standalone");
    expect(errors).toMatchObject([{ message: expect.stringContaining("fixed-width"), line: 11 }]);
  });

  it("takes a type from another module", async () => {
    const files = {
      "types.ts": TYPES.replaceAll("type ", "export type "),
      "entry.ts": `import type { i32, u8 as byte } from "./types";
        const f = (a: byte): i32 => a / 2;
        const three: import("./types").i32 = 3.5;
        export function run(): number { return f(261) + three; }`,
    };
    expect(await run(files, "linear")).toBe(5);
  });

  it("converts what another module or the host passes", async () => {
    const files = {
      "u.js": `import { f } from "./f"; export function g(v) { return f(v); }`,
      "f.ts": `${TYPES} export function f(a: i32): number { return a; }`,
      "entry.ts": `import { f } from "./f"; import { g } from "./u"; export { f };
        export function run(): number { return f(1.5) + g(2.5); }`,
    };
    const { binary } = await compile(files, "linear");
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    const { run, f } = instance.exports as Record<string, (value?: number) => number>;
    expect([run!(), f!(3.5)]).toEqual([3, 3]);
  });

  it("keeps `require` an ordinary function in a file with a conversion", async () => {
    const files = {
      "p.ts": `${TYPES} export class P { x: i32 = 0; }`,
      "u.js": `import { P } from "./p";
        function require(n) { return { k: n.length }; }
        const { k } = require("abcd");
        export function set() { const p = new P(); p.x = 1.5; return p.x + k; }`,
      "entry.ts": `import { set } from "./u"; export function run(): number { return set(); }`,
    };
    expect(await run(files, "linear")).toBe(5);
  });

  it("leaves a type of the same name that is no such alias alone", async () => {
    const source = "type i32 = string; export function run(): number { const a: i32 = 'ab'; return a.length + 0.5; }";
    expect(await run({ "entry.ts": source }, "linear")).toBe(2.5);
  });

  it.each([
    ["a destructuring assignment", "let a: i32 = 1; let b = 2; [a, b] = [b, a]; return a;"],
    ["a loop head", "let a: i32 = 1; for (a of [1.5]) {} return a;"],
    ["an optional parameter", "const f = (a?: i32) => a; return f(1)!;"],
    [
      "a compound store through a call",
      "const o = { v: 1 }; class P { x: i32 = 0; } const p = new P(); const f = () => p; f().x += 1; return o.v;",
    ],
    [
      "a store through an accessor",
      "class P { x: i32 = 0; } const q = new P(); class Q { get p() { return q; } } const h = new Q(); h.p.x += 1; return q.x;",
    ],
    ["a shorthand destructuring target", "let a: i32 = 1; ({ a } = { a: 1.5 }); return a;"],
    ["an optional field", "class P { x?: i32; } const p = new P(); p.x = undefined; return 0;"],
    ["a default that reads a typed parameter", "const f = (a: i32, b = a) => b; return f(1.5);"],
    [
      "a pattern whose default reads a typed parameter",
      "const f = (a: i32, { b = a } = {} as any) => b; return f(1.5);",
    ],
    ["a shorthand property in a default", "const f = (a: i32, b = { a }) => b.a; return f(1.5);"],
    [
      "an accessor behind a constant key",
      "class P { x: i32 = 0; } const p = new P(); class H { get o() { return p; } } const h = new H(); const k = 'o'; h[k].x += 1; return p.x;",
    ],
    ["a property of an interface", "interface P { x: i32 } const p: P = { x: 1.5 }; return p.x;"],
    [
      "a union of differently typed fields",
      "class A { x: i32 = 0; } class B { x: f64 = 0; } const p = Number('1') > 0 ? new A() : new B(); p.x = 1.5; return p.x;",
    ],
    ["the old value of an f32 step", "let a: f32 = 0.5; return a++;"],
    ["a Math of the program", "const Math = { fround: (v: number) => 7 }; const a: f32 = Math.fround(1); return a;"],
  ])("refuses %s", async (_name, source) => {
    const { success, errors } = await compile(program(source), "linear");
    expect(success).toBe(false);
    expect(errors[0]?.message).toMatch(/fixed-width|f32 step/);
  });
});
