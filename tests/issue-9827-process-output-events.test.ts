// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9827 — `process.stdout` and `process.stderr` take listeners outside a WASI command, and only a program that may listen
// holds Node's `events` for it.

import { describe, expect, it } from "vitest";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { buildCompiledImports } from "../src/runtime.js";
import { LIBRARY_FILE } from "../src/shared/contracts/node-library-files.js";
import { compileApart } from "./helpers/child-compile.js";

describe("#9827 the outputs of process", () => {
  const holdsEvents = (use: string): boolean => {
    const files = { "./a.ts": `import process from "node:process";\n${use}` };
    return joinNodeModules({ files, entry: "./a.ts" }).files[LIBRARY_FILE]!.includes("EventEmitter.prototype.emit =");
  };

  it.each([
    ["process.stdout.isTTY; // on, once", false],
    ["process.stderr.columns;", false],
    ["process.env.A; emitter.on('a', f);", false],
    ["process.stdout.on('resize', f);", true],
    ["const { stderr } = process; stderr.once('close', f);", true],
  ])("`%s` holds `events`: %s", (use, holds) => {
    expect(holdsEvents(use)).toBe(holds);
  });

  it("answer as in Node", { timeout: 300_000 }, async () => {
    const source = `
      import process from "node:process";
      const { stdout, stderr } = process;
      const seen: string[] = [];
      const listener = (size: number) => { seen.push("resize" + size); };
      stdout.on("resize", listener);
      stdout.emit("resize", 1);
      stderr.emit("resize", 2);
      stdout.off("resize", listener);
      stdout.emit("resize", 3);
      process.on("mine", () => seen.push("mine"));
      process.emit("mine");
      seen.push(String(stdout === process.stdout), String(stdout.isTTY), String(stdout.listenerCount("resize")));
      const text = seen.join();
      export const charAt = (index: number): number => index < text.length ? text.charCodeAt(index) : 0;`;
    const result = await compileApart(source, { prefer: "quick-build" });
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    const imports = buildCompiledImports(result, { dateNow: Date.now }) as WebAssembly.Imports;
    const { charAt } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), imports)
      .exports as { charAt(index: number): number };
    let text = "";
    for (let code = charAt(0); code !== 0; code = charAt(text.length)) text += String.fromCharCode(code);
    expect(text).toBe("resize1,mine,true,false,0");
  });
});
