// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { analyzeSource, type TypedAST } from "../src/checker/index.js";
import { compile, type CompileResult } from "../src/index.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import {
  buildIrModuleInitPlan,
  IrModuleInitPlanInvariantError,
  verifyIrModuleInitPlan,
  type IrModuleInitPlan,
  type IrModuleInitTarget,
} from "../src/ir/modules/module-init-plan.js";
import { buildIrPlanningIdentityContext } from "../src/ir/planning-identity.js";
import { buildImports, instantiateWasm } from "../src/runtime.js";
import { bothAnswers } from "./helpers/both-answers.js";

// Register the statement/expression delegates used by generateModule.

function buildPlan(
  source: string,
  target: IrModuleInitTarget = "host",
  deferTopLevelInit = false,
): { readonly ast: TypedAST; readonly plan: IrModuleInitPlan } {
  const ast = analyzeSource(source, "module-init-plan.ts");
  const identityContext = buildIrPlanningIdentityContext(
    buildIrUnitInventory([ast.sourceFile], { entrySource: ast.sourceFile, checker: ast.checker }),
  );
  return {
    ast,
    plan: buildIrModuleInitPlan({
      sourceFile: ast.sourceFile,
      checker: ast.checker,
      identityContext,
      target,
      deferTopLevelInit,
      scriptVarModel: "statement-and-for-heads",
    }),
  };
}

describe("#3523 source-ordered module-init planning", () => {
  it("builds exact binding, live-seed, export, static, and invocation intents", () => {
    const { plan } = buildPlan(
      `
        export let value: number = 1;
        function live(): number { return 1; }
        live = function replacement(): number { return 2; };
        value += live();
        class Box {
          static first: number = value++;
          static { value += 10; }
        }
        value += 100;
        export { value as alias };
      `,
      "host",
      true,
    );

    expect(plan.unitId).not.toBeNull();
    expect(plan.executable).toBe(true);
    expect(plan.invocation).toEqual({ target: "host", kind: "deferred-export", exactlyOnce: true });
    expect(plan.bindings).toEqual([
      expect.objectContaining({
        names: ["value"],
        declarationKind: "let",
        mutable: true,
        initialization: "tdz",
        globalBindingId: expect.stringContaining("ir-binding:v1:global:"),
        tdzBindingId: expect.stringContaining("ir-binding:v1:global:"),
      }),
    ]);
    expect(plan.liveSeeds).toEqual([
      expect.objectContaining({
        name: "live",
        callableBindingId: expect.stringContaining("ir-binding:v1:callable:"),
        liveGlobalBindingId: expect.stringContaining("ir-binding:v1:global:"),
      }),
    ]);
    expect(plan.evaluations.map((entry) => entry.kind)).toEqual([
      "variable-initializer",
      "statement",
      "statement",
      "class-static-field",
      "class-static-block",
      "statement",
    ]);
    expect(plan.evaluations.map((entry) => entry.sourceOrdinal)).toEqual([0, 1, 2, 3, 4, 5]);
    const valueExport = plan.exports.find((entry) => entry.externalName === "value");
    const aliasExport = plan.exports.find((entry) => entry.externalName === "alias");
    expect(valueExport?.targetBindingId).toBe(plan.bindings[0]!.globalBindingId);
    expect(aliasExport?.targetBindingId).toBe(valueExport?.targetBindingId);
    expect(plan.gaps).toEqual([]);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.evaluations)).toBe(true);
  });

  it("makes empty modules explicit and derives each startup adapter before emission", () => {
    const empty = buildPlan(`export function read(): number { return 1; }`).plan;
    expect(empty).toMatchObject({ executable: false, unitId: null, invocation: { kind: "none" } });

    expect(buildPlan(`let x: number = 1;`, "host").plan.invocation.kind).toBe("wasm-start");
    expect(buildPlan(`let x: number = 1;`, "standalone", true).plan.invocation.kind).toBe("deferred-export");
    expect(buildPlan(`let x: number = 1;`, "wasi", true).plan.invocation.kind).toBe("wasi-start-export");
  });

  it("records capability gaps instead of dropping unmatched top-level semantics", () => {
    const destructuring = buildPlan(`let [first, second] = [1, 2];`).plan;
    expect(destructuring.gaps).toEqual([
      expect.objectContaining({ code: "destructuring-binding-abi", detail: expect.stringContaining("first, second") }),
    ]);
    expect(destructuring.evaluations).toHaveLength(1);

    // (#5332) This rung used to pin `missing-module-init-unit` here. That gap
    // was not a capability limit of the PLAN — it was identity failing to mint
    // a module-init terminal for a source whose only top-level statement is an
    // export assignment, while this plan (correctly, matching the direct
    // front-end queue) counts one as an evaluation. #3525's census turned that
    // disagreement into a hard `terminal-join` error, so
    // `export default <anything>;` in a multi-file project stopped compiling
    // outright. Identity now owns the terminal, so the join succeeds and the
    // gap is gone. `missing-module-init-unit` stays in the plan as a
    // fail-closed guard; no ordinary source shape reaches it any more.
    const exportAssignment = buildPlan(`export default sideEffect();`).plan;
    expect(exportAssignment.evaluations.map((entry) => entry.kind)).toEqual(["export-assignment"]);
    expect(exportAssignment.executable).toBe(true);
    expect(exportAssignment.unitId).not.toBeNull();
    expect(exportAssignment.gaps).toEqual([]);

    const forwardExport = buildPlan(`export { later }; function later(): number { return 1; }`).plan;
    expect(forwardExport.exports).toEqual([
      expect.objectContaining({
        externalName: "later",
        localName: "later",
        targetBindingId: expect.stringContaining("ir-binding:v1:callable:"),
      }),
    ]);
    expect(forwardExport.gaps).toEqual([]);
  });

  it("fails closed when a plan loses canonical order", () => {
    const { ast, plan } = buildPlan(`let x: number = 1; x += 2;`);
    const invalid = {
      ...plan,
      evaluations: [plan.evaluations[0]!, { ...plan.evaluations[1]!, sourceOrdinal: 0 }],
    } as IrModuleInitPlan;
    expect(() => verifyIrModuleInitPlan(invalid, ast.sourceFile)).toThrowError(
      expect.objectContaining<IrModuleInitPlanInvariantError>({ code: "non-canonical-order" }),
    );
  });
});

