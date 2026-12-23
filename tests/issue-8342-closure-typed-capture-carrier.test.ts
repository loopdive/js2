// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8342 — a closure-typed capture on the Prepared standalone path. A function value held in a local is a
// `closure<S>`, and an inner closure that reads the local captures it in a field of that type. The field's native
// carrier is the source wrapper root, the type of every closure value, so the planner registers the signature and
// reports no gap, and the program runs.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IrType } from "../src/ir/core/types.js";
import { preparedIrTypeKey } from "../src/ir/program/abi-signatures.js";
import { planNativeSourceClosureRequirements } from "../src/ir/program/native-source-closure-requirements.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { MODULE_INIT_CHUNK_MAX_ENTRIES, planModuleInitChunks } from "../src/shared/module-init-chunk-plan.js";
import { ts } from "../src/ts-api.js";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";
import { requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";

afterEach(() => vi.restoreAllMocks());

/** A closure pulls in the native realm, whose emission takes tens of seconds on a loaded box. */
const SLOW = 240_000;

describe("#8342 — a closure-typed capture is carried by the source wrapper root", () => {
  it("plans the capture of a closure-typed local as a registered signature, without a gap", () => {
    const program = requireProgram(
      prepareWholeIrProgram(
        sourceInput({
          "./entry.ts": `export function run(seed: number): number {
  const twice = (value: number): number => value * 2;
  const add = function (value: number): number { return twice(value) + seed; };
  return add(7);
}`,
        }),
      ),
    );
    const plan = planNativeSourceClosureRequirements(program, program.runtime[0]!);
    if (!plan) throw new Error("capturing source lost its closure requirements");
    const captured = plan.shapes.flatMap((shape) =>
      shape.captures.filter((type): type is Extract<IrType, { kind: "closure" }> => type.kind === "closure"),
    );
    expect(captured).toHaveLength(1);
    const registered = plan.signatures.map((row) => preparedIrTypeKey({ kind: "closure", signature: row.signature }));
    expect(registered).toContain(preparedIrTypeKey(captured[0]!));
    expect(plan.gaps).toEqual([]);
  });

  // The root is issued by the signature population, after every signature declared its parameters and results, so
  // a closure-typed parameter or result has no declared carrier (`signaturePlan`): the planner keeps the gap, and
  // the physical plan is refused instead of failing an invariant in the resource owner.
  it("keeps the gap for a closure-typed signature parameter", () => {
    const program = requireProgram(
      prepareWholeIrProgram(
        sourceInput({
          "./entry.ts": `export function run(): number {
  const apply = (fn: (v: number) => number, v: number): number => fn(v);
  return apply((v: number): number => v + 1, 1);
}`,
        }),
      ),
    );
    const plan = planNativeSourceClosureRequirements(program, program.runtime[0]!);
    if (!plan) throw new Error("source with closure parameters lost its closure requirements");
    const withClosureParam = plan.signatures.filter((row) => row.signature.params.some((p) => p.kind === "closure"));
    expect(withClosureParam).toHaveLength(1);
    expect(plan.gaps.map((gap) => gap.detail)).toEqual([
      "closure parameter closure needs its actual native carrier owner",
    ]);
  });

  it(
    "runs an inner closure that calls a captured closure, which captures in turn",
    async () => {
      const program = `function outer(x) {
  var addX = function (v) { return v + x; };
  var twiceThenAddX = function (v) { return addX(v * 2); };
  return twiceThenAddX(7);
}`;
      const run = (check: string) => runPreparedScript(`${program} if (${check}) throw 1;`, "test.js", TEST262_SCRIPT);
      expect(await run("outer(1) !== 15")).toBe("returned");
      expect(await run("outer(1) !== 16")).toBe("threw");
    },
    SLOW,
  );

  // A script's top-level `const f = function` kept its closure as an SSA value of the `<module-init>` chunk that
  // declared it, so a capture or a call of `f` in a later chunk read another chunk's value. The binding keeps its
  // module home, like a `var`, and the other chunks read the home.
  it(
    "reads a top-level const closure from its module home in another module-init chunk",
    async () => {
      const filler = Array.from({ length: MODULE_INIT_CHUNK_MAX_ENTRIES }, (_unused, i) => `sink.push(${i});`);
      const script = (check: string) =>
        [
          "const twice = function (v) { return v * 2; };",
          "var sink = [];",
          ...filler,
          "var viaCapture = function (v) { return twice(v) + 1; };",
          `if (${check}) throw 1;`,
        ].join("\n");
      const statements = ts.createSourceFile("test.js", script("false"), ts.ScriptTarget.Latest).statements;
      expect(planModuleInitChunks(statements.map((node) => ({ node }))).length).toBeGreaterThan(1);
      const run = (check: string) => runPreparedScript(script(check), "test.js", TEST262_SCRIPT);
      expect(await run("viaCapture(3) !== 7 || twice(4) !== 8")).toBe("returned");
      expect(await run("viaCapture(3) !== 8")).toBe("threw");
    },
    SLOW,
  );
});
