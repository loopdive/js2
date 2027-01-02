// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { withNodeModules } from "../src/node-library/with-node-modules.js";
import { FUNCTION_REALM_MASK } from "../src/shared/contracts/realm-brands.js";

const options = {
  ir: true,
  hostBridge: "off",
  allowJs: true,
  target: "standalone",
  skipSemanticDiagnostics: true,
  emitWat: false,
  performanceReport: false,
} as const;

async function build(source: string) {
  const result = await compile(source, options);
  if (!result.success) throw new Error(result.errors.map((e) => e.message).join("\n"));
  const module = await WebAssembly.compile(result.binary);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const { exports } = await WebAssembly.instantiate(module, {});
  const fns = exports as Record<string, () => number>;
  fns.__module_init?.();
  return fns.run!;
}

describe("#10064 standalone vm", () => {
  it("creates foreign errors, preserves their brand and throws the foreign TypeError", async () => {
    const run = await build(`
      import * as vm from "vm";
      export function run():number {
        const first=vm.runInNewContext('new Error("one")');
        const second=vm.runInNewContext('new TypeError("two")');
        const plain=vm.runInNewContext('({message:"no",stack:"no"})');
        if (first instanceof Error || second instanceof TypeError || first.message!=="one" || second.message!=="two") return 1;
        if (!Error.isError(first) || !Error.isError(second) || Error.isError(plain)) return 2;
        if (Object.getPrototypeOf(plain)===Object.prototype) return 3;
        try { vm.runInNewContext("null.x"); } catch (e) {
          if (e.name!=="TypeError" || e instanceof TypeError || e instanceof Error || !Error.isError(e)) return 4;
          return 5;
        }
        return 6;
      }`);
    expect(run()).toBe(5);
  });
  it("uses the supplied object once and shares a realm only through that sandbox", async () => {
    const run = await build(`
      import vm from "node:vm";
      import {isContext as recorded} from "vm";
      export function run():number {
        let n=0, stored;
        const box={ set item(value){ n++;stored=value; },get item(){return stored;} };
        if(vm.isContext(box))return 1;
        const a=vm.runInNewContext("item = { a: 43 }",box);
        if (!recorded(box) || n!==1 || a!==stored || a.a!==43) return 2;
        if(vm.runInNewContext("item",box)!==a)return 3;
        const b=vm.runInNewContext("({})",box);
        const c=vm.runInNewContext("({})",{});
        if(Object.getPrototypeOf(a)!==Object.getPrototypeOf(b))return 4;
        if(Object.getPrototypeOf(a)===Object.getPrototypeOf(c)||Object.getPrototypeOf(a)===Object.prototype)return 5;
        const ro=Object.defineProperty({},'x',{value:3,writable:false});
        const v=vm.runInNewContext("x = [4]",ro);
        return ro.x===3 && v[0]===4 && !(v instanceof Array) ? 6:7;
      }`);
    expect(run()).toBe(6);
  });
  it("uses the context's own globals unless the sandbox supplies them", async () => {
    const run = await build(`
      import vm from "node:vm";
      export function run():number {
        const first={}, second={};
        const proxy=vm.runInNewContext("this.Proxy = Proxy",first);
        if (typeof proxy!=="function" || proxy===Proxy || first.Proxy!==proxy) return 1;
        const other=vm.runInNewContext("this.Proxy = Proxy",second);
        if (typeof other!=="function" || other===proxy || other===Proxy) return 2;
        const supplied={Proxy};
        if (vm.runInNewContext("this.Proxy = Proxy",supplied)!==Proxy || supplied.Proxy!==Proxy) return 3;
        const type=vm.runInNewContext("this['type'] = Array",first);
        if (type===Array || first.type!==type || typeof type!=="function") return 4;
        if (vm.runInNewContext("this.Array",first)!==type || vm.runInNewContext("Array",first)!==type) return 5;
        let reads=0, writes=0, seen;
        const shadow={get Array(){reads++;return undefined;},set type(value){writes++;seen=value;}};
        const assigned=vm.runInNewContext("this.type = Array",shadow);
        if (assigned!==undefined || seen!==undefined || reads!==1 || writes!==1) return 6;
        return 7;
      }`);
    expect(run()).toBe(7);
  });
  it("counts repeated calls and stops before recycling an exhausted realm", async () => {
    const run = await build(`
      import {runInNewContext as make} from "vm";
      function f(){return make("({})");}
      function local(make){return make(17);}
      export function run():number{
         const a=f(), b=f();
         return Object.getPrototypeOf(a)!==Object.getPrototypeOf(b)?local(x=>x+1):0;
      }`);
    expect(run()).toBe(18);
    expect(run).toThrow(WebAssembly.RuntimeError);
  });
  it("erases type imports", async () => {
    const result = await withNodeModules({ files: { "a.ts": 'import type { Script } from "vm"; export const n=1;' } });
    expect(Object.values(result.files).join("")).not.toContain("__js2wasm_create_realm");
  });
  it("leaves a resolved local vm alone", async () => {
    const program = {
      files: { "a.ts": 'import vm from "vm"; vm.runInNewContext(unknown);', "b.ts": "export default {};" },
      resolutions: { "a.ts": { vm: "b.ts" } },
    };
    const result = await withNodeModules(program);
    expect(result.files).toEqual(program.files);
    expect(result.resolutions).toEqual(program.resolutions);
  });
  it.each([
    "vm.runInNewContext(source)",
    "vm.runInNewContext('({})', null)",
    "vm.runInNewContext('({})', undefined)",
    "vm.runInNewContext('new Function()')",
    "vm.isContext(...values)",
    "vm.runInNewContext('({})', {}, {})",
    "vm.runInNewContext('callerSecret')",
    "vm.runInNewContext('this')",
    "vm.runInNewContext('new Error()', {Error: local})",
    "vm.runInNewContext('x = callerSecret', {})",
    "vm.runInNewContext('f()')",
    "vm.runInNewContext('var x = 1; x')",
    "vm.runInNewContext('x = (function(){})', {})",
    "vm.runInNewContext('globalThis = {}', {})",
    "vm.runInNewContext('this[key] = Array', {})",
    "vm.runInNewContext('this.copy = callerSecret', {})",
    "vm.runInNewContext('other.copy = Array', {})",
    "vm.runInNewContext('this.globalThis = Array', {})",
    "vm.runInNewContext('({[f()]:1})')",
    "vm.Script",
    "vm.runInNewContext",
  ])("rejects %s before it can become a catchable missing binding", async (expression) => {
    const result = await compile(
      `import vm from "vm";export function run():number{try{${expression};}catch(e){return 1;}return 0;}`,
      options,
    );
    expect(result.success).toBe(false);
    expect(result.errors[0]?.message).toContain("vm");
  });
  it("rejects a reservation larger than the backend table", async () => {
    const calls = 'vm.runInNewContext("({})");'.repeat(FUNCTION_REALM_MASK + 1);
    const result = await compile(`import vm from "vm";export function run():number{${calls}return 0;}`, options);
    expect(result.success).toBe(false);
    expect(result.errors[0]?.message).toContain("realm table");
  });
});
