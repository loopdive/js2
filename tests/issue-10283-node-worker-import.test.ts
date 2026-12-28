// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { shippedModule } from "../src/node-library/shipped-modules.js";
import { buildCompiledImports } from "../src/runtime.js";
import { compileApart } from "./helpers/child-compile.js";

it("keeps the existing command and web worker paths separate", () => {
  for (const name of ["worker_threads", "node:worker_threads"]) {
    expect(shippedModule(name, false, false, true)).toBe("worker_threads");
    expect(shippedModule(name, false, true, false)).toBeUndefined();
    expect(shippedModule(name, true, false, true)).toBeUndefined();
  }
});

it("resolves the main thread bindings shared by Node modules and web IDL", { timeout: 300000 }, async () => {
  const built = await compileApart(
    `
    import {isMainThread,threadId,parentPort,markAsUncloneable,MessagePort as Port} from "node:worker_threads";
    import { MessagePort as Other } from "worker_threads";
    export function run(mode:number):number{
      if(mode===0)return isMainThread && threadId===0 && parentPort===null ? 1:0;
      if(mode===1)return Port === Other && Port === MessagePort && Port === globalThis.MessagePort && typeof Port==="function" ? 1:0;
      if(mode===2){
        const x={a:1};
        markAsUncloneable(x);
        return Object.keys(x).join(",")==="a" ? x.a : 0;
      }
      return markAsUncloneable(null)===undefined ? 1 : 0;
    }`,
    { target: "standalone", platform: "node", allowJs: true, prefer: "quick-build", emitWat: false },
  );
  if (!built.success) throw new Error(JSON.stringify(built.errors.slice(0, 3)));
  const mod = await WebAssembly.compile(built.binary);
  for (const imp of WebAssembly.Module.imports(mod)) {
    expect(imp.module).toBe("env");
    expect(["__date_now", "__monotonic_now", "__wake_after"]).toContain(imp.name);
  }
  const instance = new WebAssembly.Instance(
    mod,
    buildCompiledImports(built, { dateNow: Date.now }) as WebAssembly.Imports,
  );
  const run = instance.exports.run as (mode: number) => number;
  expect([0, 1, 2, 3].map((mode) => run(mode))).toEqual([1, 1, 1, 1]);
});
