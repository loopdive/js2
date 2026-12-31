// #3214 B0 — canonical callable ABI shared by legacy and IR.
//
// Function-typed source parameters are boundary carriers (`callable<S>`) and
// therefore lower to externref, matching the legacy `__fn_wrap_*` ABI. Local
// closure literals remain internal root-carrier refs and cross that boundary
// only through an exact-signature closure→callable pack. Invocation reverses
// the pack by casting externref to the wrapper root, extracting field 0, then
// call_ref'ing the typed funcref (never the wrapper struct itself).

import { describe, expect, it } from "vitest";
import ts from "typescript";
import { compile, type CompileResult } from "../src/index.js";
import { buildImports } from "../src/runtime.js";
import { collectIrDirectCallLoweringPlans } from "../src/ir/ast-lowering-plans.js";
import { irUnitFuncRef } from "../src/ir/callable-bindings.js";
import { irVal, type IrClosureSignature, type IrType } from "../src/ir/nodes.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

type CompileOptions = NonNullable<Parameters<typeof compile>[1]>;

const F64: IrType = irVal({ kind: "f64" });
const identities = createTestIrFunctionIdentityFactory("issue-3214-callable-abi");

const ISSUE_2859_PROGRAM = `
function apply(fn: () => number): number {
  const v = fn();
  return v + 1;
}
function applyWith(x: number, f: (a: number) => number): number {
  return f(x) * 2;
}
export function test(): number {
  const g = (): number => 41;
  const h = (a: number): number => a + 3;
  return apply(g) + applyWith(10, h);
}
`;

// `choose` deliberately creates a different wrapper signature before
// `apply`. That makes apply's () => number wrapper a non-root descendant and
// catches creation-order bugs that cast a callable to the module-local exact
// signature wrapper instead of the canonical root.
// `p` has no captures; `g` captures bias; `forward` passes an already-packed
// callable onward without a second pack.
const ORDERED_CAPTURE_PROGRAM = `
function choose(fn: (x: number) => boolean): number {
  return fn(2) ? 10 : 0;
}
function apply(fn: () => number): number {
  return fn();
}
function forward(fn: () => number): number {
  return apply(fn) + 1;
}
function applyText(fn: (s: string) => string): number {
  return fn("a").length;
}
export function test(): number {
  const p = (x: number): boolean => x > 0;
  const bias: number = 7;
  const g = (): number => bias + 5;
  const decorate = (s: string): string => s + "!";
  return choose(p) + forward(g) + applyText(decorate);
}
`;

// Neither callback consumer is reachable at runtime. They still contribute
// distinct invoke-only callable signatures to the prepared IR graph. Keeping
// allocation-only wrapper children alive for those signatures used to leave a
// stale type index after optimization removed the unused function bodies.
const INVOKE_ONLY_SIGNATURES_PROGRAM = `
function zero(fn: () => number): number {
  return fn();
}
function one(fn: (value: number) => number): number {
  return fn(2);
}
export function run(input: number): number {
  return input + 2;
}
`;

async function compileAndRun(
  source: string,
  options: CompileOptions,
): Promise<{ result: CompileResult; value: unknown }> {
  const result = await compile(source, options);
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  expect(WebAssembly.validate(result.binary)).toBe(true);

  const exports = await instantiate(result);
  const test = (exports as Record<string, unknown>).test;
  expect(typeof test).toBe("function");
  return { result, value: (test as () => unknown)() };
}

async function instantiate(result: CompileResult): Promise<WebAssembly.Exports> {
  const imports = buildImports(result.imports, undefined, result.stringPool) as WebAssembly.Imports & {
    setExports?: (exports: WebAssembly.Exports) => void;
  };
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  imports.setExports?.(instance.exports);
  return instance.exports;
}

