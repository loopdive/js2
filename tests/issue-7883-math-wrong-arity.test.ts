// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7883 — a Math call fits its method whatever its argument count (§21.3.2): a missing argument is `undefined`, whose
// ToNumber is NaN, and an extra one is evaluated and dropped. The IR claims such calls on the JS target and standalone,
// and a string-literal computed key (`Math["sin"](x)`) like the dot form.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { IR_MATH_METHOD_TABLE } from "../src/ir/realm/math-method-table.js";
import { buildImports, instantiateWasm, wrapCompiledExports } from "../src/runtime.js";

const SOURCE = `
let calls = 0;
function bump(): number { calls = calls + 1; return 7; }
export function missingUnary(): number { return Math.sin(); }
export function missingBinary(): number { return Math.pow(2); }
export function missingAtan2(): number { return Math.atan2(1); }
export function missingImul(): number { return Math.imul(3); }
export function extraEvaluated(): number { const r = Math.cos(0, bump()); return r * 10 + calls; }
`;
const NAMES = ["missingUnary", "missingBinary", "missingAtan2", "missingImul", "extraEvaluated"];

function nodeValues(): number[] {
  let calls = 0;
  const bump = () => {
    calls = calls + 1;
    return 7;
  };
  const call = (f: Function, ...args: unknown[]) => f.apply(Math, args) as number;
  return [
    call(Math.sin),
    call(Math.pow, 2),
    call(Math.atan2, 1),
    call(Math.imul, 3),
    ((r: number) => r * 10 + calls)(call(Math.cos, 0, bump())),
  ];
}

describe("#7883 Math calls with a missing or extra argument", () => {
  it.each([
    ["the JS target", {}],
    ["--target standalone", { target: "standalone" }],
  ])("compiles and claims every call on %s", async (_, options) => {
    const result = await compile(SOURCE, { fileName: "issue-7883.ts", skipSemanticDiagnostics: true, ...options });
    expect(result.success, result.errors[0]?.message).toBe(true);
    expect(result.irCompiledFuncs).toEqual(expect.arrayContaining(NAMES));
  });

  it("claims a string-literal computed key for every method, as the dot form", async () => {
    const methods = Object.entries(IR_MATH_METHOD_TABLE);
    const source = methods
      .map(([method, plan]) => {
        const args = ["x", "y"].slice(0, plan.arity).join(", ");
        return `export function key_${method}(x: number, y: number): number { return Math["${method}"](${args}); }`;
      })
      .join("\n");
    const result = await compile(source, { fileName: "issue-7883-key.ts" });
    expect(result.success, result.errors[0]?.message).toBe(true);
    expect(result.irCompiledFuncs).toEqual(expect.arrayContaining(methods.map(([method]) => `key_${method}`)));
  });

  it.each([
    ["Math.toString()", "export function f(): string { return Math.toString(); }"],
    ['Math.hasOwnProperty("x")', 'export function f(): boolean { return Math.hasOwnProperty("x"); }'],
    ['Math["constructor"]()', 'export function f(): string { return String(Math["constructor"]()); }'],
  ])("keeps the inherited member %s off the intrinsic table", async (_, source) => {
    for (const options of [{}, { target: "standalone" as const }]) {
      const result = await compile(source, {
        fileName: "issue-7883-inherited.ts",
        skipSemanticDiagnostics: true,
        ...options,
      });
      expect(result.success, result.errors[0]?.message).toBe(true);
      expect(result.irCompiledFuncs ?? []).not.toContain("f");
    }
  });

  it("answers as node does on --target standalone", async () => {
    const result = await compile(SOURCE, {
      fileName: "issue-7883.ts",
      skipSemanticDiagnostics: true,
      target: "standalone",
    });
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    const exports = instance.exports as Record<string, () => number>;
    expect(NAMES.map((name) => exports[name]!())).toEqual(nodeValues());
  });

  it("answers as node does on the JS target", async () => {
    const result = await compile(SOURCE, { fileName: "issue-7883.ts", skipSemanticDiagnostics: true });
    const built = buildImports(result.imports, {}, result.stringPool);
    const { instance } = await instantiateWasm(result.binary, built.env, built.string_constants);
    built.setExports?.(instance.exports as Record<string, Function>);
    const exports = wrapCompiledExports(result, instance);
    expect(NAMES.map((name) => exports[name]())).toEqual(nodeValues());
  });
});
