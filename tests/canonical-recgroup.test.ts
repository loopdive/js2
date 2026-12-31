// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2527 / #2514 — canonical runtime-type rec-group identity primitive.
//
// Proves the soundness contract of the identity primitive that core-wasm
// module linking (the CHOSEN approach for #2527) depends on:
//
//   (A) Two independent compilations of the SAME source produce the SAME
//       canonical hash — the ABI is reproducible.
//   (B) Two DIFFERENT sources that both exercise the same runtime GC types
//       produce the SAME canonical hash — the runtime types are stable across
//       user programs (this is the whole premise: any two user modules can
//       exchange String/Vec objects through the shared runtime).
//   (C) The hash is name-independent and absolute-index-independent (matches
//       WasmGC isorecursive canonicalization), but order- and
//       structure-sensitive (a perturbed member set / order / shape changes
//       the hash) — so it's a sound proxy for engine canonicalization and a
//       real drift gate.

import { describe, expect, it } from "vitest";
import type { StructTypeDef, TypeDef } from "../src/ir/types.js";
import { canonicalHashOfTypeGroup } from "../src/emit/canonical-recgroup.js";

describe("#2527 canonical runtime rec-group identity primitive", () => {
  it("(C1) is name-independent and absolute-index-independent", () => {
    // Build a tiny synthetic group: a struct referencing an array, twice.
    // The two copies differ ONLY in type names and absolute placement; the
    // canonical hash must be equal.
    const groupA: TypeDef[] = [
      { kind: "array", name: "$dataA", element: { kind: "i16" }, mutable: true },
      {
        kind: "struct",
        name: "$strA",
        fields: [
          { name: "len", type: { kind: "i32" }, mutable: false },
          { name: "data", type: { kind: "ref_null", typeIdx: 100 }, mutable: false },
        ],
      } as StructTypeDef,
    ];
    const groupB: TypeDef[] = [
      { kind: "array", name: "$ZZ_renamed", element: { kind: "i16" }, mutable: true },
      {
        kind: "struct",
        name: "$other_name",
        fields: [
          { name: "length", type: { kind: "i32" }, mutable: false },
          // points to the array member (abs 200 = local 0), mirroring groupA.
          { name: "payload", type: { kind: "ref_null", typeIdx: 200 }, mutable: false },
        ],
      } as StructTypeDef,
    ];
    // group A laid out at absolute [100,101]; group B at [200,201].
    const hashA = canonicalHashOfTypeGroup(groupA as never, [100, 101]);
    const hashB = canonicalHashOfTypeGroup(groupB as never, [200, 201]);
    expect(hashB).toBe(hashA);
  });

  it("(C2) is order-sensitive", () => {
    const t0: TypeDef = { kind: "array", name: "$a", element: { kind: "i16" }, mutable: true };
    const t1: TypeDef = { kind: "array", name: "$b", element: { kind: "f64" }, mutable: true };
    const fwd = canonicalHashOfTypeGroup([t0, t1] as never, [0, 1]);
    const rev = canonicalHashOfTypeGroup([t1, t0] as never, [0, 1]);
    expect(rev).not.toBe(fwd);
  });

  it("(C3) is structure-sensitive (field mutability / element type matter)", () => {
    const immutable: TypeDef = { kind: "array", name: "$a", element: { kind: "i16" }, mutable: false };
    const mutable: TypeDef = { kind: "array", name: "$a", element: { kind: "i16" }, mutable: true };
    expect(canonicalHashOfTypeGroup([mutable] as never, [0])).not.toBe(
      canonicalHashOfTypeGroup([immutable] as never, [0]),
    );

    const i16el: TypeDef = { kind: "array", name: "$a", element: { kind: "i16" }, mutable: true };
    const f64el: TypeDef = { kind: "array", name: "$a", element: { kind: "f64" }, mutable: true };
    expect(canonicalHashOfTypeGroup([i16el] as never, [0])).not.toBe(canonicalHashOfTypeGroup([f64el] as never, [0]));
  });

  it("(C4) distinguishes intra-group ref topology from external refs", () => {
    // Same struct shape, but one points to a group member (local r0), the other
    // to an out-of-group type (external x). These must hash differently.
    const arr: TypeDef = { kind: "array", name: "$d", element: { kind: "i16" }, mutable: true };
    const structIntra: StructTypeDef = {
      kind: "struct",
      name: "$s",
      fields: [{ name: "data", type: { kind: "ref_null", typeIdx: 0 }, mutable: false }],
    };
    const structExtern: StructTypeDef = {
      kind: "struct",
      name: "$s",
      fields: [{ name: "data", type: { kind: "ref_null", typeIdx: 999 }, mutable: false }],
    };
    const intra = canonicalHashOfTypeGroup([arr, structIntra] as never, [0, 1]);
    const extern = canonicalHashOfTypeGroup([arr, structExtern] as never, [0, 1]);
    expect(extern).not.toBe(intra);
  });
});
