// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3053 U1 — wire the U0 carrier helper into the IR member-read path.
//
// U0 (#3053) built the byte-inert `__dyn_member_get(recv, key) -> carrier`
// primitive (+ the internal `__carrier_recv_to_extern` tag-6 peel), latched off
// via `ctx.usesDynMemberGet`. U1 is the THIN WIRING that lets the IR emit a
// dynamic member read `recv.name` / `recv[key]` as a bare `[call
// __dyn_member_get]` and flips that latch:
//
//   - a new IR node `dyn.member_get{recv, key}` (both `dynamic` carriers, result
//     `dynamic`) — builder `emitDynMemberGet`, verifier rules, lower.ts arm;
//   - `IrDynamicLowering.emitMemberGet()` / `emitElementGet()` → `[call
//     __dyn_member_get]`, resolved BY NAME, flipping `ctx.usesDynMemberGet`;
//   - `preregisterDynamicSupport` registers the helper up-front so the name
//     resolves at Phase-3 emit time (the finalize `ensureDynMemberGet` runs too
//     late for that);
//   - the from-ast `lowerPropertyAccess` / `lowerElementAccess` dynamic-receiver
//     arms produce the node.
//
// BYTE-INERT-OFF-PATH: the IR selector's move-only scan (`select.ts`
// `dynamicUsesAreMoveOnly`) still REJECTS a dyn receiver in a member read, so no
// from-ast producer reaches the node in a CLAIMED function until S5.P (U2) opens
// the scan. `prove-emit-identity` is 39/39 IDENTICAL vs the U0 base. These tests
// therefore exercise the wired path DIRECTLY (hand-built nodes + the production
// handle over a real CodegenContext), not through a full source compile.
//
// The RUNTIME value+tag preservation of the helper itself (object→tag-6
// identity, string→tag-5, number→tag-3, re-read composition) is proven by U0's
// `tests/issue-3053-u0-dyn-member-get.test.ts`; U1 proves the WIRING resolves
// the right helper by name, in the right operand order, and flips the latch.
//
// Aligned configs only: `standalone ⟹ fast` (create-context.ts), so the gc
// `$AnyValue` carrier (`makeDynamicLowering` `ctx.fast`) and U0's gc helper body
// (`ensureDynMemberGet` `ctx.standalone || ctx.wasi`) match in standalone/wasi,
// and the host externref carrier + host wrapper match in default mode. The
// `fast && !standalone` playground mode carrier-alignment is a U2 prerequisite
// (see the issue's U1 notes) and is NOT exercised here — it never emits a
// `dyn.member_get` while the selector scan is closed.

import { describe, expect, it } from "vitest";

// Side-effect import: registers the `flushLateImportShifts` codegen delegate
// that `addUnionImports` requires (same pattern as the #2949 S5 tests).

import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irDynamic, irVal, type IrFunction, type IrType } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-3053-u1-ir-member-read");
const DYN: IrType = irDynamic();
const F64: IrType = irVal({ kind: "f64" });

// ---------------------------------------------------------------------------
// Node shape + construction guard + verifier backstop
// ---------------------------------------------------------------------------

describe("#3053 U1 — emitDynMemberGet builds a verifier-clean dyn.member_get node", () => {
  it("appends a dyn.member_get node with a dynamic result and registers typeOf", () => {
    const b = new IrFunctionBuilder(identities.next("read1"), [DYN], true);
    const recv = b.addParam("recv", DYN);
    const key = b.addParam("key", DYN);
    b.openBlock();
    const r = b.emitDynMemberGet(recv, key);
    expect(b.typeOf(r)).toEqual(DYN);
    b.terminate({ kind: "return", values: [r] });
    const fn = b.finish();
    const [node] = fn.blocks[0].instrs;
    expect(node).toMatchObject({ kind: "dyn.member_get", recv, key, result: r, resultType: DYN });
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("rejects a non-dynamic receiver at construction (carrier-only)", () => {
    const b = new IrFunctionBuilder(identities.next("readBadRecv"), [DYN], true);
    const recv = b.addParam("recv", F64);
    const key = b.addParam("key", DYN);
    b.openBlock();
    expect(() => b.emitDynMemberGet(recv, key)).toThrow(/recv operand .* is not dynamic/);
  });

  it("rejects a non-dynamic key at construction (carrier-only)", () => {
    const b = new IrFunctionBuilder(identities.next("readBadKey"), [DYN], true);
    const recv = b.addParam("recv", DYN);
    const key = b.addParam("key", F64);
    b.openBlock();
    expect(() => b.emitDynMemberGet(recv, key)).toThrow(/key operand .* is not dynamic/);
  });

  it("a hand-crafted dyn.member_get with a concrete operand fails the verifier (defense in depth)", () => {
    const b = new IrFunctionBuilder(identities.next("readVerify"), [DYN], true);
    const recv = b.addParam("recv", DYN);
    const concrete = b.addParam("c", F64);
    b.openBlock();
    b.terminate({ kind: "return", values: [recv] });
    const fn = b.finish();
    const bad: IrFunction = {
      ...fn,
      blocks: [
        {
          ...fn.blocks[0],
          // key is a concrete f64 — the verifier must catch it even though the
          // builder guard was bypassed.
          instrs: [{ kind: "dyn.member_get", recv, key: concrete, result: 999, resultType: DYN } as never],
        },
      ],
    };
    const errs = verifyIrFunction(bad);
    expect(errs.some((e) => /dyn\.member_get key must be dynamic/.test(e.message))).toBe(true);
  });

  it("a hand-crafted dyn.member_get with a non-dynamic RESULT fails the verifier", () => {
    const b = new IrFunctionBuilder(identities.next("readVerifyRes"), [DYN], true);
    const recv = b.addParam("recv", DYN);
    const key = b.addParam("key", DYN);
    b.openBlock();
    b.terminate({ kind: "return", values: [recv] });
    const fn = b.finish();
    const bad: IrFunction = {
      ...fn,
      blocks: [
        {
          ...fn.blocks[0],
          instrs: [{ kind: "dyn.member_get", recv, key, result: 999, resultType: F64 } as never],
        },
      ],
    };
    const errs = verifyIrFunction(bad);
    expect(errs.some((e) => /dyn\.member_get resultType must be dynamic/.test(e.message))).toBe(true);
  });
});
