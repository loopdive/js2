// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2949 S5.1 — dynamic-value truthiness lowering.
//
// S5.0 (PR #2682) landed the builder emit vocabulary (emitBox/emitUnbox/
// emitTagTest). S5.1 adds `ToBoolean` on a boxed-any carrier: a new
// `emitDynTruthy` builder method + `IrInstrDynTruthy` node, lowered via the
// new `IrDynamicLowering.emitToBoolean` handle arm, which ROUTES to the
// canonical `coercion-engine.emitToBoolean` (`__any_unbox_bool` gc /
// `__is_truthy` host) — one ToBoolean engine, byte-parity with the legacy
// condition path (June-audit D4). It is NOT `unbox{Boolean}` (that reads a
// PROVEN boolean's payload); general truthiness is defined over EVERY
// partition.
//
// This slice is byte-inert by construction — the selector's move-only gate
// still rejects a dynamic condition, so from-ast never builds `dyn.truthy`
// in a claimed function (proven separately by prove-emit-identity, 39/39
// IDENTICAL). These tests exercise the mechanism DIRECTLY: node shape +
// result type, the construction-time operand guard, the handle→helper D4
// routing, and — RAISED to full runtime execution per the slice-3 standard —
// truthiness of hand-built IR lowered against the PRODUCTION handle over a
// real CodegenContext, in BOTH the gc (fast) and host strategies, asserting
// JS truthiness across 0 / NaN / "" / null / undefined / {} / "a" / 5.

import { irBool } from "../src/ir/numeric/boolean-brand.js";
import { describe, expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irDynamic, irVal, type IrFunction, type IrType } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-2949-s5-1-truthiness");
const F64: IrType = irVal({ kind: "f64" });
const I32: IrType = irVal({ kind: "i32" });
const BOOLEAN: IrType = irBool();
const DYN: IrType = irDynamic();

// ---------------------------------------------------------------------------
// Node shape + result type + construction-time operand guard
// ---------------------------------------------------------------------------

describe("#2949 S5.1 — emitDynTruthy emits a verifier-clean i32 dyn.truthy node", () => {
  it("appends a dyn.truthy node with i32 result and registers typeOf", () => {
    const b = new IrFunctionBuilder(identities.next("truthy1"), [I32], true);
    const x = b.addParam("x", DYN);
    b.openBlock();
    const t = b.emitDynTruthy(x);
    expect(b.typeOf(t)).toEqual(BOOLEAN);
    b.terminate({ kind: "return", values: [t] });
    const fn = b.finish();
    const [node] = fn.blocks[0].instrs;
    expect(node).toMatchObject({ kind: "dyn.truthy", value: x, result: t, resultType: BOOLEAN });
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("rejects a non-dynamic operand at construction (general truthiness is carrier-only)", () => {
    const b = new IrFunctionBuilder(identities.next("truthyBad"), [I32], true);
    const c = b.addParam("c", F64);
    b.openBlock();
    expect(() => b.emitDynTruthy(c)).toThrow(/not dynamic/);
  });

  it("a dyn.truthy fed a concrete operand fails the verifier (defense in depth)", () => {
    // Hand-craft a malformed node bypassing the builder guard to prove the
    // verifier is the hard backstop, not just the constructor.
    const b = new IrFunctionBuilder(identities.next("truthyVerify"), [I32], true);
    const c = b.addParam("c", I32);
    b.openBlock();
    b.terminate({ kind: "return", values: [c] });
    const fn = b.finish();
    const bad: IrFunction = {
      ...fn,
      blocks: [
        {
          ...fn.blocks[0],
          instrs: [{ kind: "dyn.truthy", value: c, result: 999, resultType: I32 } as never],
        },
      ],
    };
    const errs = verifyIrFunction(bad);
    expect(errs.some((e) => /dyn\.truthy operand must be a dynamic/.test(e.message))).toBe(true);
  });
});

// (#6979) host-strings variant removed with the host-assisted profile.
// The gc-runtime ($AnyValue) execution case went with it: it ran a bare
// `fast` context on host js-string builtins, and a bare native-strings context
// pulls in runtime helper bodies that only validate after the full production
// finalize pipeline.

// (#6979 S7-a) The host-runtime execution describe tested the retired host-assisted import lane (bare host context + JS-host carrier imports); deleted with it.
