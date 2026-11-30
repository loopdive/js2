// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7513 — a native string built past NATIVE_STRING_MAX_LENGTH (2^30 code units) traps instead of carrying a wrong
// length. `+`, concat, templates, `+=` and join reach the guarded concat kernels; the catchable RangeError is #7548.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";
import { createCodegenContext } from "../src/codegen/context/create-context.js";
import { nativeStrHelperHandle } from "../src/codegen/func-space.js";
import { ensureNativeStringHelpers } from "../src/codegen/native-strings.js";
import { widenNonDefaultableTypes } from "../src/compiler/output.js";
import { emitBinary } from "../src/emit/binary.js";
import { NATIVE_STRING_MAX_LENGTH } from "../src/ir/string-runtime.js";
import { createEmptyModule, type Instr, type ValType } from "../src/ir/types.js";
import { ts } from "../src/ts-api.js";

const LIMIT = NATIVE_STRING_MAX_LENGTH;

type Target = "gc" | "standalone";

async function runMain(
  body: string,
  target: Target,
  options: { experimentalIR?: false; utf8Storage?: true } = {},
): Promise<number> {
  const result = await compile(`export function main(): number { ${body} }`, {
    fileName: "test.ts",
    target,
    ...options,
  });
  if (!result.success) throw new Error(result.errors.map((error) => error.message).join(" | "));
  const built = buildImports(result.imports, {}, result.stringPool);
  const imports = target === "standalone" ? {} : { env: built.env, string_constants: built.string_constants };
  const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
  return (instance.exports.main as () => number)();
}

// A rope of exactly the limit: thirty doublings of one code unit, never flattened.
const AT_LIMIT = `let s: string = "a"; for (let i = 0; i < 30; i++) s = s + s;`;

// [builder, the body; each builds one code unit past the limit]
const PAST_LIMIT: readonly (readonly [string, string])[] = [
  ["+", `${AT_LIMIT} return (s + "x").length;`],
  ["String.prototype.concat", `${AT_LIMIT} return s.concat("x").length;`],
  ["template", `${AT_LIMIT} return \`\${s}x\`.length;`],
  ["+=", `${AT_LIMIT} let t: string = s; t += "x"; return t.length;`],
  ["join", `${AT_LIMIT} return [s, "x"].join("").length;`],
  ["four operands", `${AT_LIMIT} const a: string = s; const b: string = "x"; return (a + b + a + b).length;`],
];

describe.each(["gc", "standalone"] as const)("#7513 — native strings stop at the length limit (%s)", (target) => {
  for (const experimentalIR of [undefined, false] as const) {
    const pipeline = experimentalIR === false ? "legacy" : "default";
    const options = experimentalIR === false ? { experimentalIR } : {};
    it(`${pipeline}: a string of exactly the limit is built`, async () => {
      expect(await runMain(`${AT_LIMIT} return s.length;`, target, options)).toBe(LIMIT);
    });
    for (const [name, body] of PAST_LIMIT) {
      it(`${pipeline}: ${name} past the limit traps`, async () => {
        await expect(runMain(body, target, options)).rejects.toThrow(WebAssembly.RuntimeError);
      });
    }
  }
  it("--utf8-storage: + past the limit traps", async () => {
    await expect(runMain(PAST_LIMIT[0]![1], target, { utf8Storage: true })).rejects.toThrow(WebAssembly.RuntimeError);
  });
});

/** A module exporting `probe(a, b)` that calls the native-string helper `name` on its i32 arguments. */
async function helperProbe(name: string, arity: 1 | 2): Promise<(...args: number[]) => number> {
  await import("../src/codegen/expressions.js");
  const ctx = createCodegenContext(createEmptyModule(), {} as ts.TypeChecker, { target: "standalone" });
  ensureNativeStringHelpers(ctx);
  const helper = nativeStrHelperHandle(ctx, name);
  if (helper === undefined) throw new Error(`no ${name} helper`);
  const i32: ValType = { kind: "i32" };
  const typeIdx = ctx.mod.types.length;
  ctx.mod.types.push({ kind: "func", params: Array<ValType>(arity).fill(i32), results: [i32] });
  const functionIndex = ctx.mod.imports.filter((entry) => entry.desc.kind === "func").length + ctx.mod.functions.length;
  const body: Instr[] = [
    ...Array.from({ length: arity }, (_, index) => ({ op: "local.get", index }) as Instr),
    { op: "call", funcIdx: helper },
  ];
  ctx.mod.functions.push({ name: "probe", typeIdx, locals: [], body, exported: true });
  ctx.mod.exports.push({ name: "probe", desc: { kind: "func", index: functionIndex } });
  widenNonDefaultableTypes(ctx.mod);
  const { instance } = await WebAssembly.instantiate(emitBinary(ctx.mod));
  return instance.exports.probe as (...args: number[]) => number;
}

describe("#7513 — the length guard and the builder's capacity", () => {
  it("__str_check_length passes lengths up to the limit and traps past it, read unsigned", async () => {
    const check = await helperProbe("__str_check_length", 1);
    expect(check(0)).toBe(0);
    expect(check(LIMIT)).toBe(LIMIT);
    expect(() => check(LIMIT + 1)).toThrow(WebAssembly.RuntimeError);
    // A sum that wrapped past 2^31 reads as a negative i32.
    expect(() => check(-1)).toThrow(WebAssembly.RuntimeError);
  });

  it("__str_buf_next_cap clamps the doubled capacity to the limit and guards the requested length", async () => {
    const nextCap = await helperProbe("__str_buf_next_cap", 2);
    expect(nextCap(16, 100)).toBe(128);
    // Just under the limit: the doubling reaches it and stops (a signed doubling past 2^30 never ended).
    expect(nextCap(16, LIMIT - 1)).toBe(LIMIT);
    expect(nextCap(LIMIT / 2 + 5, LIMIT)).toBe(LIMIT);
    expect(nextCap(16, LIMIT)).toBe(LIMIT);
    expect(() => nextCap(16, LIMIT + 1)).toThrow(WebAssembly.RuntimeError);
  });
});
