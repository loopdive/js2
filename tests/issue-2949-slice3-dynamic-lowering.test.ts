// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2949 slice 3 — dynamic box/unbox/tag.test LOWERING.
//
// Slice 1 (PR #2486) put `{kind:"dynamic", tag?}` in the IrType lattice with
// verifier rules R1–R4 and staged "lands in slice 3" lowering errors; slice 2
// (PRs #2610/#2611) added the move-only producers. This slice makes the three
// dynamic ops REAL:
//
//   - `IrDynamicLowering` handle (backend/handles.ts), produced by the
//     PRODUCTION factory `makeDynamicLowering` (integration.ts) — gc strategy
//     (fast/standalone, `ref_null $AnyValue`, canonical `__any_box_*` /
//     `__any_unbox_*` family via `boxToAny` — never a second boxing engine)
//     and host strategy (externref, `__box_number` / `__typeof_*` imports).
//   - lower.ts arms that drive the handle.
//   - Verifier R6 hardening: a `dynamic` declared result accepts ONLY dynamic
//     values, so ref→dynamic returns must go through an explicit box (the
//     latent invalid-Wasm trap the slice-2 handoff flagged).
//
// Proof standard: same as the union V1 arms (direct-IR construction), but
// RAISED to full runtime execution — these tests hand-build IrFunctions,
// lower them against the PRODUCTION handle over a REAL CodegenContext
// (real `ensureAnyHelpers` registration, real `addUnionImports`), encode via
// the production emitter, and RUN the module in both strategies.
//
// V2 numeric-class contract (deliberate, documented in the issue notes):
// tag.test on EITHER number partition is the CLASS test ("is a number") in
// both strategies, because the host carrier cannot split the partitions
// (`typeof` has one "number"); the payload choice lives in the UNBOX tag.

import { describe, expect, it } from "vitest";

// Side-effect import: registers the `flushLateImportShifts` codegen delegate
// that `addUnionImports` requires (owned by expressions/late-imports.ts, which
// expressions.ts registers on module load — same pattern as issue-1588 tests).

// The `IrDynamicLowering` handle contract (backend/handles.ts, frozen #3029-S1)
// still speaks `JsTag` — #3954 W6, deliberately untouched. The IR NODES do not:
// since #3954 phase 3 (W4) `unbox`/`tag.test` carry a neutral `TagId`.
// #3954 phase 1 — `IrType`'s dynamic leaf carries an opaque TagId, so a
// refinement is named through the JS tag domain, not the enum.
import { JS_TAG_IDS } from "../src/ir/js-tag-domain.js";
import {
  asBlockId,
  asValueId,
  irDynamic,
  irVal,
  type IrFunction,
  type IrType,
  type IrValueId,
} from "../src/ir/nodes.js";
import { lowerIrFunctionToWasm, type IrLowerResolver } from "../src/ir/lower.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import type { FuncTypeDef, ValType } from "../src/ir/types.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const irIdentities = createTestIrFunctionIdentityFactory("issue-2949-slice3-dynamic-lowering");

function id(n: number): IrValueId {
  return asValueId(n);
}

const F64 = irVal({ kind: "f64" });
const DYN = irDynamic();

/** One-block function: params in, `instrs`, return `retVals` as `resultTypes`. */
function fn(
  name: string,
  params: { type: IrType; name: string }[],
  instrs: IrFunction["blocks"][number]["instrs"],
  retVals: IrValueId[],
  resultTypes: IrType[],
  valueCount: number,
): IrFunction {
  return {
    ...irIdentities.next(name),
    params: params.map((p, i) => ({ value: id(i), type: p.type, name: p.name })),
    resultTypes,
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs,
        terminator: { kind: "return", values: retVals },
      },
    ],
    exported: true,
    valueCount,
  };
}

// (#6979) host-strings variant removed with the host-assisted profile.
// The gc-runtime ($AnyValue) execution case went with it: it ran a bare
// `fast` context on host js-string builtins, and a bare native-strings context
// pulls in runtime helper bodies that only validate after the full production
// finalize pipeline.

// (#6979 S7-a) The host-runtime execution describe tested the retired host-assisted import lane (bare host context + JS-host carrier imports); deleted with it.

// ---------------------------------------------------------------------------
// Lowering contract — failure modes stay loud
// ---------------------------------------------------------------------------

describe("#2949 s3 — lowering failure modes", () => {
  function stubResolver(overrides: Partial<IrLowerResolver> = {}): IrLowerResolver {
    const interned: FuncTypeDef[] = [];
    return {
      resolveFunc: () => 0,
      resolveGlobal: () => 0,
      resolveType: () => 0,
      internFuncType: (t) => {
        interned.push(t);
        return interned.length - 1;
      },
      resolveDynamic: (): ValType => ({ kind: "externref" }),
      ...overrides,
    };
  }

  it("box-to-dynamic without resolveDynamicLowering fails loudly", () => {
    const f = fn(
      "boxIt",
      [{ type: F64, name: "n" }],
      [{ kind: "box", value: id(0), toType: DYN, result: id(1), resultType: DYN }],
      [id(1)],
      [DYN],
      2,
    );
    expect(() => lowerIrFunctionToWasm(f, stubResolver())).toThrow(/resolveDynamicLowering missing/);
  });

  it("a resolver whose resolveDynamicLowering returns null (no dynamic ops on this backend) fails loudly", () => {
    const f = fn(
      "boxIt",
      [{ type: F64, name: "n" }],
      [{ kind: "box", value: id(0), toType: DYN, result: id(1), resultType: DYN }],
      [id(1)],
      [DYN],
      2,
    );
    expect(() => lowerIrFunctionToWasm(f, stubResolver({ resolveDynamicLowering: () => null }))).toThrow(
      /resolveDynamicLowering missing\/null/,
    );
  });
});

// ---------------------------------------------------------------------------
// Verifier R6 hardening — dynamic results only accept dynamic values
// ---------------------------------------------------------------------------

describe("#2949 s3 — R6: un-boxed ref→dynamic returns are rejected", () => {
  it("a string value returned into a dynamic result FAILS verify (needs a box)", () => {
    const f = fn("leak", [{ type: { kind: "string" }, name: "s" }], [], [id(0)], [DYN], 1);
    const errors = verifyIrFunction(f);
    expect(errors.some((e) => /not assignable to declared result dynamic/.test(e.message))).toBe(true);
  });

  it("boxing the value first makes the same shape verify clean", () => {
    const f = fn(
      "boxed",
      [{ type: { kind: "string" }, name: "s" }],
      [{ kind: "box", value: id(0), toType: DYN, result: id(1), resultType: DYN }],
      [id(1)],
      [DYN],
      2,
    );
    expect(verifyIrFunction(f)).toEqual([]);
  });

  it("dynamic and tag-refined dynamic values still flow into a dynamic result", () => {
    const bare = fn("moveDyn", [{ type: DYN, name: "x" }], [], [id(0)], [DYN], 1);
    expect(verifyIrFunction(bare)).toEqual([]);
    const refined = fn("moveRefined", [{ type: irDynamic(JS_TAG_IDS.String), name: "x" }], [], [id(0)], [DYN], 1);
    expect(verifyIrFunction(refined)).toEqual([]);
  });

  it("scalar→dynamic returns stay rejected (pre-existing rule, unchanged)", () => {
    const f = fn("scalarLeak", [{ type: F64, name: "n" }], [], [id(0)], [DYN], 1);
    const errors = verifyIrFunction(f);
    expect(errors.length).toBeGreaterThan(0);
  });
});
