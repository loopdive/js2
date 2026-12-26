// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7862 — `JSON.stringify` of a tuple-typed value.
 *
 * A TS tuple lowers to a closed `__tuple_N` struct the native JSON codec had no arm for, so every tuple-typed value —
 * including `await Promise.all([a, b])`, which TypeScript types as a tuple — was a #1599 compile refusal on both the
 * standalone and the JS-host target. The value is now opened into the codec's `$ObjVec` array arm. Each row compares
 * in Wasm against Node's answer.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports, wrapCompiledExports } from "../src/runtime.js";

type Target = "standalone" | "gc";

async function stringifiesTo(target: Target, body: string, want: string): Promise<number> {
  const r = await compile(
    `export function test(): number { const got: any = (() => { ${body} })(); return got === ${JSON.stringify(want)} ? 1 : 0; }`,
    { fileName: "t.ts", target, skipSemanticDiagnostics: true },
  );
  expect(r.success, r.errors.map((e) => e.message).join("; ")).toBe(true);
  const imports = target === "standalone" ? {} : buildImports(r.imports, undefined, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, r.importObject);
  (imports as { setInstance?: (i: WebAssembly.Instance) => void }).setInstance?.(instance);
  return (wrapCompiledExports(r, instance).test as () => number)();
}

const ROWS: [string, string, string][] = [
  ["a mixed tuple literal", `const t: [number, string] = [1, "a"]; return JSON.stringify(t);`, `[1,"a"]`],
  ["a nested tuple", `const t: [[number, number], number] = [[1, 2], 3]; return JSON.stringify(t);`, `[[1,2],3]`],
  [
    "an undefined element as null",
    `const t: [number, undefined] = [1, undefined]; return JSON.stringify(t);`,
    `[1,null]`,
  ],
  ["boolean and null elements", `const t: [boolean, null] = [true, null]; return JSON.stringify(t);`, `[true,null]`],
  ["a nullable string element", `const t: [string | null, number] = [null, 2]; return JSON.stringify(t);`, `[null,2]`],
  ["a number-or-string element", `const t: [number | string, number] = ["a", 2]; return JSON.stringify(t);`, `["a",2]`],
  ["the empty tuple", `const t: [] = []; return JSON.stringify(t);`, `[]`],
  [
    "a tuple inside an array literal",
    `const t: [number, string] = [1, "a"]; return JSON.stringify([t, 2]);`,
    `[[1,"a"],2]`,
  ],
  ["a static indent", `const t: [number, string] = [1, "a"]; return JSON.stringify(t, null, 2);`, `[\n  1,\n  "a"\n]`],
  [
    "a function replacer",
    `const t: [number, number] = [1, 2]; return JSON.stringify(t, (k: any, v: any) => (typeof v === "number" ? v * 10 : v));`,
    `[10,20]`,
  ],
];

