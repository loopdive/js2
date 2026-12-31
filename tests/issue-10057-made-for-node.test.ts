// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10057 — a bundle that reads Node's `process` or `Buffer` compiles without a word about the platform: it gets Node's,
// unless it brings its own.

import { describe, expect, it } from "vitest";
import { buildCompiledImports } from "../src/runtime.js";
import { compileApart } from "./helpers/child-compile.js";

/** What the expression `answer` is in the program `source`, compiled with the defaults. */
async function answerIn(source: string, answer: string): Promise<string> {
  const text = `const text = String(${answer});
    /** @param {number} index @returns {number} */
    export const charAt = (index) => index < text.length ? text.charCodeAt(index) : 0;`;
  const result = await compileApart(`${source}\n${text}`, { fileName: "bundle.js", prefer: "quick-build" });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const imports = buildCompiledImports(result, { dateNow: Date.now }) as WebAssembly.Imports;
  const { charAt } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), imports)
    .exports as { charAt(index: number): number };
  let printed = "";
  for (let code = charAt(0); code !== 0; code = charAt(printed.length)) printed += String.fromCharCode(code);
  return printed;
}

describe("#10057 a program that reads Node's globals", { timeout: 300_000 }, () => {
  it("has Node's `process`", async () => {
    const wrapped = "const wrap = (module) => () => module(); const node = wrap(() => globalThis.process.platform);";
    expect(await answerIn(wrapped, "[node(), process.cwd(), typeof process.env.JS2_10057]")).toBe("linux,/,undefined");
  });

  it.each(["||", "??"])("keeps its own `Buffer` behind `%s`", async (operator) => {
    const source = `const own = globalThis.Buffer = globalThis.Buffer ${operator} class Own {};`;
    expect(await answerIn(source, "[own.name, typeof process]")).toBe("Own,undefined");
  });

  it.each([
    ["export const f = () => process.pid;", { platform: "web" }],
    ["export const f = () => { document.title = String(process.pid); };", {}],
  ] as const)("is told that a web page has no `process`: %s", async (source, options) => {
    const { success, errors } = await compileApart(source, options);
    expect(success).toBe(false);
    expect(errors[0]!.message).toContain("does not support 'process' yet");
  });
});
