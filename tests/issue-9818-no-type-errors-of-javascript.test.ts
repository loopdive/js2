// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9818) On the IR path TypeScript does not check the types of JavaScript files. Those of TypeScript files it does.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { compile, compileMulti } from "../src/index.js";

/** A number that becomes a string, a missing argument, an unknown member: errors for TypeScript alone. */
const LOOSE = `let y = 1; y = "s"; function two(a, b) { return b === undefined ? 2 : a; }
export function run() { const o = {}; o.p = two(1); return y === "s" && o.p === 2 && o.q === undefined ? 7 : 0; }`;

const run = (binary: Uint8Array): unknown => {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  (exports.__module_init as (() => void) | undefined)?.();
  return exports;
};

describe("type errors", () => {
  it.each([
    [true, []],
    ["of-javascript", ["main.ts"]],
    [undefined, ["loose.js", "main.ts"]],
  ] as const)("skipSemanticDiagnostics: %s", (skipSemanticDiagnostics, files) => {
    const main = `import { run } from "./loose.js"; export const text: string = 1; run();`;
    const options = { allowJs: true, skipSemanticDiagnostics };
    const { diagnostics } = analyzeMultiSource({ "loose.js": LOOSE, "main.ts": main }, "main.ts", undefined, options);
    expect([...new Set(diagnostics.map(({ file }) => file?.fileName))].sort()).toEqual(files);
  });

  it("a JavaScript file gets none", async () => {
    const { success, errors, binary } = await compile(LOOSE, { fileName: "loose.js", ir: true });
    expect([success, errors]).toEqual([true, []]);
    expect(run(binary)).toHaveProperty("run");
  });

  it("a variable that becomes undefined is no reason to refuse a program", async () => {
    const { success, errors } = await compile("var a = 1; var b = a; b = undefined;", {
      fileName: "test.js",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect([success, errors]).toEqual([true, []]);
  });

  it("a TypeScript file next to it keeps its own with `checkTypes`", async () => {
    const main = `import { run } from "./loose.js"; const text: string = 1; export const go = (): number => run();`;
    const { success, errors } = await compileMulti({ "loose.js": LOOSE, "main.ts": main }, "main.ts", {
      allowJs: true,
      ir: true,
      checkTypes: true,
    });
    expect(success).toBe(false);
    expect(errors.map(({ file, code }) => [file, code])).toEqual([["main.ts", 2322]]);
  });

  it.each(["class let {}", "export const a = 1; let yield = 1;", "'use strict'; delete a;"])(
    "an early error is still one: %s",
    async (source) => {
      const { success, errors } = await compile(source, { fileName: "early.js", ir: true });
      expect(success).toBe(false);
      expect(errors.length).toBeGreaterThan(0);
    },
  );
});
