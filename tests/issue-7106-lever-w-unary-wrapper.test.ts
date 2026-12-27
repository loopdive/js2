// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// #7106 — `-`, `+`, `!` and `~` before `new Number(..)`, `new String(..)`, `new Boolean(..)` and `new Object()`.

import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";

const SIGNS: Record<string, { body: string; expected: number }> = {
  negNumber: { body: "return -new Number(1);", expected: -1 },
  plusString: { body: 'return +new String("1");', expected: 1 },
  negBoolean: { body: "return -new Boolean(true);", expected: -1 },
  plusBooleanFalse: { body: "return +new Boolean(false);", expected: 0 },
  negStringHex: { body: 'return -new String("0x10");', expected: -16 },
  plusStringNaN: { body: 'return +new String("x");', expected: NaN },
};

const OTHERS: Record<string, { body: string; expected: number }> = {
  notBoolean: { body: "return !new Boolean(false) ? 1 : 0;", expected: 0 },
  tildeNumber: { body: "return ~new Number(1);", expected: -2 },
  plusObject: { body: "return +new Object();", expected: NaN },
};

function source(cases: Record<string, { body: string }>): string {
  return Object.entries(cases)
    .map(([name, { body }]) => `export function ${name}(): number { ${body} }`)
    .join("\n");
}

async function instantiate(result: CompileResult): Promise<Record<string, () => unknown>> {
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  return instance.exports as Record<string, () => unknown>;
}

async function compileOk(text: string, options: { fileName?: string; allowJs?: boolean } = {}): Promise<CompileResult> {
  const result = await compile(text, {
    fileName: "issue-7106-lever-w-unary-wrapper.ts",
    skipSemanticDiagnostics: true,
    ...options,
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  return result;
}

describe("#7106 unary -/+ on a primitive wrapper", () => {
  it("-/+ answer with the wrapped value", async () => {
    const result = await compileOk(source(SIGNS));
    const exports = await instantiate(result);
    for (const [name, { expected }] of Object.entries(SIGNS)) {
      expect(exports[name]!(), name).toBe(expected);
    }
  });

  it("!, ~ and new Object()", async () => {
    const result = await compileOk(source(OTHERS));
    const exports = await instantiate(result);
    for (const [name, { expected }] of Object.entries(OTHERS)) {
      expect(exports[name]!(), name).toBe(expected);
    }
  });

  it("-/+ in the top-level code of a script", async () => {
    const script = (expected: number) => `
      if (-new Number(1) !== ${expected}) throw "neg";
      var plus = +new String("2");
      if (plus !== 2) throw "plus";
    `;
    const options = { fileName: "lever-w-script.js", allowJs: true };
    const result = await compileOk(script(-1), options);
    await expect(instantiate(result)).resolves.toBeDefined();
    await expect(instantiate(await compileOk(script(1), options))).rejects.toThrow();
  });
});