/**
 * (#3523 R4 — Commit 3, first slice) The Prepared module initializer must be
 * reached by the ONE startup adapter its plan names, and must never also
 * compile a direct body.
 *
 * Before this slice the prepared exact-lexical owner accepted the host lane
 * only under `wasm-start`. Under `deferTopLevelInit` the identical source fell
 * back to the overlay model: the direct body was compiled TWICE (pass 1 +
 * pass 2) and then patched, so the terminal recorded `legacyBodyEmitted: true`
 * AND `irBodyEmitted: true` — never the `direct=0, IR=1` the acceptance
 * criteria require. The standalone lane already admitted `deferred-export`,
 * so the export-alias and TDZ machinery exercised below is shared, not new.
 *
 * Every assertion is paired with a control that must behave differently: a
 * green numeric initializer proves nothing on its own.
 */
describe("#3523 planned invocation policy owns prepared startup wiring", () => {
  const ADMITTED_TDZ = `export function early(): number { return v; }
let v = 7;
export function late(): number { return v; }
`;

  function compileHost(source: string, deferTopLevelInit: boolean): Promise<CompileResult> {
    return compile(source, {
      fileName: "module-init-invocation.ts",
      ...(deferTopLevelInit ? { deferTopLevelInit: true } : {}),
    });
  }

  async function instantiate(result: CompileResult): Promise<Record<string, unknown>> {
    const imports = buildImports(result.imports, {}, result.stringPool);
    const { instance } = await instantiateWasm(result.binary, imports.env, imports.string_constants);
    imports.setInstance?.(instance);
    return instance.exports as Record<string, unknown>;
  }

  it("runs the deferred initializer only when the host calls it, and the start-section one at instantiation", async () => {
    // The two adapters are distinguished by OBSERVABLE timing, not by reading
    // the binary: under `wasm-start` the bindings are live immediately after
    // instantiation; under `deferred-export` they are still in TDZ until the
    // host calls the exported initializer.
    const deferred = await compileHost(ADMITTED_TDZ, true);
    expect(deferred.success).toBe(true);
    const deferredExports = await instantiate(deferred);
    expect(typeof deferredExports.__module_init).toBe("function");
    // TDZ is retained on the deferred lane: only wasm-start may elide it.
    expect(() => (deferredExports.late as () => number)()).toThrow();
    (deferredExports.__module_init as () => void)();
    expect((deferredExports.late as () => number)()).toBe(7);
    expect((deferredExports.early as () => number)()).toBe(7);

    const started = await compileHost(ADMITTED_TDZ, false);
    expect(started.success).toBe(true);
    const startedExports = await instantiate(started);
    // The start section already ran it, so there is no export to call and the
    // binding is live — the exact opposite of the deferred lane above.
    expect(startedExports.__module_init).toBeUndefined();
    expect((startedExports.late as () => number)()).toBe(7);
  });
});