describe("#3214 B0 — canonical callable ABI", () => {
  it("returns 68 for the callbacks of #2859", async () => {
    expect((await compileAndRun(ISSUE_2859_PROGRAM, { fileName: "issue-3214.ts" })).value).toBe(68);
  });

  it.each([["nativeStrings", true]] as const)(
    "runs no-capture, captured, and forwarded callables in %s mode",
    async (_label, nativeStrings) => {
      const { value } = await compileAndRun(ORDERED_CAPTURE_PROGRAM, {
        fileName: `issue-3214-${nativeStrings ? "native" : "host"}.ts`,
        nativeStrings,
      });

      expect(value).toBe(25);
    },
  );

  it("optimized callable output validates and matches the unoptimized result", async () => {
    const unoptimized = await compileAndRun(ORDERED_CAPTURE_PROGRAM, {
      fileName: "issue-3214-unoptimized.ts",
      optimize: false,
    });
    const optimized = await compileAndRun(ORDERED_CAPTURE_PROGRAM, {
      fileName: "issue-3214-optimized.ts",
      optimize: true,
    });

    expect(optimized.value).toBe(unoptimized.value);
    expect(optimized.value).toBe(25);
  });

  it.each(["standalone"] as const)(
    "keeps dead invoke-only callable signatures free of allocation dependencies in %s",
    async (target) => {
      const direct = await compile(INVOKE_ONLY_SIGNATURES_PROGRAM, {
        fileName: `issue-3214-invoke-only-direct-${target}.ts`,
        optimize: true,
        target,
      });
      const prepared: CompileResult[] = [];
      for (const optimize of [false, true] as const) {
        prepared.push(
          await compile(INVOKE_ONLY_SIGNATURES_PROGRAM, {
            fileName: `issue-3214-invoke-only-ir-${target}-${optimize}.ts`,
            optimize,
            target,
          }),
        );
      }

      for (const compiled of [direct, ...prepared]) {
        expect(compiled.success, compiled.errors.map((error) => error.message).join("\n")).toBe(true);
        expect(WebAssembly.validate(compiled.binary)).toBe(true);
        const run = (await instantiate(compiled)).run;
        expect(run).toBeTypeOf("function");
        expect((run as (input: number) => number)(40)).toBe(42);
      }

      const optimized = prepared[1]!;
      const directImports = WebAssembly.Module.imports(new WebAssembly.Module(direct.binary))
        .map((entry) => `${entry.module}::${entry.name}`)
        .sort();
      const optimizedImports = WebAssembly.Module.imports(new WebAssembly.Module(optimized.binary))
        .map((entry) => `${entry.module}::${entry.name}`)
        .sort();
      expect(optimizedImports.filter((label) => !directImports.includes(label))).toEqual([]);
      expect(optimizedImports.length).toBeLessThanOrEqual(directImports.length);
      if (target === "standalone") expect(optimizedImports).toEqual([]);
      expect(optimized.binary.byteLength).toBeLessThanOrEqual(direct.binary.byteLength);
    },
  );

  it.each([
    [
      "a returned callable",
      `
function make(): (value: number) => number {
  try { return (value: number): number => value + 2; } finally {}
}
export function run(input: number): number {
  const external = make();
  const consume = (fn: (value: number) => number, value: number): number => fn(value);
  return consume(external, input);
}
`,
    ],
    [
      "an object-method consumer",
      `
function make(): (value: number) => number {
  try { return (value: number): number => value + 2; } finally {}
}
export function run(input: number): number {
  const external = make();
  const operations = {
    consume(fn: (value: number) => number, value: number): number { return fn(value); }
  };
  return operations.consume(external, input);
}
`,
    ],
    [
      "mixed internal and external consumer calls",
      `
function make(): (value: number) => number {
  try { return (value: number): number => value + 2; } finally {}
}
export function run(input: number): number {
  const external = make();
  const local = (value: number): number => value + 2;
  const consume = (fn: (value: number) => number, value: number): number => fn(value);
  return consume(local, input) + consume(external, input) - 42;
}
`,
    ],
    [
      "a top-level function value",
      `
function add(value: number): number { return value + 2; }
export function run(input: number): number {
  const consume = (fn: (value: number) => number, value: number): number => fn(value);
  return consume(add, input);
}
`,
    ],
  ] as const)("keeps %s out of the internal one-hop closure ABI", async (_label, source) => {
    const result = await compile(source, { fileName: `issue-3214-one-hop-boundary-${_label.replaceAll(" ", "-")}.ts` });

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(result.binary)).toBe(true);
    const run = (await instantiate(result)).run;
    expect(run).toBeTypeOf("function");
    expect((run as (input: number) => number)(40)).toBe(42);
  });

  it("sees that a callback is undefined", async () => {
    const { value } = await compileAndRun(
      `
        function apply(fn: () => number): number {
          if (fn === undefined) return 99;
          return fn();
        }
        export function test(): number { return apply(undefined as any); }
      `,
      { fileName: "issue-3214-callable-undefined.ts" },
    );
    expect(value).toBe(99);
  });

  it("builds an exact IR closure pack for a legacy-compatible direct-call slot", async () => {
    const signature: IrClosureSignature = { params: [F64], returnType: F64 };
    const callable: IrType = { kind: "callable", signature };
    const sourceFile = ts.createSourceFile(
      "issue-3214-ir-caller.ts",
      `
        export function test(): number {
          const bias: number = 3;
          const addBias = (x: number): number => x + bias;
          return apply(addBias, 5);
        }
      `,
      ts.ScriptTarget.ES2022,
      true,
    );
    const declaration = sourceFile.statements.find(ts.isFunctionDeclaration);
    expect(declaration).toBeDefined();
    const ownerIdentity = identities.next("test");
    const applyIdentity = identities.next("apply");
    const directCalls = collectIrDirectCallLoweringPlans(
      declaration!,
      ownerIdentity.unitId,
      new Map([
        [
          "apply",
          {
            target: irUnitFuncRef(applyIdentity),
            signature: { params: [callable, F64], returnType: F64 },
          },
        ],
      ]),
    );
    const lowered = lowerFunctionAstToIr(declaration!, {
      exported: true,
      ownerUnitId: ownerIdentity.unitId,
      paramTypeOverrides: [],
      returnTypeOverride: F64,
      directCalls,
    });
    const instrs = lowered.main.blocks.flatMap((block) => block.instrs);
    const closureNew = instrs.find((instr) => instr.kind === "closure.new");
    const pack = instrs.find((instr) => instr.kind === "coerce.to_externref" && instr.resultType?.kind === "callable");
    const call = instrs.find((instr) => instr.kind === "call" && instr.target.name === "apply");
    expect(closureNew?.kind).toBe("closure.new");
    expect(pack?.kind).toBe("coerce.to_externref");
    expect(call?.kind).toBe("call");
    if (closureNew?.kind !== "closure.new" || pack?.kind !== "coerce.to_externref" || call?.kind !== "call") {
      throw new Error("expected closure.new → callable pack → direct call");
    }
    expect(pack.value).toBe(closureNew.result);
    expect(pack.resultType).toEqual(callable);
    expect(call.args[0]).toBe(pack.result);
  });
});
