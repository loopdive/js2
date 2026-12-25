// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9346) Regular expressions as arguments and results of a compiled module. Acorn's trees hold the ones it parsed. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

type Api = Record<string, (...args: any[]) => any>;

async function load(source: string): Promise<Api> {
  const result = await compile(source, { fileName: "regexps.js", skipSemanticDiagnostics: true });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return wrapCompiledExports(result, instance) as Api;
}

describe("#9346 a RegExp crosses the exports of a module", () => {
  it("in both directions, with its flags, also inside an object", async () => {
    const { make, matches, wrap } = await load(`
      export function make(source, flags) { return new RegExp(source, flags); }
      export function matches(pattern, text) { return pattern.test(text) + ":" + pattern.source + ":" + pattern.flags; }
      export function wrap(pattern) { return { again: pattern, same: [pattern] }; }`);
    expect(make("a/b", "gi")).toEqual(/a\/b/gi);
    expect(matches(/^x+$/iu, "XX")).toBe("true:^x+$:iu");
    const wrapped = wrap(/q/s);
    expect(wrapped).toEqual({ again: /q/s, same: [/q/s] });
    expect(wrapped.same[0]).toBe(wrapped.again);
  }, 300_000);

  it("out of a module that only writes literals", async () => {
    const { literal } = await load(`export function literal(name) { return { name, pattern: /[a-z]+/g }; }`);
    expect(literal("words")).toEqual({ name: "words", pattern: /[a-z]+/g });
  }, 300_000);
});
