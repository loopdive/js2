// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3025 W1 — Tier-1 `with` over a closed-struct-TYPED target.
//
// #1387 implemented the static (Tier-1) `with` path for object *literals*, and
// #2663 added the Tier-2 dynamic path (runtime HasBinding + Get) for everything
// else. But the Tier-2 path cannot see a WasmGC struct's fields — a struct
// wrapped `extern.convert_any` is opaque to host `in`/get reflection — so the
// overwhelmingly common `var o = { … }; with (o) { … }` pattern resolved every
// own-field read to a bare global → `ReferenceError: p1 is not defined`.
//
// W1 extends Tier-1 to a bare-identifier target whose static type resolves to a
// closed struct: it is compiled into a struct-typed local and bare-identifier
// reads/writes route to direct struct get/set. Conservative gates fall through to
// Tier-2 (never a compile error) for anything the static scope cannot model
// soundly: @@unscopables, dynamic element writes, `delete name`, inherited
// Object.prototype members, or non-single-object (`any`/union) types.
import { wrapCompiledExports } from "../src/runtime.js";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.ts";

async function runWasm(src: string): Promise<any> {
  const r = await compile(src, { fileName: "test.ts" });
  if (!r.success) throw new Error("Compile: " + r.errors.map((e) => `L${e.line}: ${e.message}`).join("; "));
  const { instance } = await WebAssembly.instantiate(r.binary, r.importObject);
  return (wrapCompiledExports(r, instance) as any).test();
}

describe("#3025 — with over a closed-struct-typed variable (Tier-1)", () => {
  it("routes a write to struct.set on the target object", async () => {
    expect(
      await runWasm(`export function test(): number {
        const o = { p1: 7, p2: 8 };
        with (o) { p1 = 100; }
        return o.p1 + o.p2;
      }`),
    ).toBe(108);
  });
});
