// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2949 S5.0 — builder-level box/unbox/tag.test emit plumbing.
//
// Slice 1 (PR #2486) put `{kind:"dynamic", tag?}` in the IrType lattice with
// verifier rules R1–R6; slices 2/3 added the move-only producers and the
// node-level LOWERING (lower.ts box/unbox/tag.test → `resolveDynamicLowering`
// → `IrDynamicLowering`, backed by `$AnyValue` / `__any_box_*` on WasmGC and
// the `__box_number` / classifier import family on host). What was MISSING
// (the work of S5.0) is the BUILDER vocabulary the S5.1–S5.P dynamic-use-in-
// body producers construct the nodes with: `emitBox` / `emitUnbox` /
// `emitTagTest` on `IrFunctionBuilder`.
//
// This slice is byte-inert by construction — no producer calls the new
// methods yet, so no compiled function's Wasm changes (proven separately by
// prove-emit-identity, 39/39 IDENTICAL). These tests exercise the builder
// methods DIRECTLY: they assert the emitted node shape + result IrType (the
// `jsTagUnboxKind` payload mapping), that the built functions are verifier-
// clean, and — RAISED to full runtime execution, per the slice-3 standard —
// that a `box → tag.test → unbox` round-trip lowered against the PRODUCTION
// handle over a real CodegenContext actually round-trips the value and
// classifies the tag, in BOTH the gc (fast/standalone) and host strategies.

import { irBool } from "../src/ir/numeric/boolean-brand.js";
import { describe, expect, it } from "vitest";

// Side-effect import: registers the `flushLateImportShifts` codegen delegate
// that `addUnionImports` requires (owned by expressions/late-imports.ts, which
// expressions.ts registers on module load — same pattern as the slice-3 test).

// #3954 phase 1 — `IrType`'s dynamic leaf carries an opaque TagId, so a
// refinement is named through the JS tag domain, not the enum.
import { JS_TAG_DOMAIN, JS_TAG_IDS } from "../src/ir/js-tag-domain.js";
import type { TagId } from "../src/ir/tag-domain.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irDynamic, irVal, type IrType } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-2949-s5-0-emit-plumbing");
const F64: IrType = irVal({ kind: "f64" });
const I32: IrType = irVal({ kind: "i32" });
const BOOLEAN: IrType = irBool();
const DYN: IrType = irDynamic();

// ---------------------------------------------------------------------------
// Node shape + result type — the emitted nodes and their result IrTypes
// ---------------------------------------------------------------------------

describe("#2949 S5.0 — builder emits verifier-clean box/unbox/tag.test nodes", () => {
  it("emitBox appends a box node with resultType == toType and registers typeOf", () => {
    const b = new IrFunctionBuilder(identities.next("box1"), [DYN], true);
    const x = b.addParam("x", F64);
    b.openBlock();
    const d = b.emitBox(x, DYN);
    expect(b.typeOf(d)).toEqual(DYN);
    b.terminate({ kind: "return", values: [d] });
    const fn = b.finish();
    const [node] = fn.blocks[0].instrs;
    expect(node).toMatchObject({ kind: "box", value: x, toType: DYN, result: d, resultType: DYN });
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("emitBox carries a refinement onto the box target (irDynamic(tag))", () => {
    const b = new IrFunctionBuilder(identities.next("boxRefined"), [DYN], true);
    const x = b.addParam("x", I32);
    b.openBlock();
    const refined = irDynamic(JS_TAG_IDS.Boolean);
    const d = b.emitBox(x, refined);
    expect(b.typeOf(d)).toEqual(refined);
    b.terminate({ kind: "return", values: [d] });
    expect(verifyIrFunction(b.finish())).toEqual([]);
  });

  it("emitUnbox result IrType follows the DOMAIN's carrier kinds (i32 / f64 / ref→externref)", () => {
    // NumberF64 → f64, NumberI32 / Boolean → i32, String/Object/Function → externref.
    // #3954 W5 — the builder takes a neutral `TagId` and asks its `TagDomain`;
    // the JS producer names its partitions via `JS_TAG_IDS`.
    const cases: Array<[TagId, IrType]> = [
      [JS_TAG_IDS.NumberF64, F64],
      [JS_TAG_IDS.NumberI32, I32],
      [JS_TAG_IDS.Boolean, I32],
      [JS_TAG_IDS.String, irVal({ kind: "externref" })],
      [JS_TAG_IDS.Object, irVal({ kind: "externref" })],
      [JS_TAG_IDS.Function, irVal({ kind: "externref" })],
    ];
    for (const [tag, expected] of cases) {
      const name = `unbox_${JS_TAG_DOMAIN.nameOf(tag)}`;
      const b = new IrFunctionBuilder(identities.next(name), [expected], true);
      const x = b.addParam("x", F64);
      b.openBlock();
      const d = b.emitBox(x, DYN);
      const u = b.emitUnbox(d, tag);
      expect(b.typeOf(u)).toEqual(expected);
      b.terminate({ kind: "return", values: [u] });
      const node = b.finish().blocks[0].instrs[1];
      expect(node).toMatchObject({ kind: "unbox", value: d, tagId: tag, resultType: expected });
    }
  });

  it("emitTagTest always yields an i32 node for ANY partition (incl. singletons)", () => {
    for (const tag of [
      JS_TAG_IDS.NumberF64,
      JS_TAG_IDS.String,
      JS_TAG_IDS.Object,
      JS_TAG_IDS.Null,
      JS_TAG_IDS.Undefined,
    ]) {
      const name = `tagtest_${JS_TAG_DOMAIN.nameOf(tag)}`;
      const b = new IrFunctionBuilder(identities.next(name), [I32], true);
      const x = b.addParam("x", F64);
      b.openBlock();
      const d = b.emitBox(x, DYN);
      const t = b.emitTagTest(d, tag);
      expect(b.typeOf(t)).toEqual(BOOLEAN);
      b.terminate({ kind: "return", values: [t] });
      const node = b.finish().blocks[0].instrs[1];
      expect(node).toMatchObject({ kind: "tag.test", value: d, tagId: tag, resultType: BOOLEAN });
    }
  });

  it("emitBox rejects a re-box of an already-dynamic operand (verifier R1, at construction)", () => {
    const b = new IrFunctionBuilder(identities.next("rebox"), [DYN], true);
    const x = b.addParam("x", F64);
    b.openBlock();
    const d = b.emitBox(x, DYN);
    expect(() => b.emitBox(d, DYN)).toThrow(/already dynamic/);
  });

  it("emitUnbox rejects a payload-less singleton partition (verifier R2, at construction)", () => {
    const b = new IrFunctionBuilder(identities.next("unboxSingleton"), [I32], true);
    const x = b.addParam("x", F64);
    b.openBlock();
    const d = b.emitBox(x, DYN);
    expect(() => b.emitUnbox(d, JS_TAG_IDS.Null)).toThrow(/payload-less/);
    expect(() => b.emitUnbox(d, JS_TAG_IDS.Undefined)).toThrow(/payload-less/);
  });
});

// (#6979) host-strings variant removed with the host-assisted profile.
// The gc-runtime ($AnyValue) execution case went with it: it ran a bare
// `fast` context on host js-string builtins, and a bare native-strings context
// pulls in runtime helper bodies that only validate after the full production
// finalize pipeline.

// (#6979 S7-a) The host-runtime execution describe tested the retired host-assisted import lane (bare host context + JS-host carrier imports); deleted with it.
