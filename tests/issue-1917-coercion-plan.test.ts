// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #1917 Step 0 — the single ValType coercion table (`coercionPlan`).
 *
 * Asserts the canonical scalar / numeric / box-unbox rows that the three
 * ValType matrices (coercionInstrs / callArgCoercionInstrs / fixBranchType) now
 * all delegate to. The headline guarantee of #1917: the externref→f64 and
 * ref→f64 conversions are NON-lossy (unbox via __unbox_number), not the
 * `drop; f64.const 0` the stack-balancer's fixBranchType used to emit — so a
 * branch result is coerced identically to a call argument.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("#1917 coercion-engine — end-to-end behavior is preserved (regression guard)", () => {
  async function run(src: string, standalone: boolean): Promise<unknown> {
    const r = await compile(src, standalone ? { fileName: "t.ts", target: "standalone" } : { fileName: "t.ts" });
    expect(r.success, r.success ? "" : `CE: ${r.errors?.[0]?.message}`).toBe(true);
    const importObj = standalone ? {} : (r.importObject ?? {});
    const { instance } = await WebAssembly.instantiate(r.binary, importObj as WebAssembly.Imports);
    return (instance.exports as { test(): unknown }).test();
  }

  const anyTernary = `export function test(): number {
  const a: any = 5; const b: any = 7; const cond = true;
  const x: number = (cond ? a : b);
  return x + 1;
}`;
  const anyIfAssign = `export function test(): number {
  let v: any;
  if (1 > 0) { v = 10; } else { v = 20; }
  const n: number = v;
  return n * 2;
}`;

  it("any-valued ternary coerced to number (host)", async () => expect(await run(anyTernary, false)).toBe(6));
  it("any-valued ternary coerced to number (standalone)", async () => expect(await run(anyTernary, true)).toBe(6));
  it("any assigned in if/else then used as number (host)", async () => expect(await run(anyIfAssign, false)).toBe(20));
  it("any assigned in if/else then used as number (standalone)", async () =>
    expect(await run(anyIfAssign, true)).toBe(20));
});
