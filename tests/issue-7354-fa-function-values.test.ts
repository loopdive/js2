// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 slice Fa — function values on the Prepared whole-program path, creation and storage. On the native
// standalone lane an unannotated function expression is a closure with the all-dynamic signature (every parameter
// and the result the dynamic value); it is the existing closure struct, typed `closure<sig>` while the callee is
// known statically and the externref carrier once it reaches a dynamic slot. A never-rewritten top-level
// `var f = function …` read later in module-init is that closure, so a call through it is its direct call.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ts } from "../src/ts-api.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { programDynamicContracts } from "../src/ir/source-dynamic-contracts.js";
import { createIrSourceId } from "../src/ir/identity.js";
import * as gc from "../src/codegen/index.js";
import * as linear from "../src/codegen-linear/index.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  compile,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const options = (target: "standalone" | "gc" = "standalone"): Test262CompileOptions =>
  ({
    wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
    backend: "wasmgc",
    target,
    sourceMap: false,
    optimize: false,
    emitWat: false,
    fileName: "test.js",
    allowJs: true,
  }) as Test262CompileOptions;

afterEach(() => vi.restoreAllMocks());

const messages = (result: { errors: readonly { message: string }[] }) => result.errors.map((error) => error.message);
/**
 * The script's own `var print` collides with lib.dom's `declare function print` (#7287): the checker reports the
 * duplicate and types the calls by the lib declaration. Those diagnostics do not stop the compile.
 */
const LIB_PRINT =
  /^(Duplicate identifier 'print'\.|Expected 0 arguments, but got 1\.|This comparison appears to be unintentional because the types 'void' and 'number' have no overlap\.)$/;

/** A closure pulls in the native realm, whose emission takes tens of seconds on a loaded box. */
const SLOW = 240_000;

async function run(source: string): Promise<"returned" | "threw"> {
  for (const spy of [
    vi.spyOn(gc, "generateModule"),
    vi.spyOn(gc, "generateMultiModule"),
    vi.spyOn(linear, "generateLinearModule"),
    vi.spyOn(linear, "generateLinearMultiModule"),
  ])
    spy.mockImplementation(() => {
      throw new Error("strict request entered a direct generator");
    });
  await yieldToRpc();
  const result = await compile(source, options());
  expect(messages(result).filter((message) => !LIB_PRINT.test(message))).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  try {
    const exports = instantiatePreparedArtifact(result).instance.exports;
    (exports.__module_init as (() => void) | undefined)?.();
    return "returned";
  } catch (error) {
    expect((error as object).constructor.name).toBe("Exception");
    return "threw";
  }
}

function node(source: string): "returned" | "threw" {
  try {
    new Function(source)();
    return "returned";
  } catch {
    return "threw";
  }
}

/**
 * The name the path refuses `source` by. (#7354 U) Compiled without abort bodies: under them a refusal inside a
 * function becomes that function's abort body, and these cases are about the name of the refusal.
 */
async function refusal(source: string, target: "standalone" | "gc" = "standalone", fileName = "test.js") {
  await yieldToRpc();
  const result = await compile(source, { ...options(target), fileName }, undefined, "refuse");
  expect(result.success).toBe(false);
  return messages(result).join("\n");
}

