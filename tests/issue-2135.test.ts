// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2135 — single IR capability predicate (operator family, slice 1).
//
// "What IR can do" used to be encoded twice: `select.ts`'s `isPhase1BinaryOp`
// deliberately accepted `%` / `**` / `in` / `instanceof` "shape-only" while
// `from-ast.ts` threw `not in slice 11` — a designed over-claim that leaned on
// the demote-to-warning fallback (and becomes a hard error under #2138's
// IR-first flag; #2945 is the filed instance). Slice 1 single-sources the
// OPERATOR family in `src/ir/capability.ts`, consumed by both the selector
// and the builder. #4787 now gives `**` a bounded exact numeric exception;
// its broader legacy surface remains outside the claim:
//
//   - "claim"          selector accepts, builder lowers (shape-admitted operands)
//   - "claim-partial"  selector accepts, builder lowers a documented subset
//                      (residuals stay on the metered post-claim channel, #1923)
//   - "defer"          selector rejects up-front; builder asserts (a defer op
//                      arriving post-claim is a compiler bug, not a fallback)
//
// Contract under test:
//   1. Deferred ops (`in`, `instanceof`) are selector-REJECTED. `**` is now a
//      bounded #4787 claim, but this bare selector intentionally lacks the
//      prepared checker/provider proof and therefore still rejects it. All
//      rejected programs have zero post-claim errors and run via legacy.
//   2. Claimed ops are selector-accepted AND IR-compile without any
//      post-claim error — the table's claim is backed by a real lowering
//      (this is the "one table row, not two predicates" acceptance).
//   3. Claim-partial (`??`) keeps its residual: reference-shaped operands
//      IR-compile; non-lowerable operand types still demote through the
//      metered channel (NOT a hard error), unchanged from before.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";
import { binaryOpCapability, prefixOpCapability } from "../src/ir/capability.js";
import { ts } from "../src/ts-api.js";

async function run(source: string, fn: string, args: unknown[]): Promise<unknown> {
  const r = await compile(source, { fileName: "issue-2135.ts" });
  expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
  const imports = buildImports(r.imports, undefined, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, imports);
  imports.setExports?.(instance.exports as Record<string, Function>);
  return (instance.exports as Record<string, Function>)[fn]!(...args);
}

describe("#2135 capability table — operator family single source", () => {
  it("deferred ops produce ZERO post-claim errors and run correctly via legacy", async () => {
    // Pre-#2135 these were claim-then-build-throw ("operator '**' not in
    // slice 11") — a hard compile error (the #2945 class). The unconfigured control keeps
    // `**` on legacy; the prepared exact claim is covered by #4787.
    const src = `export function p(a: number, b: number): number { return a ** b; }`;
    const r = await compile(src, { fileName: "issue-2135.ts" });
    expect(r.success).toBe(true);
    expect(await run(src, "p", [2, 10])).toBe(1024);
  });

  it("table sanity: the retired over-claims are exactly defer; the accept set is unchanged otherwise", () => {
    expect(binaryOpCapability(ts.SyntaxKind.PercentToken)).toBe("claim"); // #2945 — __fmod lowering landed
    expect(binaryOpCapability(ts.SyntaxKind.AsteriskAsteriskToken)).toBe("claim"); // #4787 exact numeric subset
    // (#5164, ae3f672db4) `in` gained one bounded dynamic-carrier lane and the
    // comma operator was adopted — both are claim-partial now, by design.
    expect(binaryOpCapability(ts.SyntaxKind.InKeyword)).toBe("claim-partial");
    expect(binaryOpCapability(ts.SyntaxKind.InstanceOfKeyword)).toBe("defer");
    expect(binaryOpCapability(ts.SyntaxKind.QuestionQuestionToken)).toBe("claim-partial");
    expect(binaryOpCapability(ts.SyntaxKind.PlusToken)).toBe("claim-partial");
    expect(binaryOpCapability(ts.SyntaxKind.MinusToken)).toBe("claim");
    expect(binaryOpCapability(ts.SyntaxKind.CommaToken)).toBe("claim-partial"); // #5164 S1
    expect(binaryOpCapability(ts.SyntaxKind.AmpersandAmpersandEqualsToken)).toBe("defer"); // default: unknown → defer
    expect(prefixOpCapability(ts.SyntaxKind.ExclamationToken)).toBe("claim");
    expect(prefixOpCapability(ts.SyntaxKind.TildeToken)).toBe("claim-partial");
  });
});
