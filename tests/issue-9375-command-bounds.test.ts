// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, beforeEach, expect, it } from "vitest";
import { commandLiterals } from "../src/compiler/command-literals.js";
import { optimizeCommand } from "../src/compiler/command-optimization.js";
import { BRANCH_HINT_SECTION, readBranchHints } from "../src/emit/branch-hint-section.js";
import { withCustomSection } from "../src/emit/wasm-sections.js";
import { useBuildStore } from "../src/ir-option/build-store.js";
import type { OptimizeResult } from "../src/optimize.js";
import { FLATTEN_OMITTED } from "../src/shared/contracts/optimizer-warning.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { assemble } from "./native-helpers.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  useBuildStore(undefined);
  setPreparedValidation(checking);
});

function limits(i: number, f: number, cmp = "i32.gt_s") {
  return assemble(`(module
    (import "env" "noop" (func))
    (memory (export "memory") 1)
    (data (i32.const 0) "abc")
    (global (mut i32) (i32.const 0))
    (func $outer__closure_1 (export "test") (param i32 f64) (result i32)
      local.get 0 i32.const ${i} ${cmp}
      if i32.const 1 return end
      block local.get 1 f64.const ${f} f64.le br_if 0 i32.const 2 return end
      i32.const 3))`);
}

function answers(binary: Uint8Array) {
  const mod = new WebAssembly.Module(Uint8Array.from(binary));
  const exports = new WebAssembly.Instance(mod, { env: { noop() {} } }).exports;
  expect(Object.keys(exports).sort()).toEqual(["memory", "test"]);
  const test = exports.test as (i: number, f: number) => number;
  return [test(7, 3), test(-1, 200), test(-1, -2), test(-1, NaN)];
}

it("reuses Binaryen output for new signed and floating point bounds, including wider encodings", async () => {
  const cache = new Map<string, OptimizeResult>();
  useBuildStore({
    read: () => undefined,
    write: () => {},
    optimize: async (bytes, _, compile) => {
      const key = Buffer.from(bytes).toString("base64");
      if (!cache.has(key)) cache.set(key, await compile());
      return cache.get(key)!;
    },
  });
  for (const [i, f] of [
    [3, 3],
    [2147483647, 201],
    [-2147483648, -5],
  ] as const) {
    const input = await limits(i, f);
    const edited = await optimizeCommand(input, { level: 3 });
    expect(edited.optimized).toBe(true);
    expect(cache.size).toBe(2);
    expect(answers(edited.binary)).toEqual(answers(input));
  }
  await optimizeCommand(await limits(3, 3, "i32.lt_s"), { level: 3 });
  expect(cache.size).toBe(3);
});

it("relocates both if and br_if after changes to instruction widths, counting imports", async () => {
  // Start at the local declaration vector. The first constant takes two or six bytes,
  // the second always takes nine. Each global.get takes two.
  const hinted = async (value: number, delta: number) => {
    const source = await limits(value, 6);
    const hints = Uint8Array.of(1, 1, 2, 6 + delta, 1, 0, 26 + delta, 1, 1);
    return commandLiterals(withCustomSection(source, BRANCH_HINT_SECTION, hints))!;
  };
  const narrow = await hinted(1, 0);
  const wide = await hinted(2147483647, 4);
  expect(wide.code).toEqual(narrow.code);
  const bound = wide.bind(narrow.code)!;
  const mod = new WebAssembly.Module(Uint8Array.from(bound));
  expect(readBranchHints(mod).get(1)).toEqual([
    { offset: 6, usually: 0 },
    { offset: 19, usually: 1 },
  ]);
  expect(answers(bound)).toEqual([3, 2, 3, 2]);
});

it("leaves unsigned bounds and equality tests visible to the optimizer", async () => {
  for (const cmp of ["i32.le_u", "i32.eq"]) {
    const first = commandLiterals(await limits(1, 3, cmp))!;
    const second = commandLiterals(await limits(2, 3, cmp))!;
    expect(first.code).not.toEqual(second.code);
  }
});

it("declines ambiguous or non-canonical branch metadata", async () => {
  const input = await limits(3, 5);
  const hint = Uint8Array.of(1, 1, 1, 6, 1, 1);
  const first = withCustomSection(input, BRANCH_HINT_SECTION, hint);
  expect(commandLiterals(withCustomSection(first, BRANCH_HINT_SECTION, hint))).toBeUndefined();
  expect(commandLiterals(withCustomSection(input, BRANCH_HINT_SECTION, Uint8Array.of(...hint, 0)))).toBeUndefined();
});

it.each(Object.values(FLATTEN_OMITTED))("keeps the validated retry and its diagnostic for %s", async (warning) => {
  const input = await limits(-10, 4);
  let requests = 0;
  useBuildStore({
    read: () => undefined,
    write: () => {},
    optimize: async (binary) => ({ binary, optimized: true, warning: ++requests === 1 ? warning : undefined }),
  });
  const result = await optimizeCommand(input, { level: 4 });
  expect(answers(result.binary)).toEqual(answers(input));
  expect(result.warning).toBe(warning);
  expect(requests).toBe(2);
});

it("discards the plan on an unrelated optimizer warning", async () => {
  const input = await limits(-10, 4);
  let requests = 0;
  useBuildStore({
    read: () => undefined,
    write: () => {},
    optimize: async (binary) => ({
      binary,
      optimized: true,
      warning: ++requests === 1 ? "partial optimization" : undefined,
    }),
  });
  const result = await optimizeCommand(input, { level: 4 });
  expect(requests).toBe(3);
  expect(result.binary).toEqual(input);
});
