// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10694) A variable that holds an object literal first and a number later, as minifiers write them, in a program whose
// analysis gives up. The checker then knows no type, also not of the literal.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as knownTypes from "../src/ir/analysis/object-flow/known-types.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { expectedNumber, numberRunner } from "./helpers/number-programs.js";

vi.mock("../src/ir/analysis/object-flow/known-types.js", { spy: true });
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(knownTypes.knownTypesWhile).mockReturnValue(undefined);
  vi.mocked(knownTypes.knownTypesInTime).mockReturnValue(undefined);
});

describe.each(["wasmgc", "linear"] as const)("a number after it on %s", (backend) => {
  it.each([
    ["an object", "{ lines: () => text.split(' ') }", "v.lines()"],
    ["one of two objects", "text ? { lines: () => text.split(' ') } : { lines: () => [] }", "v.lines()"],
    ["an object that another variable holds too", "w = { lines: () => text.split(' ') }", "v.lines()"],
    ["an object behind a comma", "(0, { lines: () => text.split(' ') })", "v.lines()"],
  ])("%s", async (_name, first, lines) => {
    const source = `export function count(text) {
      var w, v = ${first}, all = ${lines};
      for (v = 0; v < all.length && !all[v].includes("x"); ) v++;
      return v;
    }
    `;
    const run = 'return count("a b x c") * 10 + count("a b"); }';
    const files = {
      "count.js": source,
      "main.ts": `import { count } from "./count.js"; export function run(): number { ${run}`,
    };
    const result = await compileMulti(files, "main.ts", {
      ...laneOptions(backend),
      allowJs: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.errors).toEqual([]);
    expect(numberRunner(result.binary)()).toBe(expectedNumber(`${source}function run() { ${run}`));
  });
});
