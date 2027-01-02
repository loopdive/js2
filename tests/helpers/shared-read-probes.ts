// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { finalIr } from "../../scripts/annotate-ir.mts";
import { functionContents } from "../../src/ir/analysis/function-contents.js";
import { irOrdinaryObjectCallableDeclaration } from "../../src/ir/runtime/ordinary-object-callables.js";
import { withForcedMisses } from "../../src/shared/contracts/forced-misses.js";
import { type Backend, buildNumberProgram } from "./number-programs.js";
import { expectedTexts, textProgram } from "./text-programs.js";

export function sharedReadProbeUses(
  ir: ReturnType<typeof finalIr>["ir"],
  name: string,
  feature: string,
  maxChecks = 1,
) {
  return ir.functions
    .filter((fn) => fn.name.startsWith(name))
    .flatMap((fn) => {
      const ops = functionContents(fn);
      const checks = ops
        .ofKind("call")
        .filter((c) => irOrdinaryObjectCallableDeclaration(c.target)?.feature === feature);
      expect(checks.length).toBeLessThanOrEqual(maxChecks);
      return checks.map((c) => {
        const miss =
          feature === "js.object.dense-element"
            ? ops.ofKind("intrinsic").find((op) => op.id === "js.extern.is_undefined" && op.args[0] === c.result)
            : ops.ofKind("unary").find((op) => op.op === "ref.is_null" && op.rand === c.result);
        // A presence test can become an early exit instead of an expression.
        const branches = [...ops.ofKind("if"), ...ops.ofKind("if.stmt")].filter(
          (branch) => branch.cond === miss?.result,
        );
        if (feature === "js.object.try-read-own-data") {
          expect(
            branches.some((branch) =>
              branch.then.some(
                (i) => i.kind === "call" && irOrdinaryObjectCallableDeclaration(i.target)?.feature === "js.object.has",
              ),
            ),
          ).toBe(true);
        }
        return branches.length;
      });
    });
}

/** Each function should share one miss test between the two consumers. */
export function testSharedProbe(
  backend: Backend,
  scan: string,
  cases: Record<string, string>,
  functions: readonly string[],
  feature: "js.object.dense-element" | "js.object.try-read-own-data",
) {
  const names = Object.keys(cases);
  const source = textProgram(scan, Object.values(cases));
  const expected = expectedTexts(source, names.length);
  it("uses a single guard for both operations unless forced to miss", () => {
    const compile = () => finalIr("input.js", source, backend).ir;
    const ordinary = compile();
    const forced = withForcedMisses({ every: 1, first: 0 }, compile);
    for (const name of functions) {
      expect(new Set(sharedReadProbeUses(ordinary, name, feature)), name).toEqual(new Set([2]));
      expect(sharedReadProbeUses(forced, name, feature), name).toEqual([]);
    }
  });
  const answers = buildNumberProgram(source, backend).then(({ value, run }) => [
    value,
    ...names.slice(1).map(() => run()),
  ]);
  it.each(names)("%s", async (name) => {
    const i = names.indexOf(name);
    expect((await answers)[i]).toBe(expected[i]);
  });
}
