// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { repeatString } from "../src/ir/string-runtime.js";

describe("#3518 Transaction B — typed string.repeat foundation", () => {
  it("defines full ToIntegerOrInfinity repeat semantics, including throwing counts", () => {
    expect(repeatString("ab", Number.NaN)).toBe("");
    expect(repeatString("ab", -0)).toBe("");
    expect(repeatString("ab", -0.5)).toBe("");
    expect(repeatString("ab", 1.9)).toBe("ab");
    expect(repeatString("ab", 3)).toBe("ababab");
    expect(() => repeatString("", -1)).toThrow(RangeError);
    expect(() => repeatString("ab", -Infinity)).toThrow(RangeError);
    expect(() => repeatString("ab", Infinity)).toThrow(RangeError);
  });

  // The JS target used to call a host `env.string_repeat` import. Since the native-first core (#6979) strings are
  // native on every target, so repeat runs in the module and JavaScript reaches it through the compiled exports
  // adapter. The answers are the ones the host import gave.
  async function compiledJsRepeat(): Promise<(value: string, count: number) => string> {
    // Load the public compiler only after the leaf provider modules above have
    // settled; eager co-import creates the repository's collections cycle.
    const { buildCompiledImports, compile } = await import("../src/index.js");
    const { wrapCompiledExports } = await import("../src/runtime.js");
    const result = await compile(
      `export function repeat(value: string, count: number): string { return value.repeat(count); }`,
      { fileName: "issue-3518-host-repeat.ts" },
    );
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(result.imports.some((entry) => entry.name === "string_repeat")).toBe(false);
    const imports = buildCompiledImports(result);
    const { instance } = await WebAssembly.instantiate(result.binary, imports);
    imports.setInstance?.(instance);
    return (wrapCompiledExports(result, instance) as Record<string, Function>).repeat as (
      value: string,
      count: number,
    ) => string;
  }

  it("executes repeat on the JS target through the compiled exports adapter", async () => {
    const repeat = await compiledJsRepeat();
    expect(repeat("a", -0.5)).toBe("");
    expect(repeat("a", Number.NaN)).toBe("");
    expect(repeat("a", -0)).toBe("");
    expect(repeat("a", 0)).toBe("");
    expect(repeat("a", 1)).toBe("a");
    expect(repeat("a", 1.9)).toBe("a");
    expect(repeat("ab", 3)).toBe("ababab");
    expect(() => repeat("a", -1)).toThrow(RangeError);
    expect(() => repeat("a", -Infinity)).toThrow(RangeError);
    expect(() => repeat("a", Infinity)).toThrow(RangeError);
    expect(() => repeat("", -1)).toThrow(RangeError);
    expect(repeat("", Number.MAX_SAFE_INTEGER)).toBe("");
  });

  // #7442: a result past the native string length limit throws RangeError ("Invalid string length"), as node does.
  it("throws RangeError for a result longer than the string limit (#7442)", async () => {
    const repeat = await compiledJsRepeat();
    expect(() => repeat("a", Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
  });
});
