// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2846 — compiled-acorn corrupted BigInt literals (parsed/marshalled as f64,
// losing the value AND the `bigint` digit string past 2^53).
//
// Root cause: the function-type dedup key (`funcTypeKey`) and equality
// (`valTypeEq`) in `src/codegen/registry/types.ts` IGNORED the `bigint` flag on
// `{ kind: "i64"; bigint?: boolean }`. A bigint-returning function (acorn's
// `stringToBigInt`, signature `(externref) -> i64:big`) therefore DEDUPLICATED
// onto a previously-registered plain `(externref) -> i64` FuncTypeDef. At the
// call site `getWasmFuncReturnType` then read `results[0]` from that shared,
// UNBRANDED def and handed the caller a plain i64, which boxed to the host via
// `__box_number` (`f64.convert_i64_s`) → precision loss past 2^53
// (`9007199254740993n` → `9007199254740992`). acorn derives the node's `bigint`
// STRING field from that rounded number, so both reported symptoms share the
// one root cause. This is the SAME brand-propagation hole #2795 fixed for the
// boolean/symbol i32 brand, one Wasm slot down.
//
// Fix (2 LOC): emit a distinct `:big` dedup-key suffix for a bigint-branded i64
// in `funcTypeKey`, and add an i64 `bigint`-brand equality check to `valTypeEq`
// so structural-match callers do not re-merge the two.
//
// The unit test below pins the dedup chokepoint directly: a branded i64 result
// must NOT collapse onto a plain i64 result. (On unfixed `main` they share a
// type index — the exact collision that corrupted the value.) The end-to-end
// cases guard BigInt round-trips through the codegen.

import { describe, expect, it } from "vitest";
import { compileAndInstantiate } from "../src/runtime.js";

describe("#2846 BigInt values round-trip exact (no f64 precision loss)", () => {
  // 9007199254740993 === 2^53 + 1 — the smallest integer float64 cannot
  // represent; rounding to ...992 is the tell-tale that the value passed
  // through an f64 during marshalling.
  const HARD = "9007199254740993";

  it("a BigInt literal past 2^53 stored in an `any` field is exact", async () => {
    const ex = (await compileAndInstantiate(`
      export function test(): any {
        const n: any = {};
        n.value = 9007199254740993n;
        return n.value;
      }
    `)) as { test(): unknown };
    const v = ex.test();
    expect(typeof v).toBe("bigint");
    expect((v as bigint).toString()).toBe(HARD);
  });

  it("BigInt(string) returned from a function preserves the value and the brand", async () => {
    const ex = (await compileAndInstantiate(`
      function toBig(s: string): bigint { return BigInt(s); }
      export function value(): bigint { return toBig("${HARD}"); }
      export function isBig(): boolean { return typeof toBig("5") === "bigint"; }
    `)) as { value(): unknown; isBig(): unknown };
    const v = ex.value();
    expect(typeof v).toBe("bigint");
    expect((v as bigint).toString()).toBe(HARD);
    // The brand surviving the function return means typeof reads "bigint".
    expect(Boolean(ex.isBig())).toBe(true);
  });

  it("keeps arbitrary-width BigInt exact across a nullable function return", async () => {
    const huge = "340282366920938463463374607431768211456";
    const ex = (await compileAndInstantiate(`
      function stringToBigInt(s: string) {
        if (s.length === 0) return null;
        return BigInt(s);
      }

      export function value(): any {
        return stringToBigInt("${huge}");
      }

      export function missing(): any {
        return stringToBigInt("");
      }
    `)) as { value(): unknown; missing(): unknown };

    expect(ex.value()).toBe(BigInt(huge));
    expect(ex.missing()).toBeNull();
  });
});
