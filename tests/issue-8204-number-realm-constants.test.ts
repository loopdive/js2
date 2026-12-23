// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { pristineBuiltinGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { ts } from "../src/frontend/typescript.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

it(
  "preserves descriptors, values and failed mutations through a constructor alias",
  () =>
    agrees(`
var N = Number, d = Object.getOwnPropertyDescriptor(N, "EPSILON");
N.MAX_SAFE_INTEGER = 3;
var removed = delete N.MIN_SAFE_INTEGER;
var out = String(d.value === N.EPSILON) + "|" + d.enumerable + "|" + d.writable + "|" + d.configurable
  + "|" + removed + "|" + N.MIN_SAFE_INTEGER + "|" + N.MAX_SAFE_INTEGER + "|" + N.EPSILON;
var k = function(){ return 1; }; k();`),
  180000,
);

it.each([
  ["", true],
  ["globalThis.Number = { EPSILON: 7 };", false],
  ["Number = function () {};", false],
] as const)("checks the binding before folding Number.EPSILON after %s", (prefix, expected) => {
  const ast = analyzeMultiSource({ "./entry.ts": prefix + "Number.EPSILON;" }, "./entry.ts");
  const last = ast.entryFile.statements.at(-1)!;
  if (
    !ts.isExpressionStatement(last) ||
    !ts.isPropertyAccessExpression(last.expression) ||
    !ts.isIdentifier(last.expression.expression)
  )
    throw new Error("expected a property read");
  expect(pristineBuiltinGlobal(ast.checker, ast.sourceFiles)(last.expression.expression)).toBe(expected);
});

it(
  "uses the actual receiver for a shadowed Number",
  () =>
    agrees(`
function read(Number) { return Number.EPSILON; }
var out = String(read({EPSILON:7})) + "|" + read({EPSILON:8});
var k = function(){ return 1; }; k();`),
  180000,
);
