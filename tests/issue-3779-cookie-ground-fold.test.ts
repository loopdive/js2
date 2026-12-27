// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
// @ts-expect-error — dogfood setup is intentionally plain ESM.
import { setupCookie } from "./dogfood/setup-cookie.mjs";

const HEADER = "a=1; b=2; c=3; d=4; e=5; f=6; g=7; h=8";
const BENCHMARK_EXPORT = "__npmCompatStandaloneBenchmark";

function cookieSource(): string {
  return readFileSync(setupCookie().entryModulePath, "utf8");
}

function driver(header = HEADER): string {
  return `
import { parseCookie } from "./cookie.js";

function cookieOperation() {
  var parsed = parseCookie(${JSON.stringify(header)});
  return parsed.a === "1" && parsed.h === "8" ? 1 : 0;
}

/** @param {number} iterations */
export function ${BENCHMARK_EXPORT}(iterations) {
  var checksum = 0;
  for (var index = 0; index < iterations; index++) {
    checksum += cookieOperation();
  }
  return checksum;
}`;
}

describe("#3779 cookie standalone ground folding", () => {
  it("keeps the scalar batch on IR in a host-free standalone binary", async () => {
    const result = await compileMulti({ "cookie.js": cookieSource(), "benchmark.mjs": driver() }, "benchmark.mjs", {
      allowJs: true,
      skipSemanticDiagnostics: true,
      optimize: 4,
      target: "standalone",
    });

    expect(result.success).toBe(true);
    expect(result.binary?.length).toBeGreaterThan(0);
    const module = await WebAssembly.compile(result.binary!);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const instance = await WebAssembly.instantiate(module, {});
    const batch = instance.exports[BENCHMARK_EXPORT] as (iterations: number) => number;
    expect(batch(0)).toBe(0);
    expect(batch(10)).toBe(10);
  });
});
