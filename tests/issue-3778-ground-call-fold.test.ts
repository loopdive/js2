// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { setupClsx } from "./dogfood/setup-clsx.mjs";
import { compiledExports } from "./helpers/answers-as-node.js";

const OP_NAME = "op_mixed_all_kinds";
const OP_BODY = "return clsx('base', { active: true, disabled: false }, ['extra', 'classes'], null, 'end');";
const EXPECTED = "base active extra classes end";

function pinnedClsxSource(): string {
  const { entryModulePath } = setupClsx();
  return readFileSync(entryModulePath, "utf8");
}

function clsxWithDriver(): string {
  return `${pinnedClsxSource()}\nexport function ${OP_NAME}() { ${OP_BODY} }\n`;
}

function clsxStandaloneFiles(): Record<string, string> {
  return {
    "clsx.mjs": pinnedClsxSource(),
    "benchmark.mjs": `
      import { clsx } from "./clsx.mjs";
      /** @param {number} iterations */
      export function bench(iterations) {
        var checksum = 0;
        for (var index = 0; index < iterations; index++) {
          checksum += (clsx("foo", "bar")).length;
        }
        return checksum;
      }
    `,
  };
}

describe("#3778 closed ground-call folding", () => {
  it("keeps the answer of the real package", async () => {
    const exports = await compiledExports(clsxWithDriver(), {
      fileName: "clsx.mjs",
      skipSemanticDiagnostics: true,
      optimize: 4,
    });
    expect(exports[OP_NAME]!()).toBe(EXPECTED);
  }, 120_000);

  it("emits the linked standalone benchmark as a constant scalar loop", async () => {
    const result = await compileMulti(clsxStandaloneFiles(), "benchmark.mjs", {
      allowJs: true,
      skipSemanticDiagnostics: true,
      optimize: 4,
      target: "standalone",
      emitWat: true,
      emitWatOnlyFunctions: ["bench"],
    });

    expect(result.success).toBe(true);
    expect(WebAssembly.Module.imports(await WebAssembly.compile(result.binary))).toEqual([]);
    expect(result.wat).toContain("(func $bench");
    const body = result.wat?.slice(result.wat.indexOf("(func $bench"), result.wat.indexOf('(export "bench"'));
    expect(body).not.toContain("array.new");
    expect(body).not.toContain("struct.new");

    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.bench as (iterations: number) => number)(0)).toBe(0);
    expect((instance.exports.bench as (iterations: number) => number)(10)).toBe(70);
  });
});
