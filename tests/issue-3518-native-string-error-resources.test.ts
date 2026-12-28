// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { createEmptyModule } from "../src/ir/types.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  reserveNativeStringLiteralResources,
  fillNativeStringLiteralResources,
  requireNativeStringLiteral,
} from "../src/backend/wasmgc/resources/native-string-literals.js";
import {
  nativeStringLiteralHash,
  planNativeStringLiteral,
  selectNativeStringLiteral,
} from "../src/runtime/wasmgc/values/string-literal-bodies.js";

const required = ["then", "Chaining cycle detected for promise", "TypeError"];
function reserve(values = required, utf8Storage = false) {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module);
  const strings = reserveNativeStringLiteralResources(tx, {
    key: "strings",
    utf8Storage,
    literals: values.map((value) => ({ value })),
  });
  return { module, tx, strings };
}

describe("native literal and TypeError resources (literal-only family)", () => {
  it("preserves UTF8 evidence, UTF16 overflow fallback and hash semantics", () => {
    const { strings } = reserve([], true);
    const selected = planNativeStringLiteral(strings.layout, true, "😀", "utf8-guaranteed");
    expect(selected.kind).toBe("global");
    if (selected.kind !== "global") throw new Error("expected global");
    expect(selected.key).toBe("u8:😀");
    expect(selected.init.slice(0, 2)).toEqual([
      { op: "i32.const", value: 2 },
      { op: "i32.const", value: 4 },
    ]);
    expect(planNativeStringLiteral(strings.layout, true, "€".repeat(4000), "utf8-guaranteed")).toMatchObject({
      key: selectNativeStringLiteral(false, false, "€".repeat(4000)).key,
    });
    expect(() => planNativeStringLiteral(strings.layout, true, "\ud800", "utf8-guaranteed")).toThrow(/surrogate/);
    // Independent BigInt arithmetic oracle avoids sharing the Math.imul implementation.
    let hash = 2166136261n;
    for (const unit of [116n, 104n, 101n, 110n]) hash = ((hash ^ unit) * 16777619n) & 0xffffffffn;
    expect(nativeStringLiteralHash("then")).toBe(Number(BigInt.asIntN(32, hash | 0x80000000n)));
  });

  it("rejects a text label on a foreign or fabricated literal pack", () => {
    const a = reserve(),
      b = reserve();
    expect(() => requireNativeStringLiteral(a.tx, b.strings, "then")).toThrow(/foreign/);
    expect(() => requireNativeStringLiteral(a.tx, { ...a.strings }, "then")).toThrow(/forged/);
    expect(() => requireNativeStringLiteral(a.tx, a.strings, "absent")).toThrow(/missing literal/);
  });

  it("rejects a stale layout", () => {
    const { tx, strings } = reserve();
    const type = strings.types[4]!.object;
    if (type.kind !== "struct") throw new Error("expected hash struct");
    type.fields[3]!.mutable = false;
    expect(() => tx.freezeReservations()).toThrow(/altered/);
  });

  it("rejects missing literal fill and altered completed initializer", () => {
    const a = reserve();
    a.tx.freezeReservations();
    expect(() => a.tx.seal()).toThrow(/missing global fill/);
    const b = reserve();
    b.tx.freezeReservations();
    fillNativeStringLiteralResources(b.tx, b.strings);
    const row = b.strings.literals[0]!;
    if (row.kind !== "global") throw new Error("expected global");
    row.global.object.init[0] = { op: "i32.const", value: 99 };
    expect(() => b.tx.seal()).toThrow(/altered/);
  });
});
