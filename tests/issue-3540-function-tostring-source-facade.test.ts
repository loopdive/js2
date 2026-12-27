// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { wrapCompiledExports } from "../src/runtime.js";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const NATIVE_FUNCTION_SOURCE = "function () { [native code] }";

async function run(source: string): Promise<number> {
  const result = await compile(source, {
    fileName: "issue-3540-function-tostring-source-facade.ts",
    target: "standalone",
  });
  expect(
    result.success,
    `compile failed:\n${(result.errors ?? []).map((e) => `  L${e.line}: ${e.message}`).join("\n")}`,
  ).toBe(true);
  expect(result.imports.filter((i) => i.module === "env")).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  return (wrapCompiledExports(result, instance) as { test: () => number }).test();
}

const rawClosureSource = `
  export function test(): number {
    const f = (x: number): number => x + 1;
    const source: string = "" + f;
    return source === ${JSON.stringify(NATIVE_FUNCTION_SOURCE)} && f(41) === 42 ? 1 : 0;
  }
`;

describe("#3540 Function source facade for compiled closures", () => {
  it("concatenation emits NativeFunction syntax without changing callability", async () => {
    expect(await run(rawClosureSource)).toBe(1);
  });

  it("ordinary objects keep ordinary object coercion", async () => {
    expect(
      await run(
        `
          export function test(): number {
            const o: any = {};
            return ("" + o) === "[object Object]" ? 1 : 0;
          }
        `,
      ),
    ).toBe(1);
  });
});
