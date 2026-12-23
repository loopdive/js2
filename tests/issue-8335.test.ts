// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8335 — BigInt literals on the Prepared standalone path: the realm's exact BigInt of the literal's value, wherever
// a value stands (module init, a function result, a closure, an object literal). Every accepted program runs twice: as
// written (node's answers return) and with one answer replaced by a wrong one (it throws), so a pass cannot come from
// a check that never ran.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as gc from "../src/codegen/index.js";
import * as linear from "../src/codegen-linear/index.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";

const options: Test262CompileOptions = {
  wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
  backend: "wasmgc",
  target: "standalone",
  sourceMap: false,
  optimize: false,
  emitWat: false,
  fileName: "test.js",
  allowJs: true,
};

afterEach(() => vi.restoreAllMocks());

/** Compile through the strict Prepared entry with no abort body, run the top-level code and report whether it threw. */
async function run(source: string): Promise<"returned" | "threw"> {
  for (const spy of [
    vi.spyOn(gc, "generateModule"),
    vi.spyOn(gc, "generateMultiModule"),
    vi.spyOn(linear, "generateLinearModule"),
    vi.spyOn(linear, "generateLinearMultiModule"),
  ])
    spy.mockImplementation(() => {
      throw new Error("strict request entered a direct generator");
    });
  const result = await compile(source, options);
  expect(result.errors.map((error) => error.message)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  try {
    const exports = instantiatePreparedArtifact(result).instance.exports;
    (exports.__module_init as (() => void) | undefined)?.();
    return "returned";
  } catch (error) {
    expect((error as object).constructor.name).toBe("Exception");
    return "threw";
  }
}

/** Each program carries node's answers; `[right, wrong]` is the one answer the second run replaces. */
const accepted = (cases: readonly (readonly [string, string, readonly [string, string]])[]) =>
  it.each(cases)("%s", async (_, source, [right, wrong]) => {
    expect(source).toContain(right);
    expect(await run(source)).toBe("returned");
    expect(await run(source.replace(right, wrong))).toBe("threw");
  });

describe("#8335 — BigInt literals are exact values on the Prepared path", () => {
  accepted([
    ["typeof a literal", 'var a = 5n;\nif (typeof a !== "bigint") throw 1;', ['"bigint"', '"number"']],
    [
      "a literal equals the BigInt of its digits and no other",
      'if (7n !== BigInt("7") || 7n === BigInt("8")) throw 1;',
      ['7n === BigInt("8")', '7n === BigInt("7")'],
    ],
    [
      "hex, octal and binary literals and numeric separators spell their value",
      'if (String(0xffn) !== "255" || String(0o17n) !== "15" || String(0b101n) !== "5" || String(1_000n) !== "1000") throw 1;',
      ['"1000"', '"1_000"'],
    ],
    [
      "a literal beyond 64 bits keeps every digit",
      "var a = 123456789012345678901234567890n;\n" +
        'if (a.toString() !== "123456789012345678901234567890" || a === 123456789012345678901234567891n) throw 1;',
      ['"123456789012345678901234567890"', '"123456789012345677877719597056"'],
    ],
    [
      "ToBoolean of a literal's value",
      "function truthy(x) { return x ? 1 : 0; }\nif (truthy(0n) !== 0 || truthy(1n) !== 1) throw 1;",
      ["truthy(0n) !== 0", "truthy(0n) !== 1"],
    ],
    [
      "a function returning a literal",
      'function f(year) { return 31536000000000000n; }\nif (f(1) !== 31536000000000000n || typeof f(1) !== "bigint") throw 1;',
      ["f(1) !== 31536000000000000n", "f(1) !== 31536000000000001n"],
    ],
    [
      "a literal captured by a closure and one an arrow returns",
      "const held = 2n;\nfunction read() { return held; }\nvar make = () => 3n;\n" +
        "if (read() !== 2n || make() !== 3n) throw 1;",
      ["make() !== 3n", "make() !== 2n"],
    ],
    [
      "a literal as an object literal's property value and method result",
      "var o = { a: 1n, f() { return 2n; } };\nif (o.a !== 1n || o.f() !== 2n) throw 1;",
      ["o.a !== 1n", "o.a !== 2n"],
    ],
    [
      "a literal passed as an argument and stored by assignment",
      'function kind(x) { return typeof x; }\nlet v = 2n;\nv = 3n;\nif (kind(7n) !== "bigint" || v !== 3n) throw 1;',
      ["v !== 3n", "v !== 2n"],
    ],
  ]);
});
