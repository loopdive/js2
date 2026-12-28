// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { ts } from "../src/ts-api.js";
import { linksVm } from "../src/node-library/vm-methods.js";
import { withNodeModules } from "../src/node-library/with-node-modules.js";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { resolvedProgram } from "../scripts/lib/resolved-program.mjs";

async function program(body: string) {
  const result = await compile(`import vm from "node:vm"; export function run():number { ${body} }`, {
    target: "standalone",
    ir: true,
    hostBridge: "off",
    allowJs: true,
    skipSemanticDiagnostics: true,
    emitWat: false,
    performanceReport: false,
  });
  if (!result.success) throw new Error(result.errors.map((e) => e.message).join("\n"));
  return runnable(result.binary);
}

async function runnable(binary: Uint8Array) {
  const module = await WebAssembly.compile(binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const { exports } = await WebAssembly.instantiate(module, {});
  const fns = exports as Record<string, () => number>;
  fns.__module_init?.();
  return fns.run!;
}

it("checks an indexed receiver once without allocating a foreign global", async () => {
  const run = await program(`
    let reads=0;
    const owner={ get window(){reads++;return {};} };
    const key="window";
    return vm.isContext(owner[key]) ? -1 : reads;
  `);
  expect(run()).toBe(1);
});

it("returns the global itself and reads its own intrinsics in a fresh context", async () => {
  const run = await program(`
    const a=vm.createContext(vm.constants.DONT_CONTEXTIFY);
    const b=vm.createContext(vm.constants.DONT_CONTEXTIFY);
    if(!vm.isContext(a) || !vm.isContext(b) || vm.isContext({}))return 1;
    if(vm.runInContext("this",a)!==a||a===b)return 2;
    const name="Object";
    const other=vm.runInContext(name,a);
    if(other===Object||other===vm.runInContext(name,b)||other!==a.Object)return 3;
    a.Object=21;
    return vm.runInContext(name,a)===21&&b.Object!==21?4:5;
  `);
  expect(run()).toBe(4);
});

it("does not evaluate arbitrary dynamic scripts against the caller's global", async () => {
  const run = await program(`
    const a=vm.createContext(vm.constants.DONT_CONTEXTIFY);
    const code="globalThis.x = 1";
    return vm.runInContext(code,a);
  `);
  expect(run).toThrow(WebAssembly.RuntimeError);
});

it("shares the context across CommonJS loads of vm and node:vm", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-vm-")));
  try {
    const driver = join(root, "driver.mjs");
    writeFileSync(driver, `import {check} from "./read.cjs";export function run(){return check()}`);
    writeFileSync(
      join(root, "read.cjs"),
      `
      const vm=require("vm"), other=require("./make.cjs");
      exports.check=()=>vm.isContext(other)&&vm.runInContext("this",other)===other?3:0;`,
    );
    writeFileSync(
      join(root, "make.cjs"),
      `
      const vm=require("node:vm");
      module.exports=vm.createContext(vm.constants.DONT_CONTEXTIFY);`,
    );
    const graph = await resolvedProgram(root, driver, [{ name: "run", arity: 0 }]);
    const result = await compilePreparedBenchmark(graph, { target: "standalone" });
    if (!result.ok) throw new Error(result.error);
    expect((await runnable(result.binary))()).toBe(3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(["exports.x = vm;", "const {Script} = vm;", "vm.Script;", "vm[member]()"])(
  "refuses an untracked CommonJS access %s",
  async (use) => {
    const source = `import {__cjs_load as load} from "vm"; const vm=load(); vm.isContext({}); ${use}`;
    await expect(withNodeModules({ files: { "user.js": source } })).rejects.toThrow("vm");
  },
);

it.each([
  "vm.runInContext('this', box, {timeout: 1})",
  "vm.constants.DONT_CONTEXTIFY",
  "vm.createContext({})",
  "vm.runInContext('this', box)",
])("refuses calls outside the supported fresh-global form %s", async (use) => {
  const source = `import vm from "vm"; vm.isContext({}); ${use}`;
  await expect(withNodeModules({ files: { "user.js": source } })).rejects.toThrow("vm");
});

it.each([
  ['const vm=require("vm"); vm.isContext(this[key]);', true],
  ['const vm=require("vm"); vm.runInThisContext(text);', false],
  ['module.exports=require("vm");', false],
  ['function load(){ const data=require("vm");return data; }', false],
  ['const vm=require("vm"); const copy=vm; copy[method]();', false],
] as const)("checks the CommonJS surface before linking %s", (source, expected) => {
  const file = ts.createSourceFile("a.js", source, ts.ScriptTarget.Latest, true);
  expect(linksVm("vm", file)).toBe(expected);
});
