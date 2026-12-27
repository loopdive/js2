// #2570 — lazy/suspending async-generator runtime: `yield*` DELEGATION.
//
// The issue's repro: an eager generator runtime drains `yield* inner()` to
// completion BEFORE the consumer's first `.next()`, so side effects of the
// delegated iterator run at construction time — violating the spec's lazy,
// one-step-per-`next()` semantics (`log.length === 0` must hold right after
// `outer()`).
//
// This suite pins the DRIVEN lane fix: `yield* inner(...)` over an
// earlier-declared, itself-drivable top-level async generator now compiles to
// a lazy 4-state pump loop on the #2906 CFG resume machine (init → pump →
// chk → yield-out with a BACK-EDGE to pump), so ONE outer `next()` pumps the
// inner exactly ONE step. The inner's `next()`-promise is a native `$Promise`
// minted by its own `__async_gen_next_<stem>` driver, so a sync-settling inner
// yield advances in the same dispatch while a genuinely-pending one (inner
// `yield await P`) suspends the OUTER frame and resumes via the microtask
// drain — genuine two-level suspension, host-free.
//
// Out of scope (v1, correct-or-legacy): delegation over arbitrary iterables /
// hand-built async iterables (the observable GetIterator protocol), nested or
// forward-referenced inner producers, `.throw()`/`.return()`/sent-value
// forwarding into the delegate (driven gens do not support them yet — #2906
// 3d-iii). gc/host keeps the legacy path byte-identically.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#2570 — async-generator yield* delegation (lazy, suspending)", () => {
  it("guardrails: gc/host lane unchanged (legacy imports); forward-referenced inner stays legacy (#680 CE) — v1 bound", async () => {
    const src = `
      export async function* inner(): AsyncGenerator<number> { yield 1; }
      export async function* outer(): AsyncGenerator<number> { yield* inner(); }
    `;
    // gc: legacy __create_async_generator path with host imports — UNCHANGED.
    const gc = await compile(src, { fileName: "test.ts" });
    expect(gc.success).toBe(true);
    expect((gc.imports ?? []).length).toBeGreaterThan(0);
    // A forward-referenced inner (declared AFTER the outer) is not admitted —
    // its driver would not be registered when the outer's machine emits. The
    // outer keeps today's behavior (the #680 CE on host-free targets).
    const fwd = await compile(
      `
      export async function* outer(): AsyncGenerator<number> { yield* inner(); }
      export async function* inner(): AsyncGenerator<number> { yield 1; }
      `,
      { fileName: "test.ts", target: "wasi" },
    );
    expect(fwd.success).toBe(false);
  });
});

describe("#2570 async-generator yield* delegation (lazy, suspending)", () => {
  itAnswersAsNode([
    [
      "THE issue repro: nothing runs before the first next(); side effects interleave one step per next()",
      `let log: number[] = [];
export async function* inner(): AsyncGenerator<number> {
  log.push(1);
  yield 10;
  log.push(2);
  yield 20;
  log.push(3);
}
export async function* outer(): AsyncGenerator<number> {
  yield* inner();
}
export function logLen(): number { return log.length; }`,
      { outer: [], logLen: [] },
    ],
    [
      "GENUINE two-level suspension: a pending inner awaited yield suspends the OUTER frame; the drain resumes both",
      `export async function* inner(): AsyncGenerator<number> {
  yield await Promise.resolve(1).then((v: number) => v + 10);
  yield await Promise.resolve(2).then((v: number) => v + 10);
}
export async function* outer(): AsyncGenerator<number> {
  yield* inner();
}`,
      { outer: [] },
    ],
    [
      "composes: plain yields around TWO delegate segments, inner params/args",
      `export async function* inner(base: number): AsyncGenerator<number> {
  yield base;
  yield base + 1;
}
export async function* outer(): AsyncGenerator<number> {
  yield 1;
  yield* inner(100);
  yield 2;
  yield* inner(200);
  yield 3;
}`,
      { outer: [] },
    ],
    [
      "rejection propagates: a rejected inner next() REJECTS the outer's current next()-promise",
      `export async function* inner(): AsyncGenerator<number> {
  yield await Promise.reject(99);
}
export async function* outer(): AsyncGenerator<number> {
  yield* inner();
}`,
      { outer: [] },
    ],
  ]);
});
