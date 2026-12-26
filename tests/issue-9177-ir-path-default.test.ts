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

  it("makes a source map (#9194)", async () => {
    const result = await compile(PROGRAM, { sourceMap: true });
    expect(result.sourceMap).toBe((await compile(PROGRAM, { sourceMap: true, ir: true })).sourceMap);
    expect(JSON.parse(result.sourceMap!).sourcesContent).toEqual([PROGRAM]);
  });

  it.each<[string, CompileOptions, string]>([
    ["WIT", { wit: true }, "the option 'wit'"],
    ["UTF-8 storage", { utf8Storage: true }, "the option 'utf8Storage'"],
    ["the bridge", { hostBridge: "always" }, `the option 'hostBridge' with the value "always"`],
  ])("refuses an option the IR path lacks and names the legacy compiler: %s", async (_name, options, lack) => {
    const { success, binary, errors } = await compile(PROGRAM, options);
    expect({ success, size: binary.length }).toEqual({ success: false, size: 0 });
    expect(errors.map(({ message }) => message)).toEqual([expect.stringContaining(`does not support ${lack} yet. `)]);
    expect((await compile(PROGRAM, { ...options, ir: false })).success).toBe(true);
  });

  it("compiles for linear memory", async () => {
    expect(await bytes(PROGRAM, { target: "linear" })).toBe(await bytes(PROGRAM, { target: "linear", ir: true }));
  });

  it.each([
    ["the page", "export function f(): void { globalThis.document.title = 'x'; }", "'document'"],
    [
      "a base class of the page",
      "export function f(): number { class A extends HTMLElement {} return A.length; }",
      "a class that extends 'HTMLElement'",
    ],
    [
      "a member of a class of the page (#9298)",
      "export function f(): unknown { return Notification.requestPermission(); }",
      "'Notification.requestPermission'",
    ],
    ["a shorthand property", "export function f(): object { return { innerWidth }; }", "'innerWidth'"],
    [
      "a module of Node",
      `import { readFileSync } from "node:fs"; export const f = (): string => readFileSync("a", "utf8");`,
      `the module "node:fs"`,
    ],
    [
      "a re-export",
      `export { x } from "elsewhere"; export function f(): number { return 1; }`,
      `the module "elsewhere"`,
    ],
    [
      "a property of globalThis",
      "export function f(): number { return globalThis.structuredClone ? 1 : 2; }",
      "'structuredClone'",
    ],
    [
      "a use its `typeof` does not guard",
      "const has = typeof structuredClone; export function f(): string { structuredClone(1); return has; }",
      "'structuredClone'",
    ],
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
      "the export 'f', which takes or returns more than data,",
    ],
    [
      "such an export by another name",
      "function f(cb: () => number): number { return cb(); } export { f as h };",
      "the export 'h', which takes or returns more than data,",
    ],
    [
      "such an arrow function",
      "export const f = (cb: () => number): number => cb();",
      "the export 'f', which takes or returns more than data,",
    ],
    [
      "a property of a cast globalThis",
      "export function f(): void { (globalThis as any).structuredClone(1); }",
      "'structuredClone'",
    ],
    [
      "a module of import()",
      `export async function f(): Promise<number> { await import("elsewhere"); return 1; }`,
      `the module "elsewhere"`,
    ],
    [
      "a module imported for its effect",
      `import "elsewhere"; export const f = (): number => 1;`,
      `the module "elsewhere"`,
    ],
    [
      "a global the program declares",
      "declare global { function log(a: number): void; } export function f(): void { log(1); }",
      "'log'",
    ],
    [
      "a class of the page the program adds to",
      "declare global { interface WebSocket { own: number; } } export function f(): number { return new WebSocket('x').own; }",
      "'WebSocket'",
    ],
    ["a global of Node", "export function f(): number { return Buffer.from('x').length; }", "'Buffer'"],
  ])("refuses a program that needs what the IR path lacks: %s", async (_name, source, lack) => {
    const { success, errors } = await compile(source);
    expect(success).toBe(false);
    expect(errors.map(({ message }) => message)).toEqual([
      `The IR path does not support ${lack} yet. Use 'ir: false' (--no-ir) for the legacy compiler, or 'ir: true' (--ir) to compile the program without it.`,
    ]);
  });

  it("names the place of each need, in its own file and once", async () => {
    const files = {
      "./main.ts": `import { later } from "./later";\nexport function f(): void {\n  later();\n  Buffer.from('x');\n}`,
      "./later.ts": "export const later = (): void => {\n  structuredClone(1);\n  structuredClone(2);\n};",
    };
    const { errors } = await compileMulti(files, "./main.ts");
    expect(errors.map(({ file, line, column, severity }) => [file, line, column, severity])).toEqual([
      ["./later.ts", 2, 3, "error"],
      ["./main.ts", 4, 3, "error"],
    ]);
  });

  it("names a file above the entry's directory as the caller did", async () => {
    const files = { "../b.ts": "export const g = (): unknown => Buffer;", "./a.ts": `export { g } from "../b";` };
    expect((await compileMulti(files, "./a.ts")).errors).toMatchObject([{ file: "../b.ts", line: 1, column: 33 }]);
  });

  it("names a file on disk by its full path, for a type error too", async () => {
    const at = "/work/main.ts";
    for (const source of ["export const f = (): unknown => Buffer;", "export const f = (): number => 'x';"])
      expect((await compile(source, { fileName: at, checkTypes: true })).errors).toMatchObject([{ file: at, line: 1 }]);
  });

  it("compiles the rest of such a program for who names the path", async () => {
    const source = "export function f(): void { Buffer.from('x'); } export function g(): number { return 1; }";
    expect((await compile(source, { ir: true })).success).toBe(true);
  });

  it.each([
    [
      "a generator of a module (#9042)",
      "function* g() { yield 1; } export function f(): number { return g().next().value as number; }",
    ],
    ["a local name", "export function f(document: number): number { return document; }"],
    ["a member name", "export function f(): number { const o = { document: 1, now: 2 }; return o.document + o.now; }"],
    ["a type", "export function f(a: number): number { let e: HTMLElement | undefined; return e ? 1 : a; }"],
    [
      "a name asked for first",
      `export function f(): number { return typeof window === "undefined" ? 1 : window.length; }`,
    ],
    [
      "a name asked for before the function goes on",
      `export function f(): number { if (typeof window === "undefined") return 1; return window.length; }`,
    ],
    ["a label", "export function f(): number { close: for (;;) { break close; } return 1; }"],
    [
      "an imported type",
      `import { type Stats } from "node:fs"; export function f(a?: Stats): number { return a ? 1 : 2; }`,
    ],
    [
      "an import used as a type",
      `import { Stats } from "elsewhere"; export const f = (): number => { let a: Stats | undefined; return a ? 1 : 2; };`,
    ],
    ["a constant enum", "declare const enum E { A = 3 } export function f(): number { return E.A; }"],
    ["a script's own name", `var name = "x"; console.log(name);`],
    ["a date, whose clock starts at 0 on both paths", "export function f(): number { return new Date().getTime(); }"],
    [
      "an own Date",
      "class Date { static now(): number { return 3; } } export function f(): number { return Date.now(); }",
    ],
    ["timers", "export function f(): void { setTimeout(() => {}, 1); queueMicrotask(() => {}); }"],
    ["performance", "export function f(): number { return performance.now(); }"],
    ["the console", `export function f(): void { console.log("x"); }`],
    ["newer built-ins", "export function f(): number { return new Set([1]).union(new Set([2])).size; }"],
    [
      "the page's globals (#9298)",
      "export function f(): string { return localStorage.getItem('k') + new URL('/a').href; }",
    ],
    ["the page's document (#9168)", "export function f(): void { document.title = 'x'; }"],
  ])("keeps a program on the IR path that needs nothing it lacks: %s", async (_name, source) => {
    const result = await compile(source);
    expect(result.errors.filter(({ message }) => message.includes("IR path"))).toEqual([]);
    expect(result.success).toBe(true);
  });

  it("reports an error in the program as one", async () => {
    const source = `export function f(): number { const a: number = "x"; return a; }`;
    const result = await compile(source, { checkTypes: true });
    expect(result.success).toBe(false);
    expect(result.errors[0]!.message).toContain("not assignable");
  });
});
