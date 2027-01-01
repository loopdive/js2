// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { moduleFile, VM_FILE } from "../src/shared/contracts/node-library-files.js";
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
    if(vm.runInContext("this",a)!==a||vm.runInContext("globalThis",a)!==a||a===b)return 2;
    const shadow=vm.createContext({globalThis:42});
    if(vm.runInContext("globalThis",shadow)!==42)return 6;
    const name="Object";
    const other=vm.runInContext(name,a);
    if(other===Object||other===vm.runInContext(name,b)||other!==a.Object)return 3;
    a.Object=21;
    return vm.runInContext(name,a)===21&&b.Object!==21?4:5;
  `);
  expect(run()).toBe(4);
});

it("contextifies objects in place without touching their descriptors or prototype", async () => {
  const run = await program(`
    const box = Object.freeze({ n: 1 });
    const child = Object.create(box);
    if (vm.createContext(box) !== box || vm.createContext(box) !== box) return 1;
    if (!vm.isContext(box) || vm.isContext(child) || Object.keys(box).join() !== "n") return 2;
    const a=vm.createContext(), b=vm.createContext(undefined), list=[];
    if(a===b || !vm.isContext(a) || !vm.isContext(b) || vm.createContext(list)!==list) return 3;
    try { vm.createContext("bad"); } catch (e) {
      return e instanceof TypeError && e.code === "ERR_INVALID_ARG_TYPE" ? 4 : 5;
    }
    return 6;
  `);
  expect(run()).toBe(4);
});

it("validates the object supplied to isContext and visits nested context creation", async () => {
  const run = await program(`
    if(!vm.isContext(vm.createContext([])) || vm.isContext([]))return 1;
    let caught=0;
    for(const value of [3,null,undefined,true,"string",Symbol("s")]){
      try { vm.isContext(value); }
      catch(e){ if (e instanceof TypeError && e.code==="ERR_INVALID_ARG_TYPE") caught++; }
    }
    return caught;
  `);
  expect(run()).toBe(6);
});

it("resolves strict stores against the live global and throws in the script realm", async () => {
  const run = await program(`
    const box={x:1}, ctx=vm.createContext(box);
    if(vm.runInContext('"use strict"; x = 5',ctx)!==5 || box.x!==5)return 1;
    try{vm.runInContext('"first"; "use strict"; missing = 7',ctx); return 2;}
    catch(e){if(e.name!=="ReferenceError" || e instanceof ReferenceError || "missing" in box)return 3;}
    if(vm.runInContext('x = 2; "use strict"; other = 1',ctx)!==1 || box.other!==1)return 8;
    box.x=5;
    Object.freeze(box);
    if (vm.runInContext('"use strict"; x = 8',ctx)!==8 || box.x!==5 || vm.runInContext('x',ctx)!==5) return 4;
    const locked=vm.createContext(Object.freeze({x:1}));
    try{vm.runInContext('"use strict"; x = 5',locked); return 5;}
    catch(e){return e.name==="TypeError" && !(e instanceof TypeError) ? 6 : 7;}
  `);
  expect(run()).toBe(6);
});

it("uses the same realm across vm methods and reads the current sandbox", async () => {
  const run = await program(`
    const obj = {x: 1}, ctx = vm.createContext(obj);
    if (vm.runInContext("x;", ctx)!==1) return 1;
    obj.x = 2;
    if(vm.runInContext("x",ctx)!==2 || vm.runInContext("y = 3",ctx)!==3 || obj.y!==3) return 2;
    delete obj.y;
    if (vm.runInContext("y",ctx)!==3 || vm.runInNewContext("y",obj)!==3 || "y" in obj) return 9;
    vm.runInNewContext("z = 14",obj);
    delete obj.z;
    if (vm.runInContext("z",ctx)!==14) return 10;
    const a=vm.runInContext("({})",ctx);
    if (vm.createContext(ctx)!==obj) return 3;
    const b=vm.runInNewContext("({})",obj);
    const other=vm.createContext({});
    const c=vm.runInContext("({})",other);
    if (Object.getPrototypeOf(a)!==Object.getPrototypeOf(b)) return 4;
    if (Object.getPrototypeOf(a)===Object.getPrototypeOf(c) || a instanceof Object) return 5;
    try { vm.runInContext("x", {x: 42}); } catch (e) {
      return e.code === "ERR_INVALID_ARG_TYPE" ? 6 : 7;
    }
    return 8;
  `);
  expect(run()).toBe(6);
});

it("observes accessors in order, preserves exceptions and builds the result in the receiving realm", async () => {
  const run = await program(`
    let reads=0, writes=0, last="";
    const marker = {};
    const obj = {
      set x(value){ writes++; last=value; },
      get x(){ reads++; return last; },
      set bad(value){ throw marker; }
    };
    const ctx = vm.createContext(obj);
    const values=vm.runInContext('x = "first"; [x, x = "second", x]',ctx);
    if (values instanceof Array || values.join()!=="first,second,second") return 1;
    if (writes!==2 || reads!==2) return 2;
    try { vm.runInContext("bad = 12",ctx); } catch(e) { return e===marker ? 3 : 4; }
    return 5;
  `);
  expect(run()).toBe(3);
});

it.each(["this", "globalThis"])("does not expose the private realm through %s", async (name) => {
  const run = await program(`const ctx=vm.createContext({}); return vm.runInContext("${name}",ctx);`);
  expect(run).toThrow(WebAssembly.RuntimeError);
});

it.each(["secret", "x = 1; [secret]"])("cannot resolve a caller binding in %s", async (code) => {
  const run = await program(`
    const secret=42, ctx=vm.createContext({});
    try { vm.runInContext(${JSON.stringify(code)},ctx); }
    catch (e) { return e.name==="ReferenceError" && !(e instanceof ReferenceError) ? 1 : 2; }
    return 3;
  `);
  expect(run()).toBe(1);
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

it.each([
  "vm.isContext({}); exports.x = vm;",
  "vm.isContext({}); const {Script} = vm;",
  "vm.isContext({}); vm[member]();",
  "vm.runInThisContext(text);",
  "vm.createContext(undefined, { name: 'x' });",
])("gives a CommonJS file with an unknown script Node's own vm: %s", async (use) => {
  const user = `import {__cjs_load as load} from "vm"; const vm=load(); ${use}`;
  const known = 'import {__cjs_load as load} from "node:vm"; load().createContext(load().constants.DONT_CONTEXTIFY);';
  const alone = await withNodeModules({ files: { "user.js": user } });
  expect(alone.resolutions!["user.js"]).toEqual({ vm: moduleFile("vm") });
  expect(alone.files[VM_FILE]).toBeUndefined();
  const { resolutions } = await withNodeModules({ files: { "user.js": user, "known.js": known } });
  expect(Object.values(resolutions!["known.js"]!)).toEqual([VM_FILE]);
});

it.each([
  "vm.runInContext('this', box, {timeout: 1})",
  "vm.constants.DONT_CONTEXTIFY",
  "vm.createContext({}, {name: 'x'})",
  "vm.runInContext('this', box)",
])("refuses unsupported options or contexts %s", async (use) => {
  const source = `import vm from "vm"; vm.isContext({}); ${use}`;
  await expect(withNodeModules({ files: { "user.js": source } })).rejects.toThrow("vm");
});
