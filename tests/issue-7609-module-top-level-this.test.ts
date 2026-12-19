// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { planSourceGoal, planTopLevelThis } from "../src/ir/functions/this-binding.js";
import {
  compile,
  compileMulti,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";

const options: Test262CompileOptions = {
  wholeProgram: { kind: "prepared-program-required", version: 1 },
  target: "standalone",
  allowJs: true,
  skipSemanticDiagnostics: true,
  deferTopLevelInit: true,
  optimize: false,
  emitWat: false,
};
const moduleCheck = "if (this !== undefined) throw 91;";
const scriptCheck = 'if (this === undefined || typeof this !== "object") throw 92;';

function initialize(result: Awaited<ReturnType<typeof compile>>, empty = false): void {
  expect(result.errors).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  const module = new WebAssembly.Module(new Uint8Array(result.binary));
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const start = new WebAssembly.Instance(module).exports.__module_init as (() => void) | undefined;
  if (!empty) expect(start).toBeTypeOf("function");
  start?.();
}

it.each([
  ["typed module", "entry.ts", `export function marker(): number { return 11; } ${moduleCheck}`, {}],
  ["syntax-free .mjs", "entry.mjs", moduleCheck, {}],
  ["empty .mjs", "empty.mjs", "", {}],
  ["Test262 module goal", "entry.js", moduleCheck, { inferModuleStrictArguments: true }],
  ["sloppy script", "entry.js", scriptCheck, { scriptGoal: true }],
  ["strict script", "entry.js", `"use strict"; ${scriptCheck}`, { scriptGoal: true }],
  [
    "synthetic script export",
    "entry.ts",
    `export function marker(): number { return 11; } ${scriptCheck}`,
    { inferModuleStrictArguments: false },
  ],
  [
    "ordinary method receiver in a module",
    "entry.js",
    `var box = { method: function () { return this; } }; if (box.method() !== box) throw 93; ${moduleCheck}`,
    { inferModuleStrictArguments: true },
  ],
])("resolves this in %s", async (_label, fileName, source, goal) => {
  initialize(await compile(source, { ...options, ...goal, fileName }, undefined, "refuse"), source.length === 0);
});

it("keeps the typed entry and dependency's module bindings in a source graph", async () => {
  initialize(
    await compileMulti(
      {
        "entry.ts": `import { dependency } from "./dep.ts"; export function marker(): number { return dependency(); } ${moduleCheck}`,
        "dep.ts": `export function dependency(): number { return 11; } ${moduleCheck}`,
      },
      "entry.ts",
      options,
    ),
  );
});

it("does not give a markerless dependency the entry's top-level binding", async () => {
  const result = await compileMulti(
    { "entry.ts": 'import "./dep.js"; export function marker(): number { return 11; }', "dep.js": moduleCheck },
    "entry.ts",
    options,
  );
  expect(requiredPreparedEmission(result)).toBeUndefined();
  expect(result.errors).toEqual([
    expect.objectContaining({ message: expect.stringContaining("source goal is unknown for top-level 'this'") }),
  ]);
});

it.each(["script", "module"] as const)(
  "leaves arrow and ordinary function bindings out of the %s top-level plan",
  (goal) => {
    const source = ts.createSourceFile(
      "entry.js",
      "this; const outer = () => this; function method() { return this; }",
      ts.ScriptTarget.Latest,
      true,
    );
    const plan = planTopLevelThis(planSourceGoal(source, goal, [source]));
    const uses: ReturnType<typeof plan>[] = [];
    const visit = (node: ts.Node) => {
      if (node.kind === ts.SyntaxKind.ThisKeyword) uses.push(plan(node));
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(uses).toEqual([goal, undefined, undefined]);
  },
);