describe("#3523 exact scalar assignment stays inside the prepared module-init transaction", () => {
  // (#3523 R4 gap 2b) The scalar-statement operator family the prepared
  // transaction owns. Every row's expected value is one only the ASSIGNMENT
  // can produce — initializer-only execution returns the declared value — so a
  // silently dropped statement fails on the number, not merely on an outcome
  // row. The last two rows are the sub-B cases: a declaration AFTER an
  // assignment, which the retired `sawAssignment` rule refused for order alone.
  const ADMITTED_SHAPES = [
    { name: "postfix increment", body: `let n: number = 0;\nn++;`, read: `n`, expected: 1 },
    { name: "prefix increment", body: `let n: number = 0;\n++n;`, read: `n`, expected: 1 },
    { name: "postfix decrement", body: `let n: number = 5;\nn--;`, read: `n`, expected: 4 },
    { name: "prefix decrement", body: `let n: number = 5;\n--n;`, read: `n`, expected: 4 },
    { name: "plus-equals", body: `let n: number = 0;\nn += 2;`, read: `n`, expected: 2 },
    { name: "minus-equals", body: `let n: number = 5;\nn -= 2;`, read: `n`, expected: 3 },
    { name: "times-equals", body: `let n: number = 5;\nn *= 3;`, read: `n`, expected: 15 },
    { name: "divide-equals", body: `let n: number = 8;\nn /= 2;`, read: `n`, expected: 4 },
    { name: "binary minus", body: `let n: number = 5;\nn = n - 2;`, read: `n`, expected: 3 },
    { name: "binary times", body: `let n: number = 5;\nn = n * 3;`, read: `n`, expected: 15 },
    { name: "binary divide", body: `let n: number = 8;\nn = n / 2;`, read: `n`, expected: 4 },
    { name: "plain numeric literal", body: `let n: number = 0;\nn = 7;`, read: `n`, expected: 7 },
    { name: "sequential compounds", body: `let n: number = 5;\nn -= 2;\nn *= 3;`, read: `n`, expected: 9 },
    { name: "sequential binaries", body: `let n: number = 5;\nn = n - 2;\nn = n * 3;`, read: `n`, expected: 9 },
    {
      name: "declaration after assignment",
      body: `let total: number = 0;\ntotal = total + 1;\nlet later: number = 2;`,
      read: `total * 10 + later`,
      expected: 12,
    },
    {
      name: "interleaved declarations and updates",
      body: `let n: number = 0;\nn++;\nlet k: number = 4;\nk--;`,
      read: `n * 10 + k`,
      expected: 13,
    },
  ] as const;

  function admittedSource(shape: (typeof ADMITTED_SHAPES)[number]): string {
    return `${shape.body}\nexport function read(): number { return ${shape.read}; }\n`;
  }
  const lanes = [
    { name: "start", target: "standalone" as const, deferTopLevelInit: false },
    { name: "deferred", target: "standalone" as const, deferTopLevelInit: true },
  ];

  function compileLane(
    source: string,
    lane: (typeof lanes)[number],
    skipSemanticDiagnostics = false,
    optimize: false | undefined = undefined,
  ): Promise<CompileResult> {
    return compile(source, {
      fileName: `issue-3523-scalar-${lane.name}.ts`,
      target: lane.target,
      deferTopLevelInit: lane.deferTopLevelInit,
      emitWat: false,
      ...(skipSemanticDiagnostics ? { skipSemanticDiagnostics: true } : {}),
      ...(optimize === false ? { optimize: false } : {}),
    });
  }

  async function instantiateResult(result: CompileResult): Promise<Record<string, unknown>> {
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    return instance.exports as Record<string, unknown>;
  }

  it("is structural rather than allowlisted to one name, literal, or assignment count", async () => {
    const variants = [
      {
        name: "renamed binding and different literal",
        source: `let score = 10; score = score + 7; export function read(): number { return score; }`,
        expected: 17,
      },
      {
        name: "two independently assigned declarations",
        source: `let left = 1; let right = 2; left = left + 3; right = right + 4;
export function read(): number { return left * 10 + right; }`,
        expected: 46,
      },
      {
        name: "unrelated const before the assigned let",
        source: `const offset = 4; let total = 1; total = total + 2;
export function read(): number { return offset * 10 + total; }`,
        expected: 43,
      },
      {
        name: "multiple sequential assignments",
        source: `let value = 0; value = value + 2; value = value + 3;
export function read(): number { return value; }`,
        expected: 5,
      },
      // (#3523 R4 gap 2b) Source order is proven per entry, so a declaration
      // may follow an assignment. The retired `sawAssignment` rule refused
      // this for ordering alone even though the plan zips bindings by
      // `declarationOrdinal` and evaluations by population ordinal.
      {
        name: "declaration after an assignment",
        source: `let total = 0; total = total + 1; let later = 2;
export function read(): number { return total * 10 + later; }`,
        expected: 12,
      },
      {
        name: "declarations interleaved with updates",
        source: `let first = 0; first++; let second = 4; second--;
export function read(): number { return first * 10 + second; }`,
        expected: 13,
      },
    ] as const;
    for (const variant of variants) {
      const result = await compileLane(variant.source, lanes[0]!);
      expect(result.success, variant.name).toBe(true);
      const exports = await instantiateResult(result);
      expect((exports.read as () => number)(), variant.name).toBe(variant.expected);
    }
  });

  // The deferred lane shows that the statement runs at `__module_init`, not at instantiation.
  it("runs every operator on every lane", async () => {
    for (const shape of ADMITTED_SHAPES) {
      const source = admittedSource(shape);
      for (const lane of lanes) {
        const label = `${shape.name} / ${lane.name}`;
        const result = await compileLane(source, lane);
        expect(result.success, `${label}: ${result.errors.map((error) => error.message).join("\n")}`).toBe(true);

        const exports = await instantiateResult(result);
        const read = exports.read as () => number;
        if (lane.deferTopLevelInit) {
          expect(typeof exports.__module_init, label).toBe("function");
          expect(read, label).toThrow();
          (exports.__module_init as () => void)();
        } else {
          expect(exports.__module_init, label).toBeUndefined();
        }
        expect(read(), label).toBe(shape.expected);
        expect(read(), label).toBe(shape.expected);
      }
    }
    // 16 shapes on two lanes; the default budget is for a single compile.
  }, 300000);

  it("runs statements outside that family", async () => {
    const programs = [
      ["exponent compound", "let total: number = 2; total **= 2;", 4],
      ["remainder compound", "let total: number = 7; total %= 3;", 1],
      ["bitwise-or compound", "let total: number = 0; total |= 1;", 1],
      ["shift compound", "let total: number = 1; total <<= 1;", 2],
      ["literal-first operand order", "let total: number = 0; total = 1 + total;", 1],
      ["loop", "let total: number = 0; for (let i = 0; i < 3; i++) { total = total + i; }", 3],
      ["parenthesized right side", "let total: number = 0; total = (total + 1);", 1],
      ["different binding on the right", "let total: number = 0; let other: number = 0; total = other + 1;", 1],
      ["property", "const box = { value: 0 }; box.value = box.value + 1; const total = box.value;", 1],
      ["call", "function bump(n: number): number { return n + 1; } let total = 0; total = bump(total);", 1],
      ["var declaration", "var total: number = 0; total = total + 1;", 1],
      ["destructuring", "let [total] = [0]; total = total + 1;", 1],
      ["multiple declarations", "let total: number = 0, other: number = 1; total = total + 1;", 1],
    ] as const;
    for (const [name, body, answer] of programs) {
      const source = `${body}\nexport function read(): number { return total; }`;
      expect(await bothAnswers(source, "read"), name).toEqual({ js2: answer, node: answer });
    }
  }, 120_000);
});
