// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { compileProject, type CompileOptions } from "../src/index.js";
import { resolveProject } from "../src/project-resolution.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const options: CompileOptions = {
  target: "standalone",
  platform: "node",
  ir: true,
  emitWat: false,
  allowJs: true,
  hostBridge: "off",
};
const resolve = { dynamicEntries: ["./rules/yes.mjs", "./rules/yes.mjs"] };

function fixture(entryText: string) {
  const root = mkdtempSync(join(tmpdir(), "js2-dynamic-"));
  const write = (name: string, text: string) => writeFileSync(join(root, name), text);
  mkdirSync(join(root, "rules"));
  write("entry.ts", entryText);
  write("counter.mjs", "let c=0;export function inc(){c++}export function total(){return c}");
  write(
    "rules/yes.mjs",
    'import {inc,total} from "../counter.mjs";import {n} from "./n.mjs";inc();export function answer(){return n+total()}',
  );
  write("rules/n.mjs", "export const n=41;");
  write("rules/bad.mjs", 'throw Error("unrequested module");export const answer=2;');
  write("rules/cjs.cjs", "module.exports = 1;");
  return { entry: join(root, "entry.ts"), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

it("loads the requested module and its dependencies once, and only on first import", { timeout: 60000 }, async () => {
  const { entry, cleanup } = fixture(`
    import {total} from "./counter.mjs";
    let result=0;
    export function start(code:number):number{
      const id=code===1?"yes":"bad";
      import("./rules/"+id+".mjs").then((m)=>{result=m.answer()},e=>{result=e instanceof TypeError?-1:-2});
      return total();
    }
    export function read():number{return result}
  `);
  try {
    expect(Object.keys(resolveProject(entry, options).program.files)).not.toContain("./rules/yes.mjs");
    const graph = resolveProject(entry, { ...options, resolve });
    expect(Object.keys(graph.program.files).sort()).toEqual([
      "./counter.mjs",
      "./entry.ts",
      "./rules/n.mjs",
      "./rules/yes.mjs",
    ]);
    await yieldToRpc();
    const built = await compileProject(entry, { ...options, resolve });
    if (!built.success) throw Error(JSON.stringify(built.errors));
    const module = await WebAssembly.compile(built.binary);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const api = new WebAssembly.Instance(module).exports as Record<string, (code?: number) => number>;
    const run = (n: number) => {
      const before = api.start!(n);
      api.__js2b_run_jobs!();
      return [before, api.read!()];
    };
    expect([run(1), run(1), run(0)]).toEqual([
      [0, 42],
      [1, 42],
      [1, -1],
    ]);
  } finally {
    cleanup();
  }
});

it("keeps optional roots out of programs without import() and diagnoses invalid requests", () => {
  const { entry, cleanup } = fixture("export const n=1;");
  try {
    expect(Object.keys(resolveProject(entry, { ...options, resolve }).program.files)).toEqual(["./entry.ts"]);
    for (const name of ["./missing.mjs", "./rules/cjs.cjs", "node:fs"]) {
      const graph = resolveProject(entry, { ...options, resolve: { dynamicEntries: [name] } });
      expect(graph.failures.some((d) => d.message.includes(name))).toBe(true);
    }
    expect(
      resolveProject(entry, { ...options, resolve: { ...resolve, consumerDrivenBarrels: true } }).failures[0]?.message,
    ).toContain("consumerDrivenBarrels");
  } finally {
    cleanup();
  }
});
