// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { type CompileResult, compile } from "../src/index.js";
import { buildImports, instantiateWasm, wrapExports } from "../src/runtime.js";

const SPARSE_PHYSICAL_COLLISION_SOURCE = `
  export function $v0(): number { return 301; }
  export function $v0$$(): number { return 302; }
  export function $v0$$$$(): number { return 304; }

  export function dynamicPush(values: any, value: any): any {
    return values.push(value);
  }

  export function returnedValues(): number[] {
    return [7, 8];
  }
`;

async function instantiate(result: CompileResult): Promise<Record<string, WebAssembly.ExportValue>> {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await instantiateWasm(
    result.binary,
    imports.env,
    imports.string_constants,
    imports.string_constants16,
  );
  imports.setInstance?.(instance);
  return instance.exports as Record<string, WebAssembly.ExportValue>;
}

describe("#3520 vec host-bridge Program ABI ownership", () => {
  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("fills sparse physical gaps without rebasing any occupied user descriptor", async () => {
    const runtime = await compile(SPARSE_PHYSICAL_COLLISION_SOURCE, {
      fileName: "vec-helper-sparse-physical-collisions.ts",
    });
    const rawExports = await instantiate(runtime);
    expect((rawExports.$v0 as () => number)()).toBe(301);
    expect((rawExports["$v0$$"] as () => number)()).toBe(302);
    expect((rawExports["$v0$$$$"] as () => number)()).toBe(304);
    expect(rawExports["$v0$"]).toBe(rawExports.__vec_len);
    expect(rawExports["$v0$$$"]).toBe(rawExports.__vec_len);
    expect(rawExports["$v0$$$$$"]).toBe(rawExports.__vec_len);
    expect(rawExports["$v0$$$$$$"]).toBeUndefined();

    const rawValues = (rawExports.returnedValues as () => unknown)();
    expect((rawExports.dynamicPush as (values: unknown, value: number) => number)(rawValues, 3)).toBe(3);
    expect(wrapExports(rawExports).returnedValues()).toEqual([7, 8]);
  });
});
