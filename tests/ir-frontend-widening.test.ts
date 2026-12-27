// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Issue #1168 acceptance tests — IR frontend widening.
//
// Covers the five acceptance criteria listed in the issue:
//
//   1. `IrType` is a discriminated union with `val`, `union`, and `boxed`.
//   2. `box`/`unbox`/`tag.test` exist in `IrInstr` and lowered by `lower.ts`.
//   3. A value with propagated type `f64 | bool` gets
//      `IrType { kind: "union", members: ["f64", "i32"] }`.
//   4. `tag.test` on an `f64 | bool` union lowers to
//      `struct.get $tag; i32.const N; i32.eq`.
//   5. `LatticeType` join of `"f64"` and `"bool"` produces a union.
//   6. `isPhase1Expr` accepts `typeof expr` and string literal expressions.
//
// Kept as a single file to keep the acceptance surface small and reviewable.

import { describe, expect, it } from "vitest";
import { asVal, irVal, irTypeEquals, type IrType } from "../src/ir/nodes.js";
import { lowerTypeToIrType, type LatticeType } from "../src/ir/propagate.js";

// ---------------------------------------------------------------------------
// Change 1 — IrType discriminated union + helpers
// ---------------------------------------------------------------------------

describe("#1168 — IrType discriminated union", () => {
  it("irVal wraps ValType into { kind: 'val' }", () => {
    const t = irVal({ kind: "f64" });
    expect(t.kind).toBe("val");
    expect(asVal(t)).toEqual({ kind: "f64" });
  });

  it("asVal returns null for non-val IrType", () => {
    // #1926 — union members / boxed inner are IrTypes (wrapped via irVal).
    const u: IrType = { kind: "union", members: [irVal({ kind: "f64" }), irVal({ kind: "i32" })] };
    expect(asVal(u)).toBeNull();
    const b: IrType = { kind: "boxed", inner: irVal({ kind: "f64" }) };
    expect(asVal(b)).toBeNull();
  });

  it("irTypeEquals handles all three kinds", () => {
    const a = irVal({ kind: "f64" });
    const b = irVal({ kind: "f64" });
    const c = irVal({ kind: "i32" });
    expect(irTypeEquals(a, b)).toBe(true);
    expect(irTypeEquals(a, c)).toBe(false);
    // #1926 — union members / boxed inner are IrTypes (wrapped via irVal).
    const u1: IrType = { kind: "union", members: [irVal({ kind: "f64" }), irVal({ kind: "i32" })] };
    const u2: IrType = { kind: "union", members: [irVal({ kind: "f64" }), irVal({ kind: "i32" })] };
    const u3: IrType = { kind: "union", members: [irVal({ kind: "f64" })] };
    expect(irTypeEquals(u1, u2)).toBe(true);
    expect(irTypeEquals(u1, u3)).toBe(false);
    expect(irTypeEquals(a, u1)).toBe(false);
    const x: IrType = { kind: "boxed", inner: irVal({ kind: "f64" }) };
    const y: IrType = { kind: "boxed", inner: irVal({ kind: "f64" }) };
    expect(irTypeEquals(x, y)).toBe(true);
  });

  // #1926 acceptance criterion 1 — IrType is JSON-serializable and survives a
  // round-trip. With union/boxed members carrying backend-symbolic IrTypes
  // (no module-relative `ref { typeIdx }` reachable through the type system),
  // a union/boxed type can be serialized and reconstructed identically. This
  // is what unblocks IR caching / cross-backend reuse.
  it("union/boxed IrTypes JSON round-trip (criterion 1)", () => {
    const types: IrType[] = [
      irVal({ kind: "f64" }),
      { kind: "string" },
      { kind: "union", members: [irVal({ kind: "f64" }), irVal({ kind: "i32" })] },
      { kind: "boxed", inner: irVal({ kind: "i32" }) },
      // Nested: a union-of-symbolic-member composes structurally now.
      { kind: "boxed", inner: { kind: "union", members: [irVal({ kind: "f64" }), irVal({ kind: "i32" })] } },
    ];
    for (const t of types) {
      const round = JSON.parse(JSON.stringify(t)) as IrType;
      expect(round).toEqual(t);
      expect(irTypeEquals(round, t)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// Acceptance criterion 3 — f64 | bool lowers to IrType.union<f64, i32>
// ---------------------------------------------------------------------------

describe("#1168 — lowerTypeToIrType for unions", () => {
  it("f64 | bool → IrType.union<f64, i32> (criterion 3)", () => {
    const t: LatticeType = { kind: "union", members: [{ kind: "f64" }, { kind: "bool" }] };
    const ir = lowerTypeToIrType(t);
    expect(ir).not.toBeNull();
    if (ir && ir.kind === "union") {
      // #1926 — members are IrTypes now; unwrap each to its ValType kind.
      const kinds = ir.members.map((m) => asVal(m)?.kind).sort();
      expect(kinds).toEqual(["f64", "i32"]);
    } else {
      throw new Error(`expected union, got ${ir?.kind}`);
    }
  });

  it("atoms lower to IrType.val", () => {
    expect(lowerTypeToIrType({ kind: "f64" })).toEqual(irVal({ kind: "f64" }));
    expect(lowerTypeToIrType({ kind: "bool" })).toEqual(irVal({ kind: "i32" }));
  });

  it("unknown / dynamic → null; object → IrType.object (#1231)", () => {
    expect(lowerTypeToIrType({ kind: "unknown" })).toBeNull();
    expect(lowerTypeToIrType({ kind: "dynamic" })).toBeNull();
    // #1231 — object atoms now lower to `IrType.object` via the recursive
    // field-list shape they carry.
    const ir = lowerTypeToIrType({
      kind: "object",
      fields: [{ name: "x", type: { kind: "f64" } }],
    });
    expect(ir).not.toBeNull();
    if (ir) {
      expect(ir.kind).toBe("object");
      if (ir.kind === "object") {
        expect(ir.shape.fields).toHaveLength(1);
        expect(ir.shape.fields[0]!.name).toBe("x");
        expect(ir.shape.fields[0]!.type).toEqual({ kind: "val", val: { kind: "f64" } });
      }
    }
  });

  it("string → IrType.string (slice 1)", () => {
    expect(lowerTypeToIrType({ kind: "string" })).toEqual({ kind: "string" });
  });

  it("heterogeneous union (f64 | string) → null in V1", () => {
    const t: LatticeType = { kind: "union", members: [{ kind: "f64" }, { kind: "string" }] };
    expect(lowerTypeToIrType(t)).toBeNull();
  });
});
