// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7622 — a call on a module or TypeScript namespace (`d.bump()`, `N.f()`) and the
// namespace object as a value (`Object.keys(d)`) answer as in Node.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { compile, compileMulti, type CompileResult } from "../src/index.js";

type Program = string | Record<string, string>;

const PROGRAMS: readonly [string, Program][] = [
  [
    "import * as d; d.bump() writes the dependency's let",
    {
      entry: `import * as d from "./dep"; export function main(): number { d.bump(); return d.g * 10 + 3; }`,
      dep: `export let g = 1; export function bump(): void { g = 2; }`,
    },
  ],
  [
    "import * as d; a void d.f() whose namespace exports only f",
    {
      entry: `import * as d from "./dep"; let k = 0; export function main(): number { d.f(); return 5; }`,
      dep: `export function f(): void {}`,
    },
  ],
  [
    "TS namespace N.f() + 1 in one file",
    `namespace N { export function f(): number { return 4; } } export function main(): number { return N.f() + 1; }`,
  ],
  // The namespace object as a value, with no call through it: its keys, and passing it on (live after a write).
  [
    "import * as d; Object.keys(d) of a namespace that exports a function",
    {
      entry: `import * as d from "./dep";
        export function main(): number { const keys = Object.keys(d); return keys.length * 10 + (keys[0] === "bump" ? 1 : 0); }`,
      dep: `export let g = 1; export function bump(): void { g = 2; }`,
    },
  ],
  [
    "import * as d; rd(d) passes the namespace as a value",
    {
      entry: `import * as d from "./dep"; function rd(ns: typeof d): number { return ns.g + 1; }
        export function main(): number { return rd(d); }`,
      dep: `export let g = 1; export function bump(): void { g = 2; }`,
    },
  ],
  [
    "import * as d; rd(d) after d.bump() reads the live value",
    {
      entry: `import * as d from "./dep"; function rd(ns: typeof d): number { return ns.g + 1; }
        export function main(): number { d.bump(); return rd(d); }`,
      dep: `export let g = 1; export function bump(): void { g = 2; }`,
    },
  ],
  [
    "named import f() + 1",
    {
      entry: `import { f } from "./dep"; export function main(): number { return f() + 1; }`,
      dep: `export function f(): number { return 4; }`,
    },
  ],
];

const nodeDir = mkdtempSync(join(tmpdir(), "issue-7622-"));
afterAll(() => rmSync(nodeDir, { recursive: true, force: true }));

/** Node's answer: the TS sources transpiled to ES modules and run by node. */
async function nodeAnswer(name: string, program: Program): Promise<number> {
  const files = typeof program === "string" ? { entry: program } : program;
  const dir = mkdtempSync(join(nodeDir, `${PROGRAMS.findIndex(([n]) => n === name)}-`));
  for (const [file, source] of Object.entries(files)) {
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    writeFileSync(join(dir, `${file}.mjs`), js.replace(/from "\.\/(\w+)"/g, 'from "./$1.mjs"'));
  }
  // A child node, not vitest's import: vite-node's module namespace is a plain object whose keys keep export order.
  const run = `const m = await import(${JSON.stringify(pathToFileURL(join(dir, "entry.mjs")).href)}); console.log(m.main());`;
  return Number(execFileSync(process.execPath, ["--input-type=module", "-e", run], { encoding: "utf8" }));
}

async function wasmAnswer(program: Program): Promise<number> {
  const result: CompileResult =
    typeof program === "string"
      ? await compile(program)
      : await compileMulti(
          Object.fromEntries(Object.entries(program).map(([file, source]) => [`${file}.ts`, source])),
          "entry.ts",
        );
  expect(result.success, (result.errors ?? []).map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  return (instance.exports.main as () => number)();
}

describe("#7622 — namespace function calls answer like node", () => {
  it.each(PROGRAMS)("%s", async (name, program) => {
    expect(await wasmAnswer(program)).toBe(await nodeAnswer(name, program));
  });
});
