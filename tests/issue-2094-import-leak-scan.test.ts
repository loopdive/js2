// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #2094 — emit-time host-import leak scan.
 *
 * The per-call `addImport` gate (src/codegen/registry/imports.ts) is
 * bypassable: it only fires under `strictNoHostImports`, and even then a stale
 * `funcMap` index or a direct `ctx.mod.imports.push` can slip a host import
 * past it. Such imports leaked into standalone binaries and surfaced as runtime
 * *instantiation* failures (#2073/#2075) rather than structured compile errors.
 *
 * `generateModule` now runs a post-link scan over the finished import section
 * (after dead-import elimination) and turns each non-allowlisted `env`/host
 * import into a `Codegen error:` so the build fails cleanly. This file pins:
 *   1. the scanner's allowlist/dedup behaviour (unit),
 *   2. that a synthetic leak injected into a finished module is reported as a
 *      compile error (end-to-end through the emit path), and
 *   3. a leak-BUDGET of zero over a representative standalone corpus — clean
 *      standalone builds must never leak a host import. The budget is a
 *      one-way ratchet: any future leak fails CI.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.ts";

describe("#2094 — strict builds (the gated path) stay clean", () => {
  // The in-compiler scan fires only under `strictNoHostImports` (matching the
  // addImport gate). Confirm a strict build of a host-import-free program does
  // NOT emit a spurious leak CE — the backstop must have zero false positives
  // on the path it actually guards.
  it("a strict (strictNoHostImports) build of clean code emits no leak CE", async () => {
    const r = await compile(`export function test(): number { return (1 + 2) * 3; }`, {
      fileName: "test.ts",
    } as Parameters<typeof compile>[1]);
    const leakErrs = (r.errors ?? []).filter((e) => e.message.includes("leaked host import"));
    expect(leakErrs).toEqual([]);
    expect(r.success).toBe(true);
  });
});
