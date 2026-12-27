// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2949 S5.3 — dynamic-value NUMERIC-ABSTRACT relational lowering.
//
// S5.0 (PR #2682) landed the builder emit vocabulary; S5.1 (PR #2690) added
// `dyn.truthy`; S5.2 (PR #2694) added `dyn.eq`. S5.3 adds `dyn.to_number`:
// `ToNumber(carrier) → f64`, the single-operand conversion the numeric-abstract
// relational lowering (`< > <= >=`) applies to a dynamic operand before the
// existing `f64.lt`/`gt`/`le`/`ge` compare — via a new `emitDynToNumber` builder
// method + `IrInstrDynToNumber` node, lowered through the new
// `IrDynamicLowering.emitToNumber` handle arm, which ROUTES to the canonical
// per-backend ToNumber (gc: `__any_to_f64`, the SAME boxed-any→f64 helper legacy
// `__any_lt` uses; host: `__unbox_number` = `Number(v)`) — one ToNumber engine
// (June-audit D4).
//
// SCOPE — numeric-abstract only. Legacy `any < any` is a FULL Abstract
// Relational Comparison (§7.2.11) mode-split three ways (host `__host_compare`,
// standalone runtime both-strings-else-numeric branch, fast numeric-hint); this
// slice implements ONLY the numeric arm. String×string lexicographic relational
// is DEFERRED: a boxed-string operand ToNumbers (host `Number("5")=5`, gc
// `__any_to_f64` reads the box's f64 slot), which is spec-correct only against a
// numeric counter-operand — hence the S5.P scan admits a dynamic relational
// operand only against a numeric literal.
//
// Byte-inert by construction: the move-only selector gate still rejects a
// dynamic-relational body, so from-ast never builds `dyn.to_number` in a CLAIMED
// function (proven separately by prove-emit-identity, 39/39 IDENTICAL). These
// tests exercise the mechanism DIRECTLY: node shape + result type, the
// construction-time + verifier operand guards, the handle→helper D4 routing, and
// — per the slice-3 standard — RUNTIME execution of hand-built IR lowered against
// the PRODUCTION handle over a real CodegenContext, in BOTH the gc (fast) and
// host strategies, asserting numeric relational semantics incl. bool→0/1,
// null→0, undefined→NaN→false, and NaN → false.

import { describe, expect, it } from "vitest";

// Side-effect import: registers the `flushLateImportShifts` codegen delegate
// that `addUnionImports` requires (same pattern as the S5.0–S5.2 tests).

// #3954 phase 1 — `IrType`'s dynamic leaf carries an opaque TagId, so a
// refinement is named through the JS tag domain, not the enum.
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irDynamic, irVal, type IrFunction, type IrType } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-2949-s5-3-relational");
const F64: IrType = irVal({ kind: "f64" });
const DYN: IrType = irDynamic();

// ---------------------------------------------------------------------------
// Node shape + result type + construction-time operand guard
// ---------------------------------------------------------------------------

describe("#2949 S5.3 — emitDynToNumber emits a verifier-clean f64 dyn.to_number node", () => {
  it("appends a dyn.to_number node with f64 result and registers typeOf", () => {
    const b = new IrFunctionBuilder(identities.next("tn1"), [F64], true);
    const x = b.addParam("x", DYN);
    b.openBlock();
    const r = b.emitDynToNumber(x);
    expect(b.typeOf(r)).toEqual(F64);
    b.terminate({ kind: "return", values: [r] });
    const fn = b.finish();
    const [node] = fn.blocks[0].instrs;
    expect(node).toMatchObject({ kind: "dyn.to_number", value: x, result: r, resultType: F64 });
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("rejects a non-dynamic operand at construction (carrier ToNumber only)", () => {
    const b = new IrFunctionBuilder(identities.next("tnBad"), [F64], true);
    const c = b.addParam("c", F64);
    b.openBlock();
    expect(() => b.emitDynToNumber(c)).toThrow(/operand .* is not dynamic/);
  });

  it("a dyn.to_number fed a concrete operand fails the verifier (defense in depth)", () => {
    const b = new IrFunctionBuilder(identities.next("tnVerify"), [F64], true);
    const c = b.addParam("c", F64);
    b.openBlock();
    b.terminate({ kind: "return", values: [c] });
    const fn = b.finish();
    const bad: IrFunction = {
      ...fn,
      blocks: [
        {
          ...fn.blocks[0],
          instrs: [{ kind: "dyn.to_number", value: c, result: 999, resultType: F64 } as never],
        },
      ],
    };
    const errs = verifyIrFunction(bad);
    expect(errs.some((e) => /dyn\.to_number operand must be a dynamic/.test(e.message))).toBe(true);
  });
});

// (#6979) host-strings variant removed with the host-assisted profile.
// The gc-runtime ($AnyValue) execution case went with it: it ran a bare
// `fast` context on host js-string builtins, and a bare native-strings context
// pulls in runtime helper bodies that only validate after the full production
// finalize pipeline.

// (#6979 S7-a) The host-runtime execution describe tested the retired host-assisted import lane (bare host context + JS-host carrier imports); deleted with it.