describe.each<Target>(["standalone"])("#7862 JSON.stringify of a tuple (%s)", (target) => {
  it.each(ROWS)("serialises %s", async (_name, body, want) => {
    expect(await stringifiesTo(target, body, want)).toBe(1);
  });

  it("serialises a tuple-typed parameter", async () => {
    const r = await compile(
      `function p(t: [number, string]): string { return JSON.stringify(t); }
       export function test(): number { return p([1, "a"]) === '[1,"a"]' ? 1 : 0; }`,
      { fileName: "t.ts", target, skipSemanticDiagnostics: true },
    );
    expect(r.success, r.errors.map((e) => e.message).join("; ")).toBe(true);
    const imports = target === "standalone" ? {} : buildImports(r.imports, undefined, r.stringPool);
    const { instance } = await WebAssembly.instantiate(r.binary, r.importObject);
    (imports as { setInstance?: (i: WebAssembly.Instance) => void }).setInstance?.(instance);
    expect((wrapCompiledExports(r, instance).test as () => number)()).toBe(1);
  });

  // The awaited value is #7869's (null today), so this row pins only that the tuple-typed result compiles.
  it("compiles JSON.stringify of an awaited Promise.all of a literal list", async () => {
    const r = await compile(
      `export async function pa(): Promise<string> {
         const r = await Promise.all([Promise.resolve(1), Promise.resolve(2)]);
         return JSON.stringify(r);
       }`,
      { fileName: "t.ts", target, skipSemanticDiagnostics: true },
    );
    expect(r.success, r.errors.map((e) => e.message).join("; ")).toBe(true);
  });

  // A refusal, not a wrong answer: these tuple-typed values are not a closed tuple of their static length.
  it.each([
    ["an optional element", `const t: [number, string?] = [1]; return JSON.stringify(t);`],
    ["a rest element", `const t: [number, ...string[]] = [1, "a", "b"]; return JSON.stringify(t);`],
    ["a nested optional element", `const t: [[number, string?], number] = [[1], 2]; return JSON.stringify(t);`],
    [
      "an optional tuple inside a union",
      `const t: [[number, string?] | null, number] = [[1], 2]; return JSON.stringify(t);`,
    ],
    [
      "a rest tuple inside a union",
      `const t: [[number, ...string[]] | null, number] = [[1], 2]; return JSON.stringify(t);`,
    ],
    [
      "an optional tuple or undefined",
      `const t: [[number, string?] | undefined, number] = [[1], 2]; return JSON.stringify(t);`,
    ],
    // Stored lossily by the tuple struct: undefined reads back as false / 0, a symbol in an array as its id.
    [
      "a boolean-or-undefined element",
      `const t: [boolean | undefined, number] = [undefined, 2]; return JSON.stringify(t);`,
    ],
    [
      "an array of boolean-or-undefined",
      `const t: [(boolean | undefined)[], number] = [[undefined], 2]; return JSON.stringify(t);`,
    ],
    ["a void element", `const t: [void, number] = [undefined, 2]; return JSON.stringify(t);`],
    ["an array of symbols", `const t: [symbol[], number] = [[Symbol()], 2]; return JSON.stringify(t);`],
    // An array element's holes read back as 0 / false, and a tuple stored as an array element reads as null.
    ["an array of primitives", `const t: [number[], string[]] = [[1, 2], ["a"]]; return JSON.stringify(t);`],
    ["a holey number array", `const t: [number[], number] = [new Array<number>(2), 1]; return JSON.stringify(t);`],
    ["a holey boolean array", `const t: [boolean[], number] = [[true, , false], 2]; return JSON.stringify(t);`],
    [
      "a tuple held as a number array",
      `const p: [number, number] = [1, 2]; const t: [number[], number] = [p, 3]; return JSON.stringify(t);`,
    ],
    [
      "a tuple held as a string array",
      `const p: [string, string] = ["a", "b"]; const t: [string[], number] = [p, 3]; return JSON.stringify(t);`,
    ],
    // Builtins, boxed primitives and bigint the generic codec misserialises; bigint must throw.
    ["a Date element", `const t: [Date, number] = [new Date(0), 2]; return JSON.stringify(t);`],
    ["a Map element", `const t: [Map<string, number>, number] = [new Map(), 2]; return JSON.stringify(t);`],
    ["a typed-array element", `const t: [Uint8Array, number] = [new Uint8Array(2), 2]; return JSON.stringify(t);`],
    ["a boxed-string element", `const t: [String, number] = [new String("a"), 2]; return JSON.stringify(t);`],
    ["a bigint element", `const t: [bigint, number] = [1n, 2]; return JSON.stringify(t);`],
    [
      "an iterable of tuples",
      `const t: [Iterable<[number, number]>, number] = [[[1, 3]], 2]; return JSON.stringify(t);`,
    ],
    // The type fact carries no object shape, so an object element could hold a tuple the generic codec misreads.
    ["an object element", `const t: [{ a: number }, number] = [{ a: 1 }, 2]; return JSON.stringify(t);`],
    [
      "a tuple inside an object element",
      `const t: [{ a: [number, number] }, number] = [{ a: [1, 2] }, 2]; return JSON.stringify(t);`,
    ],
    [
      "an optional tuple inside an object element",
      `const t: [{ a: [number, string?] }, number] = [{ a: [1] }, 2]; return JSON.stringify(t);`,
    ],
    [
      "an entries pair inside an object element",
      `const o: any = { a: 1 }; const t: [{ a: [string, any] }, number] = [{ a: Object.entries(o)[0] }, 2]; return JSON.stringify(t);`,
    ],
    [
      "an array of tuples as an element",
      `const t: [[number, number][], number] = [[[1, 3]], 2]; return JSON.stringify(t);`,
    ],
    [
      "a tuple-typed value not stored as a tuple",
      `const o: any = { a: 1 }; return JSON.stringify(Object.entries(o)[0] as [string, number]);`,
    ],
  ])("refuses %s", async (_name, body) => {
    const r = await compile(`export function test(): string { ${body} }`, {
      fileName: "t.ts",
      target,
      skipSemanticDiagnostics: true,
    });
    expect(r.success).toBe(false);
    expect(r.errors.map((e) => e.message).join(" ")).toContain("#7862");
  });
});
