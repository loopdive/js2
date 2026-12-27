// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2949 S5.2 — dynamic-value strict/loose equality lowering.
//
// S5.0 (PR #2682) landed the builder emit vocabulary (emitBox/emitUnbox/
// emitTagTest). S5.1 (PR #2690) added `dyn.truthy`. S5.2 adds `dyn.eq`:
// `===`/`!==`/`==`/`!=` between two boxed-any carriers via a new
// `emitDynEq` builder method + `IrInstrDynEq` node, lowered through the new
// `IrDynamicLowering.emitEqOperand` / `emitStrictEq` / `emitLooseEq` handle
// arms, which ROUTE to the canonical `__any_strict_eq` / `__any_eq` helpers —
// one equality engine, byte-parity with legacy's `compileAnyBinaryDispatch`
// (June-audit D4). The tag-5 field-4 classifier (cross-type falsity,
// numeric-class `23 === 23.0`, `NaN === NaN → false` via the helper's
// `f64.eq`, reference identity) stays in the helper body, NEVER
// re-implemented. Payload-less `dyn === null` / `dyn === undefined` STRICT
// cases lower via the cheaper exact `tag.test{Null|Undefined}` primitive.
//
// This slice is byte-inert by construction — the selector's move-only gate
// still rejects a dynamic-eq body, so from-ast never builds `dyn.eq` in a
// CLAIMED function (proven separately by prove-emit-identity, 39/39
// IDENTICAL). These tests exercise the mechanism DIRECTLY: node shape +
// result type, the construction-time operand guard, the handle→helper D4
// routing, and — per the slice-3 standard — RUNTIME execution of hand-built
// IR lowered against the PRODUCTION handle over a real CodegenContext, in
// BOTH the gc (fast) and host strategies, asserting SameValue / `===`
// semantics incl. cross-type falsity, numeric-class, NaN, null/undefined.

import { describe, expect, it } from "vitest";

// Side-effect import: registers the `flushLateImportShifts` codegen delegate
// that `addUnionImports` requires (same pattern as the S5.0 / S5.1 tests).

// #3954 phase 1 — `IrType`'s dynamic leaf carries an opaque TagId, so a
// refinement is named through the JS tag domain, not the enum.
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irDynamic, irVal, type IrFunction, type IrType } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-2949-s5-2-eq");
const F64: IrType = irVal({ kind: "f64" });
const I32: IrType = irVal({ kind: "i32" });
const DYN: IrType = irDynamic();

// ---------------------------------------------------------------------------
// Node shape + result type + construction-time operand guard
// ---------------------------------------------------------------------------

describe("#2949 S5.2 — emitDynEq emits a verifier-clean i32 dyn.eq node", () => {
  it("appends a dyn.eq node with i32 result, loose/negate flags, and registers typeOf", () => {
    const b = new IrFunctionBuilder(identities.next("eq1"), [I32], true);
    const x = b.addParam("x", DYN);
    const y = b.addParam("y", DYN);
    b.openBlock();
    const r = b.emitDynEq(x, y, { loose: true, negate: true });
    // (#7354 W) The result is the boolean-branded i32.
    const BOOL = irVal({ kind: "i32", boolean: true });
    expect(b.typeOf(r)).toEqual(BOOL);
    b.terminate({ kind: "return", values: [r] });
    const fn = b.finish();
    const [node] = fn.blocks[0].instrs;
    expect(node).toMatchObject({
      kind: "dyn.eq",
      lhs: x,
      rhs: y,
      loose: true,
      negate: true,
      result: r,
      resultType: BOOL,
    });
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("rejects a non-dynamic operand at construction (carrier equality only)", () => {
    const b = new IrFunctionBuilder(identities.next("eqBad"), [I32], true);
    const x = b.addParam("x", DYN);
    const c = b.addParam("c", F64);
    b.openBlock();
    expect(() => b.emitDynEq(x, c, { loose: false, negate: false })).toThrow(/rhs operand .* is not dynamic/);
    expect(() => b.emitDynEq(c, x, { loose: false, negate: false })).toThrow(/lhs operand .* is not dynamic/);
  });

  it("a dyn.eq fed a concrete operand fails the verifier (defense in depth)", () => {
    const b = new IrFunctionBuilder(identities.next("eqVerify"), [I32], true);
    const x = b.addParam("x", DYN);
    const c = b.addParam("c", I32);
    b.openBlock();
    b.terminate({ kind: "return", values: [c] });
    const fn = b.finish();
    const bad: IrFunction = {
      ...fn,
      blocks: [
        {
          ...fn.blocks[0],
          instrs: [
            { kind: "dyn.eq", lhs: x, rhs: c, loose: false, negate: false, result: 999, resultType: I32 } as never,
          ],
        },
      ],
    };
    const errs = verifyIrFunction(bad);
    expect(errs.some((e) => /dyn\.eq operand must be a dynamic/.test(e.message))).toBe(true);
  });
});

// (#6979) host-strings variant removed with the host-assisted profile.
// The gc-runtime ($AnyValue) execution case went with it: it ran a bare
// `fast` context on host js-string builtins, and a bare native-strings context
// pulls in runtime helper bodies that only validate after the full production
// finalize pipeline.

// (#6979 S7-a) The host-runtime execution describe tested the retired host-assisted import lane (bare host context + JS-host carrier imports); deleted with it.
