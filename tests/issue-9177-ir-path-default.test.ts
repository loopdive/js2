// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { compile, compileFiles, compileMulti, compileProject, type CompileOptions } from "../src/index.js";

const PROGRAM = "export function f(a: number): number { return a + 1; }";

beforeAll(() => {
  vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined);
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const bytes = async (source: string, options?: CompileOptions): Promise<string> => {
  const result = await compile(source, options);
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return Buffer.from(result.binary).toString("base64");
};

describe("#9177 the IR path is the default", () => {
  it("compiles a request that names no path as `ir: true` does", async () => {
    const [left, ir, direct] = [
      await bytes(PROGRAM),
      await bytes(PROGRAM, { ir: true }),
      await bytes(PROGRAM, { ir: false }),
    ];
    expect(left).toBe(ir);
    expect(left).not.toBe(direct);
    expect((await compile(PROGRAM)).irPathLacks).toBeUndefined();
    expect((await compile(PROGRAM, { ir: false })).irPathLacks).toBeUndefined();
  });

  it("serves compileMulti, compileFiles and compileProject alike", async () => {
    const directory = mkdtempSync(join(tmpdir(), "js2-9177-"));
    try {
      const entry = join(directory, "main.ts");
      writeFileSync(entry, `import { one } from "./one"; export function f(a: number): number { return a + one; }`);
      writeFileSync(join(directory, "one.ts"), "export const one = 1;");
      const files = {
        "./main.ts": `import { one } from "./one"; export const f = () => one;`,
        "./one.ts": "export const one = 1;",
      };
      const all = (options?: CompileOptions) =>
        Promise.all([
          compileMulti(files, "./main.ts", options),
          compileFiles(entry, options),
          compileProject(entry, options),
        ]);
      const [left, ir] = [await all(), await all({ ir: true })];
      left.forEach((result, index) => {
        expect(result.success).toBe(true);
        expect(Buffer.from(result.binary).equals(Buffer.from(ir[index]!.binary))).toBe(true);
      });
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it("makes a source map without the direct path (#9194)", async () => {
    const result = await compile(PROGRAM, { sourceMap: true });
    expect(result.irPathLacks).toBeUndefined();
    expect(result.sourceMap).toBe((await compile(PROGRAM, { sourceMap: true, ir: true })).sourceMap);
    expect(JSON.parse(result.sourceMap!).sourcesContent).toEqual([PROGRAM]);
  });

  it.each<[string, CompileOptions, string]>([
    ["wasi", { target: "wasi" }, "the target 'wasi'"],
    ["linear", { target: "linear" }, "all of the target 'linear'"],
    ["WIT", { wit: true }, "the option 'wit'"],
    ["UTF-8 storage", { utf8Storage: true }, "the option 'utf8Storage'"],
    ["the bridge", { hostBridge: "always" }, `the option 'hostBridge' with the value "always"`],
  ])("sends an option the IR path lacks to the direct path: %s", async (_name, options, lack) => {
    const result = await compile(PROGRAM, options);
    expect(result.irPathLacks).toEqual([lack]);
    const direct = await compile(PROGRAM, { ...options, ir: false });
    expect(Buffer.from(result.binary).equals(Buffer.from(direct.binary))).toBe(true);
  });

  it.each([
    ["the page", "export function f(): void { document.title = 'x'; }", "'document'"],
    [
      "a base class of the page",
      "export function f(): number { class A extends HTMLElement {} return A.length; }",
      "'HTMLElement'",
    ],
    ["a shorthand property", "export function f(): object { return { window }; }", "'window'"],
    ["timers", "export function f(): void { setTimeout(() => {}, 1); }", "'setTimeout'"],
    [
      "a module of Node",
      `import { join } from "node:path"; export const f = (): string => join("a", "b");`,
      `the module "node:path"`,
    ],
    [
      "a re-export",
      `export { x } from "elsewhere"; export function f(): number { return 1; }`,
      `the module "elsewhere"`,
    ],
    [
      "a property of globalThis",
      "export function f(): number { return globalThis.setTimeout ? 1 : 2; }",
      "'setTimeout'",
    ],
    [
      "a use its `typeof` does not guard",
      "const has = typeof queueMicrotask; export function f(): string { queueMicrotask(() => {}); return has; }",
      "'queueMicrotask'",
    ],
    [
      "a generator of a module",
      "function* g() { yield 1; } export function f(): number { return g().next().value as number; }",
      "the generator 'g' of a module",
    ],
    ["performance", "export function f(): number { return performance.now(); }", "'performance'"],
    [
      "a declared function",
      "declare function h(a: number): number; export function f(): number { return h(1); }",
      "'h'",
    ],
    [
      "a module not in the program",
      `import { x } from "elsewhere"; export function f(): number { return x(1); }`,
      `the module "elsewhere"`,
    ],
    [
      "an export that takes a callback",
      "export function f(cb: () => number): number { return cb(); }",
      "the export 'f'",
    ],
  ])("sends a program that needs its host to the direct path: %s", async (_name, source, lack) => {
    expect((await compile(source)).irPathLacks).toEqual([lack]);
  });

  it.each([
    ["a local name", "export function f(document: number): number { return document; }"],
    ["a member name", "export function f(): number { const o = { document: 1, now: 2 }; return o.document + o.now; }"],
    ["a type", "export function f(a: number): number { let e: HTMLElement | undefined; return e ? 1 : a; }"],
    [
      "a name asked for first",
      `export function f(): number { return typeof window === "undefined" ? 1 : window.length; }`,
    ],
    ["a date, whose clock stands still on both paths", "export function f(): number { return new Date().getTime(); }"],
    [
      "an own Date",
      "class Date { static now(): number { return 3; } } export function f(): number { return Date.now(); }",
    ],
    ["the console", `export function f(): void { console.log("x"); }`],
    ["newer built-ins", "export function f(): number { return new Set([1]).union(new Set([2])).size; }"],
  ])("keeps a program on the IR path that needs nothing: %s", async (_name, source) => {
    const result = await compile(source);
    expect(result.irPathLacks).toBeUndefined();
    expect(result.success).toBe(true);
  });

  it("reports an error in the program and does not try the direct path", async () => {
    const result = await compile(`export function f(): number { const a: number = "x"; return a; }`);
    expect(result.success).toBe(false);
    expect(result.irPathLacks).toBeUndefined();
  });
});
