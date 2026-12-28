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

function fixture(entryText: string, entryName = "entry.ts") {
  const root = mkdtempSync(join(tmpdir(), "js2-dynamic-"));
  const write = (name: string, text: string) => writeFileSync(join(root, name), text);
  mkdirSync(join(root, "rules"));
  write(entryName, entryText);
  write("counter.mjs", "let c=0;export function inc(){c++}export function total(){return c}");
  write(
    "rules/yes.mjs",
    'import {inc,total} from "../counter.mjs";import {n} from "./n.mjs";inc();export function answer(){return n+total()}',
  );
  write("rules/n.mjs", "export const n=41;");
  write("rules/bad.mjs", 'throw Error("unrequested module");export const answer=2;');
  write("rules/cjs.cjs", "module.exports = 1;");
  return { entry: join(root, entryName), write, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function runner(entry: string, dynamicEntries: string[]) {
  await yieldToRpc();
  const built = await compileProject(entry, { ...options, resolve: { dynamicEntries } });
  if (!built.success) throw Error(JSON.stringify(built.errors));
  const module = await WebAssembly.compile(built.binary);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const api = new WebAssembly.Instance(module).exports as Record<string, (code?: number) => number>;
  return (n: number) => {
    const before = api.start!(n);
    api.__js2b_run_jobs!();
    return [before, api.read!()];
  };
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
    const run = await runner(entry, resolve.dynamicEntries);
    expect([run(1), run(1), run(0)]).toEqual([
      [0, 42],
      [1, 42],
      [1, -1],
    ]);
  } finally {
    cleanup();
  }
});

it.each([false, true])("preserves CommonJS entry edges with a lazy root (eager ES dependency: %s)", (eager) => {
  const { entry, write, cleanup } = fixture(
    `const id = require("./id.cjs").name;
     ${eager ? 'const total = require("./counter.mjs").total;' : ""}
     module.exports = () => import("./rules/" + id + ".mjs");`,
    "entry.cjs",
  );
  try {
    write("id.cjs", 'exports.name = "yes";');
    const original = resolveProject(entry, options).program;
    const { program, failures } = resolveProject(entry, { ...options, resolve });
    expect(failures).toEqual([]);
    expect(program.resolutions[program.entry]).toEqual(original.resolutions[original.entry]);
    expect(program.resolutions["./rules/yes.mjs"]).toEqual({
      "../counter.mjs": "./counter.mjs",
      "./n.mjs": "./rules/n.mjs",
    });
  } finally {
    cleanup();
  }
});

it("keeps a parent module distinct from an absent local sibling", { timeout: 60000 }, async () => {
  const { entry, cleanup } = fixture(
    `let result=0;
    export function start(code:number):number{
      const base=code===1?"../":"./";
      import(base+"counter.mjs").then(m=>{result=m.total()+1},e=>{result=e instanceof TypeError?-1:-2});
      return result;
    }
    export function read():number{return result}`,
    "rules/entry.ts",
  );
  try {
    const run = await runner(entry, ["../counter.mjs"]);
    expect([run(1), run(0)]).toEqual([
      [0, 1],
      [1, -1],
    ]);
  } finally {
    cleanup();
  }
});

it("defers a side-effect-only .js file from an ES module package", { timeout: 60000 }, async () => {
  const { entry, write, cleanup } = fixture(`
    let result=0;
    export function start(code:number):number{
      const id=code===1?"side":"absent";
      import("./"+id+".js").then(()=>{result=1},e=>{result=e.message==="only on demand"?42:-1});
      return result;
    }
    export function read():number{return result}
  `);
  try {
    write("package.json", '{"type":"module"}');
    write("side.js", 'throw Error("only on demand");');
    const run = await runner(entry, ["./side.js"]);
    expect([run(0), run(1), run(1)]).toEqual([
      [0, -1],
      [-1, 42],
      [42, 42],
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
