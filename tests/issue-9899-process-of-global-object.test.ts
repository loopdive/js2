// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9899 — a program made for Node finds `process` and `Buffer` on the global object as well, and holds only the parts
// of `process` that it uses there.

import { describe, expect, it } from "vitest";
import { moduleUsesOf } from "../src/node/library/outline.js";
import { withNodeModules } from "../src/node/library/with-node-modules.js";
import { buildCompiledImports } from "../src/runtime.js";
import { compileApart } from "./helpers/child-compile.js";

describe("#9899 `process` of the global object", () => {
  it.each([
    ["globalThis.process.env;", ["env"]],
    ["globalThis?.process?.env?.A;", ["env"]],
    ["(globalThis as any)['process'].platform;", ["platform"]],
    ["global.process.env;", ["env"]],
    ["const root = globalThis; root.process.env;", ["env"]],
    ["const { process, Deno } = globalThis; if (process !== undefined) process.env;", ["env"]],
    ["const { process: node } = globalThis; node.platform;", ["platform"]],
    ["const { process: { env } } = globalThis;", ["env"]],
    ["use(globalThis.process);", "all"],
    ["const { env = process } = {};", "all"],
    ["const { ...root } = globalThis; other.process.env;", undefined],
  ])("tells what `%s` takes of it", (text, members) => {
    const taken = moduleUsesOf("./a.ts", text).get("process");
    expect(taken instanceof Set ? [...taken] : taken).toEqual(members);
  });

  it("is there for a program made for Node alone", async () => {
    const program = { files: { "./a.ts": "use(globalThis.process.env, globalThis.Buffer);" }, entry: "./a.ts" };
    const globalsOf = async (isForNode: boolean) => (await withNodeModules(program, { isForNode })).onGlobalObject;
    expect(await globalsOf(true)).toEqual(["process", "Buffer"]);
    expect(await globalsOf(false)).toBeUndefined();
  });

  it("answers as in Node", { timeout: 300_000 }, async () => {
    const source = `
      const root = globalThis as any;
      root.process.env.JS2_9899 = "on";
      const { process: node } = globalThis as any;
      const text = [
        node === process, process.env.JS2_9899, typeof globalThis["process"], root?.process?.platform,
        globalThis.Buffer === Buffer, Object.keys(globalThis).includes("process"),
      ].join();
      export const charAt = (index: number): number => index < text.length ? text.charCodeAt(index) : 0;`;
    const result = await compileApart(source, { platform: "node", prefer: "quick-build" });
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    const imports = buildCompiledImports(result, { dateNow: Date.now }) as WebAssembly.Imports;
    const { charAt } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), imports)
      .exports as { charAt(index: number): number };
    let printed = "";
    for (let code = charAt(0); code !== 0; code = charAt(printed.length)) printed += String.fromCharCode(code);
    expect(printed).toBe("true,on,object,linux,true,false");
  });
});