describe("#7354 Fa — function values on the Prepared path", () => {
  // Each program runs twice: with node's answer (returns) and with a wrong one (throws), so a pass cannot come
  // from a check that never ran. Node agrees with the first.
  it.each([
    [
      "the prelude's print, called after its declaration",
      "var print = function (v) { return v; };",
      "print(1) !== 1",
      "print(1) !== 2",
    ],
    [
      "two parameters, and a body that runs off its end",
      "var f = function (a, b) { if (a) return b; };",
      "f(1, 2) !== 2 || f(0, 2) !== undefined",
      "f(0, 2) !== 2",
    ],
    [
      "in a function's local, reading the function's parameter",
      "function g(x) { var f = function (v) { return v === 1 ? x : v; }; return f(1); }",
      "g(5) !== 5",
      "g(5) !== 1",
    ],
    // (#7354 F1) The other cases: tests/issue-7354-f1-function-expressions.test.ts.
  ])(
    "runs a function expression %s",
    async (_, program, holds, fails) => {
      const right = `${program} if (${holds}) throw 1;`;
      expect(node(right)).toBe("returned");
      expect(await run(right)).toBe("returned");
      expect(await run(`${program} if (${fails}) throw 1;`)).toBe("threw");
    },
    SLOW,
  );

  // What the slice leaves to its neighbours, each pinned by its name so the slice that admits it updates this list.
  it.each([
    // (#7354 F2) A call from another function, before the declaration, or with another arity is the dispatcher's
    // (tests/issue-7354-f2-calls-through-values).
    // (#7354 H2) A second store into the binding is a store into its home: tests/issue-7354-h2-*.test.ts.
    // Function objects: `arguments` and properties (slice C). (#7354 C2) `this` binds: tests/issue-7354-c2-this.test.ts.
    // (#7680) `arguments.length` in a function expression reads the call's count: tests/issue-7562-prepared-arguments.test.ts.
    // A var that shares its name with a function declaration: its home does not hold the hoisted function, and a
    // direct call of the name would bind the declaration and ignore the var's store (review round 2, N1).
    ...[
      "var f = function (a) { return 1; }; function f(a) { return 2; } f(0);",
      "function f(a) { return 2; } var f = function (a) { return 1; }; f(0);",
      "var f = 1; function f(a) { return 2; } f(0);",
      "function f(a) { return 2; } var f = 1; function h() { return f(0); } h();",
    ].map((program) => [
      `a var sharing its name with a function declaration: ${program}`,
      program,
      "script var f shares its binding with a function declaration",
    ]),
    // (#7743) An arrow function in a var is a function value now: an agreement test below.
    // (#7354 F1) A closure returned as a dynamic result is a function value
    // (tests/issue-7354-f1-function-expressions.test.ts), called through a value in slice F2. (#7354 L0c) A captured
    // `var` written after the closure is created is the function's one cell now
    // (tests/issue-7354-l0c-captured-writes.test.ts).
    // (#7909) A nested closure reading a written parameter shares the body entry's cell: an agreement test below.
    // (#7354 L0c) A nested closure writing a parameter shares the carrier's cell now
    // (tests/issue-7354-l0c-captured-writes.test.ts).
    // (#7717) `arguments` aliasing a written parameter: an agreement test below.
    // (#7691) A closure assigned to a parameter is stored as its function value (tests/issue-7691.test.ts).
    // (#7354 L0c) A closure reading a local declared after it now reads the hoisted `var` (an agreement test below).
    // (#7354 F1) `+=` on a parameter, `+`, `String(f)` and `typeof` of a function value:
    // tests/issue-7354-f1-*.test.ts.
    // (#7354 H2) A declaration read as a value and written has a mutable home: tests/issue-7354-h2-*.test.ts.
  ])("refuses %s by name", async (_, program, message) => {
    expect(await refusal(program)).toContain(message);
  });

  // Red on main 90d4304f6, measured 2026-12-17: a parameter default (#7926) or a pattern parameter has the all-dynamic contract. Inverted sentinel until updated.
  it.fails("refuses a parameter with a default by name", async () => {
    expect(await refusal("var f = function (a = 1) { return a; }; f();")).toContain(
      "module-level closure binding 'f' not in module-init Slice 2 scope",
    );
  });

  // (#7743) An untyped arrow function stored in a var is called through its function value.
  it("calls an arrow function stored in a var", () => agreesWithNode("var f = (a) => a; var out = String(f(1));"));

  // (#7717) A sloppy closure's mapped arguments object aliases its written parameter.
  it("reads `arguments` aliasing a written parameter", () =>
    agreesWithNode("var f = function (a) { a = 2; return arguments[0]; }; var out = String(f(1)) + f(5, 6);"));

  // (#7909) A written parameter a nested closure reads lives in the body entry's cell, as a captured `var` does.
  it("reads a written parameter from a nested closure", () =>
    agreesWithNode(
      "var f = function (a) { var k = function () { return a; }; a = 2; return k(); }; var out = String(f(1));",
    ));

  // (#7354 L0c) JavaScript hoists the `var`: a function body binds a local read before its declaration at entry.
  it("reads a local declared after the closure that reads it", () =>
    agreesWithNode(
      "function g() { var k = function () { return x; }; var x = 1; return k(); }\nvar out = String(g());",
    ));

  // (#7354 C2, #7737) Sloppy `this` without a receiver is the global object.
  it("binds a sloppy function value's `this` without a receiver to the global object", () =>
    agreesWithNode("var f = function () { return this; }; var out = typeof f();"));

  // The ABI join admits a closure only as a lifted closure body's `__self`: a nested function taking a captured
  // closure as a parameter (annotated TypeScript, so it reaches the join) still needs a boundary producer.
  it(
    "refuses a closure in a callable contract anywhere but a closure body's `__self`",
    async () => {
      const program =
        "function g(): number { const f = (a: number): number => a + 1; function inner(): number { return f(1); } " +
        "return inner(); } if (g() !== 2) throw 1;";
      expect(await refusal(program, "standalone", "test.ts")).toContain(
        "promise/reference callable contracts require an explicit boundary producer",
      );
    },
    SLOW,
  );

  it("gives the gc target no all-dynamic closure (no carrier, so no dynamic home)", async () => {
    expect(await refusal("var f = function (a) { return a; }; if (!f) throw 1;", "gc")).toContain(
      "module binding f has no exact typed storage: not-direct",
    );
    expect(await refusal("function g() { var f = function (a) { return a; }; f(1); return 1; } g();", "gc")).toContain(
      "closure params must have annotations",
    );
  });
});

