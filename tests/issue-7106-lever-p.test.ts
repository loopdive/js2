// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// #7106 — `String.prototype.<method>.call(r, …)` on receivers of every type, `.apply`, and a replaced method.
// Each row's expected value is Node's answer, recorded with the row.

import { describe, expect, it } from "vitest";

import { compile, type CompileResult } from "../src/index.js";

type CompileTarget = undefined | "standalone";

type Row = readonly [expression: string, expected: string | number];

const PRIMITIVES: Record<string, Row> = {
  trimBoolean: ["String.prototype.trim.call(true)", "true"],
  trimFalse: ["String.prototype.trim.call(false)", "false"],
  trimNegativeZero: ["String.prototype.trim.call(-0)", "0"],
  trimLargeNumber: ["String.prototype.trim.call(1e21)", "1e+21"],
  trimFraction: ["String.prototype.trim.call(123.1234567)", "123.1234567"],
  trimNaN: ["String.prototype.trim.call(NaN)", "NaN"],
  trimString: ['String.prototype.trim.call("  ab\\n ")', "ab"],
  charAtNumber: ["String.prototype.charAt.call(12345, 2)", "3"],
  indexOfBoolean: ['String.prototype.indexOf.call(true, "u")', 2],
  sliceNumber: ["String.prototype.slice.call(1e21, 0, 2)", "1e"],
};

const OTHERS: Record<string, Row> = {
  nullReceiver: [
    "(function () { try { String.prototype.trim.call(null); return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; } })()",
    1,
  ],
  undefinedReceiver: [
    "(function () { try { String.prototype.trim.call(undefined); return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; } })()",
    1,
  ],
  objectReceiver: ['String.prototype.trim.call({ toString() { return " o "; } })', "o"],
  wrapperReceiver: ['String.prototype.trim.call(new String(" s "))', "s"],
  methodWithoutRow: ['String.prototype.localeCompare.call("a", "a")', 0],
  applyBorrow: ['String.prototype.trim.apply("  a ")', "a"],
};

const PATCHED_PROTOTYPE = `String.prototype.trim = function () { return "patched"; };
export function patched(): number { return String.prototype.trim.call(" a ") === "patched" ? 1 : 0; }`;

function source(cases: Record<string, Row>): string {
  return Object.entries(cases)
    .map(
      ([name, [expr, expected]]) =>
        `export function ${name}(): number { return ${expr} === ${JSON.stringify(expected)} ? 1 : 0; }`,
    )
    .join("\n");
}

async function instantiate(result: CompileResult): Promise<Record<string, () => unknown>> {
  const imports = (result.importObject ?? {}) as WebAssembly.Imports & {
    setExports?: (exports: WebAssembly.Exports) => void;
  };
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  imports.setExports?.(instance.exports);
  return instance.exports as Record<string, () => unknown>;
}

async function compileTarget(text: string, target: CompileTarget): Promise<CompileResult> {
  const result = await compile(text, {
    fileName: "issue-7106-lever-p.ts",
    skipSemanticDiagnostics: true,
    ...(target ? { target } : {}),
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  return result;
}

describe("#7106 lever P — String.prototype borrow over a primitive receiver", () => {
  it.each<CompileTarget>([undefined, "standalone"])("answers as JS (%s)", async (target) => {
    const result = await compileTarget(source(PRIMITIVES), target);
    const exports = await instantiate(result);
    for (const name of Object.keys(PRIMITIVES)) {
      expect(exports[name]!(), name).toBe(1);
    }
  });

  it.each<CompileTarget>([undefined, "standalone"])("answers for other receivers and .apply (%s)", async (target) => {
    const result = await compileTarget(source(OTHERS), target);
    const exports = await instantiate(result);
    for (const name of Object.keys(OTHERS)) {
      expect(exports[name]!(), name).toBe(1);
    }
  });

  it.each<CompileTarget>([undefined, "standalone"])("reads a patched String.prototype (%s)", async (target) => {
    const result = await compileTarget(PATCHED_PROTOTYPE, target);
    const exports = await instantiate(result);
    expect(exports.patched!()).toBe(1);
  });
});
