// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4070 — a walk over the IR must not skip an instruction kind it does not know.
//
// The PRIMARY gate is at COMPILE time: `src/ir/core/instruction-fields.ts` (#8838) has one row per member of the
// `IrInstr` union, and a missing kind or field is a type error that names it. `directUses`, the nested-buffer walks,
// the verifier, the use counter of the lowering and `renameInstrOperands` all read that table (#8840).
//
// What IS assertable here is the RUNTIME arm: the lookup throws for a kind without a row. A walk decides which SSA
// values are live, which need a Wasm local and which ids to rewrite, so an empty answer would say "nothing to see"
// precisely when it cannot look. This test pins the throw.

import { describe, expect, it } from "vitest";

import { renameInstrOperands } from "../src/ir/passes/inline-small.js";
import type { IrInstr, IrValueId } from "../src/ir/nodes.js";

const v = (n: number): IrValueId => n as IrValueId;

describe("#4070 IrInstr exhaustiveness guards", () => {
  const rename = new Map<IrValueId, IrValueId>([[v(1), v(99)]]);

  it("positive control: a KNOWN instruction kind still renames its operands", () => {
    const binary = {
      kind: "binary",
      op: "f64.add",
      lhs: v(1),
      rhs: v(2),
      result: v(3),
      resultType: null,
    } as unknown as IrInstr;

    const out = renameInstrOperands(binary, rename) as unknown as {
      lhs: IrValueId;
      rhs: IrValueId;
      result: IrValueId;
    };

    // The renamed operand is redirected; the untouched one and the DEF are not
    // (this helper rewrites uses only — see its doc comment).
    expect(out.lhs).toBe(v(99));
    expect(out.rhs).toBe(v(2));
    expect(out.result).toBe(v(3));
  });

  it("an unrecognized instruction kind THROWS rather than passing through unchanged", () => {
    const bogus = { kind: "probe.not-in-union.4070", result: null, resultType: null } as unknown as IrInstr;

    expect(() => renameInstrOperands(bogus, rename)).toThrow(/no row for IR instruction kind/);
  });

  it("the throw names the offending kind, so the diagnostic is actionable", () => {
    const bogus = { kind: "probe.not-in-union.4070", result: null, resultType: null } as unknown as IrInstr;

    expect(() => renameInstrOperands(bogus, rename)).toThrow(/probe\.not-in-union\.4070/);
  });

  it("the empty-rename fast path still short-circuits before the table", () => {
    // `renameInstrOperands` returns early when there is nothing to rename.
    // That path predates this issue and must NOT start throwing on unknown
    // kinds — callers rely on it being a cheap no-op.
    const bogus = { kind: "probe.not-in-union.4070", result: null, resultType: null } as unknown as IrInstr;

    expect(renameInstrOperands(bogus, new Map())).toBe(bogus);
  });
});