/** The two contracts on their own, over sources the checker sees. */
describe("#7354 Fa — the closure contracts", () => {
  const STANDALONE = { backend: "wasmgc", target: "standalone" } as const;
  function contractsOf(
    sources: readonly string[],
    policy: { backend: "wasmgc"; target: "standalone" | "host" } = STANDALONE,
  ) {
    const names = sources.map((_, index) => `/probe${index}.js`);
    const host = ts.createCompilerHost({ noLib: true, allowJs: true });
    const read = host.getSourceFile;
    host.getSourceFile = (file, ...rest) => {
      const index = names.indexOf(file);
      return index >= 0
        ? ts.createSourceFile(file, sources[index]!, ts.ScriptTarget.ES2020, true)
        : read(file, ...rest);
    };
    const program = ts.createProgram(names, { noLib: true, allowJs: true }, host);
    const files = names.map((name) => program.getSourceFile(name)!);
    const contracts = programDynamicContracts(
      { checker: program.getTypeChecker(), policy },
      files,
      new AllocSiteRegistry(),
      files,
      { numberFormatOwner: createIrSourceId({ kind: "entry", order: 0, sourceKey: names[0]! }) },
    );
    const declarations: ts.VariableDeclaration[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && node.initializer && ts.isFunctionExpression(node.initializer))
        declarations.push(node);
      ts.forEachChild(node, visit);
    };
    files.forEach(visit);
    return { resolver: contracts.resolver, f: declarations[0]! };
  }

  it("gives an unannotated function expression the all-dynamic signature on the native lane only", () => {
    const dynamic = { kind: "dynamic" };
    const { resolver, f } = contractsOf(["var f = function (a, b) { return a; };"]);
    expect(resolver.dynamicClosureSignature!(f.initializer as ts.FunctionExpression)).toEqual({
      params: [dynamic, dynamic],
      returnType: dynamic,
    });
    expect(
      contractsOf(["var f = function (a) {};"], { backend: "wasmgc", target: "host" }).resolver.dynamicClosureSignature,
    ).toBeUndefined();
    // (#7354 O2) A script's descriptor literal: its accessor and the closures inside it are function values too.
    const nested = contractsOf(["var o = { get x() { var f = function (a) {}; return f; } };"]);
    expect(nested.resolver.dynamicClosureSignature!(nested.f.initializer as ts.FunctionExpression)).toEqual({
      params: [dynamic],
      returnType: dynamic,
    });
  });

  it.each([
    ["a rest parameter", "var f = function (...a) {};"],
    ["an async generator", "var f = async function* () {};"],
    ["an async function", "var f = async function () {};"],
    // (#7354 O2) Inside an exported function (a typed program) the checker types a descriptor literal's closures,
    // nested ones included (`ownedByDescriptorLiteral`).
    [
      "a literal inside a descriptor literal of an exported function",
      "export function g() { var o = { get x() { var f = function (a) {}; return f; } }; }",
    ],
  ])("gives %s no all-dynamic signature", (_, source) => {
    const { resolver, f } = contractsOf([source]);
    expect(resolver.dynamicClosureSignature!(f.initializer as ts.FunctionExpression)).toBeUndefined();
  });

  // Red on main 90d4304f6, measured 2026-12-17: a parameter default (#7926) or a pattern parameter has the all-dynamic contract. Inverted sentinel until updated.
  it.fails.each([
    ["a parameter default", "var f = function (a = 1) {};"],
    ["a pattern parameter", "var f = function ({ a }) {};"],
  ])("gives %s no all-dynamic signature", (_, source) => {
    const { resolver, f } = contractsOf([source]);
    expect(resolver.dynamicClosureSignature!(f.initializer as ts.FunctionExpression)).toBeUndefined();
  });

  it("gives (#8123) a sync generator expression the all-dynamic signature", () => {
    const { resolver, f } = contractsOf(["var f = function* (a) {};"]);
    expect(resolver.dynamicClosureSignature!(f.initializer as ts.FunctionExpression)).toEqual({
      params: [{ kind: "dynamic" }],
      returnType: { kind: "dynamic" },
    });
  });

  it("knows a top-level var written only by its declaration holds its closure", () => {
    const { resolver, f } = contractsOf(["var f = function (a) { return a; }; f(1);"]);
    expect(resolver.staticFunctionValue!(f)).toBe(true);
  });

  it.each([
    ["written in a function", ["var f = function (a) { return a; }; function w() { f = undefined; }"]],
    ["written at top level", ["var f = function (a) { return a; }; f = undefined;"]],
    ["declared in a block", ["{ var f = function (a) { return a; }; }"]],
    // (#7354 H2) A shorthand target resolves to the property; the query reads its value symbol.
    ["written by a shorthand destructuring", ["var f = function (a) { return a; }; function w(o) { ({ f } = o); }"]],
    [
      "written by a shorthand with a default",
      ["var f = function (a) { return a; }; function w(o) { ({ f = 3 } = o); }"],
    ],
    ["in a program of two scripts", ["var f = function (a) { return a; };", "var k = 1;"]],
    // (#7372 2a-3) An Annex B block function of the name writes the var when it is evaluated (§B.3.2.2).
    ["redeclared by a block-level function", ["var f = function (a) { return 1; }; { function f(a) { return 2; } }"]],
    // A top-level `this.f = ...` writes the Script global's `f`, so the var no longer holds its closure.
    [
      "rewritten through top-level `this`",
      ["var f = function (a) { return 1; }; this.f = function (a) { return 2; };"],
    ],
  ])("refuses a static closure to a var %s", (_, sources) => {
    const { resolver, f } = contractsOf(sources);
    expect(resolver.staticFunctionValue!(f)).toBe(false);
  });

  // Red on main 90d4304f6, measured 2026-12-17: a parameter default (#7926) or a pattern parameter has the all-dynamic contract. Inverted sentinel until updated.
  it.fails("refuses a static closure to a var initialized with a literal without the contract", () => {
    const { resolver, f } = contractsOf(["var f = function (a = 1) { return a; };"]);
    expect(resolver.staticFunctionValue!(f)).toBe(false);
  });

  // (#7354 H2) Only identifier writes, by checker identity, decline: every other route to the binding refuses or aborts
  // at its own site (tests/issue-7354-h2-script-binding-routes.test.ts), so the program never runs past it.
  it.each([
    ["in a source that lets the global object escape", "var f = function (a) { return a; }; var g = globalThis;"],
    ["in a source that runs dynamic code", 'var f = function (a) { return a; }; eval("");'],
    ["rewritten through `this` in a function", "var f = function (a) { return 1; }; function w() { this.f = 0; }"],
    ["rewritten through `globalThis.f`", "var f = function (a) { return 1; }; globalThis.f = 0;"],
    ["in a source that reaches `Function` by `constructor`", 'var f = function (a) {}; f.constructor("f = 0")();'],
    ["sharing its name with a parameter", "var f = function (a) { return a; }; function w(f) { f = 1; return f; }"],
  ])("knows a var holds its closure %s", (_, source) => {
    const { resolver, f } = contractsOf([source]);
    expect(resolver.staticFunctionValue!(f)).toBe(true);
  });
});
