// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — `var f = Object.getOwnPropertyDescriptor; f(obj, name).writable`, as test262's propertyHelper.js reads
// descriptors. Every result is compared with Node.

import { describe, expect, it } from "vitest";
import ts from "typescript";
import { compile, type CompileResult } from "../src/index.js";

const ALIAS = "var __getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;";

// The helpers have propertyHelper's shape: they throw on a failed check. propertyHelper's helpers are
// called with arbitrary objects, keys and messages.
const HELPERS = `
  /** @param {*} value @param {*} message */
  function assertTrue(value, message) { if (!value) { throw message; } }
  /** @param {object} obj @param {string|number|symbol} name */
  function expectWritable(obj, name) {
    if (!__getOwnPropertyDescriptor(obj, name).writable) { throw "expected writable"; }
  }
  /** @param {object} obj @param {string|number|symbol} name */
  function expectNotWritable(obj, name) {
    if (__getOwnPropertyDescriptor(obj, name).writable) { throw "expected not writable"; }
  }
  /** @param {object} obj @param {string|number|symbol} name */
  function expectEnumerable(obj, name) {
    var desc = __getOwnPropertyDescriptor(obj, name);
    if (!desc.enumerable) { throw "expected enumerable"; }
  }
  /** @param {object} obj @param {string|number|symbol} name */
  function expectConfigurable(obj, name) {
    assertTrue(__getOwnPropertyDescriptor(obj, name).configurable, "expected configurable");
  }
`;

const PROBE = `
  export function probe(): number {
    var o = { a: 1 };
    Object.defineProperty(o, "b", { value: 2, writable: false, enumerable: false, configurable: false });
    var n = 0;
    try { expectWritable(o, "a"); n += 1; } catch (e) {}
    try { expectWritable(o, "b"); } catch (e) { n += 2; }
    try { expectNotWritable(o, "b"); n += 4; } catch (e) {}
    try { expectEnumerable(o, "a"); n += 8; } catch (e) {}
    try { expectEnumerable(o, "b"); } catch (e) { n += 16; }
    try { expectConfigurable(o, "a"); n += 32; } catch (e) {}
    try { expectConfigurable(o, "b"); } catch (e) { n += 64; }
    try { expectWritable([5], 0); expectNotWritable(Array.prototype.map, "length"); n += 128; } catch (e) {}
    try { expectWritable(o, "missing"); } catch (e) { if (e instanceof TypeError) n += 256; }
    return n;
  }
`;

async function compileProbe(source: string, target?: "standalone" | "wasi"): Promise<CompileResult> {
  const result = await compile(source, {
    ...(target ? { target } : {}),
    skipSemanticDiagnostics: true,
    allowJs: true,
    fileName: "issue-7106-gopd.ts",
  } as never);
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  return result;
}

function nodeProbe(source: string): unknown {
  const js = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
  const exports: Record<string, () => unknown> = {};
  new Function("exports", js)(exports);
  return exports.probe!();
}

async function wasmProbe(result: CompileResult): Promise<unknown> {
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject ?? {});
  return (instance.exports.probe as () => number)();
}

describe("#7106 propertyHelper — the stored Object.getOwnPropertyDescriptor alias", () => {
  const source = `${ALIAS}${HELPERS}${PROBE}`;

  it("standalone: every descriptor check answers like node", async () => {
    const result = await compileProbe(source, "standalone");
    const got = await wasmProbe(result);
    expect(got).toBe(nodeProbe(source));
    expect(got).toBe(511);
  });

  it("wasi: the same checks compile", async () => {
    const result = await compileProbe(source, "wasi");
    expect(WebAssembly.validate(result.binary)).toBe(true);
  });

  it("follows an alias that gets another function", async () => {
    const reassigned = `${ALIAS}
      __getOwnPropertyDescriptor = function (o, k) { return { writable: false }; };
      ${HELPERS}${PROBE}`;
    expect(await wasmProbe(await compileProbe(reassigned))).toBe(nodeProbe(reassigned));
  });
});
