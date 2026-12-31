// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10694) A variable that holds a literal of one type first and a number later, as minifiers and ajv write them, in a
// program whose analysis gives up. The checker then knows no type, also not of the literal.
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

describe.each(["wasmgc", "linear"] as const)("another value after it on %s", (backend) => {
  /** Compiles `source`, a module, and compares the answer of `run`, the body of a function that calls it, with Node's. */
  async function agreesWithNode(source: string, names: string, run: string): Promise<void> {
    const files = {
      "count.js": source,
      "main.ts": `import { ${names} } from "./count.js"; export function run(): number { ${run} }`,
    };
    const result = await compileMulti(files, "main.ts", {
      ...laneOptions(backend),
      allowJs: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.errors).toEqual([]);
    expect(numberRunner(result.binary)()).toBe(expectedNumber(`${source}function run() { ${run} }`));
  }

  it.each([
    ["an object", "{ lines: () => text.split(' ') }", "v.lines()"],
    ["one of two objects", "text ? { lines: () => text.split(' ') } : { lines: () => [] }", "v.lines()"],
    ["an object that another variable holds too", "w = { lines: () => text.split(' ') }", "v.lines()"],
    ["an object behind a comma", "(0, { lines: () => text.split(' ') })", "v.lines()"],
  ])("a number after %s", (_name, first, lines) =>
    agreesWithNode(
      `export function count(text) {
        var w, v = ${first}, all = ${lines};
        for (v = 0; v < all.length && !all[v].includes("x"); ) v++;
        return v;
      }
      `,
      "count",
      'return count("a b x c") * 10 + count("a b");',
    ),
  );

  // (#10766) ajv: `let passing = null; if (valid) passing = 0;`.
  it.each([
    ["a number", "null", "0"],
    ["a number", "undefined", "0"],
    ["a number", "void 0", "0"],
    ["a number", "'first'", "0"],
    ["a number", "flag ? function () { return 1; } : function () { return 2; }", "0"],
    ["true", "null", "true"],
    ["a text", "null", "'later'"],
    ["an object", "null", "{ later: 1 }"],
    ["an array", "null", "[1]"],
    ["null", "undefined", "null"],
    ["undefined", "null", "undefined"],
  ])("%s after %s: %s", (_name, first, later) =>
    agreesWithNode(
      `export function kind(flag) {
        let v = ${first};
        if (flag) v = ${later};
        return v === null ? 1 : v === 0 ? 2 : v === undefined ? 3 : v === true ? 4 : typeof v === "string" ? v.length : typeof v === "object" ? 8 : 9;
      }
      `,
      "kind",
      "return kind(true) * 10 + kind(false);",
    ),
  );
});
