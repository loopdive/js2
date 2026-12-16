// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { type JavaScriptAdapterManifestV1, compile, validateJavaScriptAdapterManifest } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

const ACORN_PARSE_SHAPE = `
  var pp = {};
  function stringToNumber(str, legacy) {
    if (legacy) return parseInt(str, 8);
    return parseFloat(str.replace(/_/g, ""));
  }
  pp.read = function (str) { return parseInt(str, 8); };
  export function run(str) {
    return stringToNumber(str, true) + pp.read(str);
  }
`;

describe("#4585 npm compatibility refresh resilience", () => {
  // (#6708) parseInt is native now: the Acorn shape that once duplicated the ambient `env.parseInt` slot imports
  // none, and the string argument reaches it through the export boundary policy (`wrapCompiledExports`).
  it("compiles the Acorn parseInt shape without an ambient parseInt import", async () => {
    const previous = process.env.JS2WASM_LIB_SCAN;
    try {
      for (const scanner of [undefined, "checker"] as const) {
        if (scanner === undefined) Reflect.deleteProperty(process.env, "JS2WASM_LIB_SCAN");
        else process.env.JS2WASM_LIB_SCAN = scanner;
        const result = await compile(ACORN_PARSE_SHAPE, {
          fileName: "acorn-parse-shape.mjs",
          skipSemanticDiagnostics: true,
        });
        expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
        expect(WebAssembly.validate(result.binary)).toBe(true);

        const physical = WebAssembly.Module.imports(new WebAssembly.Module(result.binary)).filter(
          ({ module, name }) => module === "env" && name === "parseInt",
        );
        expect(physical, scanner ?? "syntactic").toHaveLength(0);

        const manifest = result.adapterManifest!;
        expect(
          manifest.imports.filter(({ module, name }) => module === "env" && name === "parseInt"),
          scanner ?? "syntactic",
        ).toHaveLength(0);

        const imports = result.importObject!;
        const { instance } = await WebAssembly.instantiate(result.binary, imports);
        imports.__setInstance?.(instance);
        const exports = wrapCompiledExports(result, instance) as { run(value: string): number };
        expect(exports.run("17")).toBe(30);

        const [first] = manifest.imports;
        const forged = { ...manifest, imports: [...manifest.imports, first!] } as JavaScriptAdapterManifestV1;
        expect(validateJavaScriptAdapterManifest(forged)).toContain(
          `duplicate adapter import '${first!.module}::${first!.name}' appears 2 times`,
        );
      }
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, "JS2WASM_LIB_SCAN");
      else process.env.JS2WASM_LIB_SCAN = previous;
    }
  });

  it("uses a supported optimized tier for standalone npm measurements", () => {
    const generator = readFileSync(new URL("../scripts/generate-npm-compat-report.mjs", import.meta.url), "utf8");
    const build = generator.slice(
      generator.indexOf("async function buildPreparedLaneBinary"),
      generator.indexOf("async function measurePreparedLane"),
    );

    expect(generator).toContain("NPM_COMPAT_STANDALONE_OPTIMIZE_LEVEL = 4");
    expect(generator).toContain("assertMeasuredOptimizationReceipts(packages)");
    expect(generator).toContain("--reuse-standalone-binary is diagnostic-only");
    expect(generator.match(/failedPerfLane\(/g)).toHaveLength(1);
    expect(generator).toContain("optimizationVerified: false");
    expect(generator).toContain("optimizationReceiptHolds(lane, expectedLevel)");
    // (#6742, #8054) The Prepared path emits the raw module; the lane optimizes it under the size/time budget, so
    // the level that produced the artifact is known and recorded.
    expect(build).toContain('compilePreparedBenchmark(program, { target: "standalone" })');
    expect(build).toContain("optimizeStandaloneLaneBinary(build.binary");
    expect(build).toContain("requestedLevel: NPM_COMPAT_STANDALONE_OPTIMIZE_LEVEL");
    expect(generator).toContain("optimizationLevels: { standalone: NPM_COMPAT_STANDALONE_OPTIMIZE_LEVEL }");
  });
});
