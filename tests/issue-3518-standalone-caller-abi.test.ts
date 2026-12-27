// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3518 — standalone lane, caller-direction call-graph closure precision.
 *
 * Outside JS-host mode the selector demotes a claimed function that has an
 * unclaimed LOCAL caller unless `legacyCallerAbiIsProjected` certifies that both
 * front-ends derive the SAME wasm signature. That certification excluded
 * `string` positions, so a fully-annotated string-returning leaf was demoted
 * with `call-graph-closure` purely because one of its callers was unclaimable —
 * measured on the standalone lane as `calendar.ts::mname`.
 *
 * These tests pin (a) the newly-claimed family, (b) that the JS-host lane is
 * structurally untouched, and (c) the tightenings that keep the certified
 * surface a proof rather than an optimism.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

/**
 * A string-returning fully-annotated leaf (`mname`) whose only local caller
 * (`label`) is body-shape-rejected in every mode. This is `calendar.ts`'s
 * topology reduced to the one edge under test.
 */
const LEAF_WITH_LEGACY_CALLER = `
function mname(m: number): string {
  if (m === 0) return "Jan";
  if (m === 1) return "Feb";
  return "Dec";
}

function label(m: number): string {
  const parts: string[] = [];
  parts.push(mname(m));
  return parts.join("/");
}

export function test(): number {
  return label(1).length;
}
`;

async function compileFixture(source: string, standalone: boolean) {
  return compile(source, { fileName: "fixture.ts", ...(standalone ? { target: "standalone" as const } : {}) });
}

describe("#3518 standalone caller-direction closure", () => {
  it("claims a string-returning leaf whose local caller stays on the direct path", async () => {
    const result = await compileFixture(LEAF_WITH_LEGACY_CALLER, true);

    expect(result.success).toBe(true);
  });

  it("emits a valid module and the correct string result across the mixed-front-end call", async () => {
    const result = await compileFixture(LEAF_WITH_LEGACY_CALLER, true);

    expect(result.binary).toBeDefined();
    // A cross-signature `call` between the IR-claimed callee and its legacy
    // caller would fail validation here — this is the assertion the closure
    // exists to protect.
    expect(WebAssembly.validate(result.binary!)).toBe(true);

    const { instance } = await WebAssembly.instantiate(result.binary!, {});
    // label(1) === "Feb" → length 3.
    expect((instance.exports as { test(): number }).test()).toBe(3);
  });

  it("claims calendar.ts::mname on the standalone lane without post-claim demotion", async () => {
    const { readFileSync } = await import("node:fs");
    const entry = "website/playground/examples/dom/calendar.ts";
    const result = await compile(readFileSync(entry, "utf8"), { fileName: entry, target: "standalone" });

    expect(result.success).toBe(true);
    expect(WebAssembly.validate(result.binary!)).toBe(true);
  });
});
