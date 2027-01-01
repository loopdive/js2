// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Native Number::toString integer fast path.
 *
 * Small integers delegate to the radix-10 formatter. They do so before the
 * generic path looks for NaN and the infinities and takes its buffer, which
 * the dominant counter/index formatting regime does not need.
 */
import { afterEach, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
// (#6768) These cases inspect the emitted body of a function that is dead in
// the test program (never called, or inlined away); the standalone reachability
// sweep would stub it to `unreachable`.
process.env.JS2WASM_FUNC_SWEEP = "0";

const ENV_NAME = "JS2WASM_NUMBER_TO_STRING_INTEGER_FASTPATH";
const originalEnv = process.env[ENV_NAME];

afterEach(() => {
  if (originalEnv === undefined) delete process.env[ENV_NAME];
  else process.env[ENV_NAME] = originalEnv;
});

async function numberToStringWat(disabled: boolean): Promise<string> {
  if (disabled) process.env[ENV_NAME] = "0";
  else delete process.env[ENV_NAME];
  const result = await compile(
    `export function run(value: number): number {
       return value.toString().length;
     }`,
    {
      fileName: disabled ? "number-string-control.ts" : "number-string-fast.ts",
      target: "standalone",
      optimize: 4,
      emitWat: true,
      emitWatOnlyFunctions: ["number_toString"],
    },
  );
  expect(result.success, result.success ? "" : String(result.errors?.[0]?.message)).toBe(true);
  return result.wat ?? "";
}

describe("native Number::toString integer fast path", () => {
  it("returns small integers before the tests of the generic path", async () => {
    const wat = await numberToStringWat(false);
    const integerCheck = wat.indexOf("f64.floor");
    const notANumber = wat.indexOf("f64.ne");
    expect(integerCheck).toBeGreaterThanOrEqual(0);
    expect(notANumber).toBeGreaterThan(integerCheck);
  });

  it("keeps a kill switch that restores the order of the control", async () => {
    const wat = await numberToStringWat(true);
    const integerCheck = wat.indexOf("f64.floor");
    const notANumber = wat.indexOf("f64.ne");
    expect(notANumber).toBeGreaterThanOrEqual(0);
    expect(integerCheck).toBeGreaterThan(notANumber);
  });
});
