// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8933) A closure or a nested function with a typed parameter that its body writes: the parameter reads through a slot,
// as a top-level function's does, or through a cell where a function inside shares it.
import { expect, it } from "vitest";
import { stripTypes } from "../src/benchmarks/prepared-compile.js";
import { requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

const SOURCE = `
export function decremented(v: number): number {
  const g = (x: number): number => { let s = 0; while (x > 0) { s += x; x--; } return s; };
  return g(v);
}
export function assignedInConditional(v: number): number {
  const g = (x: number): number => (x > 1 ? x : (x = 2)) + x;
  return g(v);
}
export function functionExpression(v: number): number {
  const g = function (x: number): number { x += 1; return x; };
  return g(v) * 10 + v;
}
export function nestedDeclaration(v: number): number {
  function g(x: number): number { x += 1; return x; }
  return g(v) * 10 + v;
}
export function sharedWithInner(v: number): number {
  const g = (x: number): number => { const add = (): void => { x += 5; }; add(); x *= 2; add(); return x; };
  return g(v);
}
export function outerParameter(v: number): number {
  const add = (y: number): void => { y += 1; v += y; };
  add(1); add(2);
  return v;
}
`;
/** A block's own variable of a parameter's name is not the parameter. */
const SHADOWED = `
export function loopVariable(v: number): number {
  const f = (i: string): number => { let t = 0; for (let i = 0; i < 3; i++) t += i; return t + i.length; };
  return f("bc") + v;
}
export function blockVariable(v: number): number {
  function f(s: string): number { let t = 0; { let s = 0; s += v; t = s; } return t + s.length; }
  return f("bc");
}
export function shadowedAndWritten(v: number): number {
  const f = (x: number): number => { { let x = 5; x += 1; } x += 1; return x; };
  return f(v);
}
`;
type Program = Readonly<Record<string, (v: number) => number>>;
const answers = (program: Program, names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, [0, 1, 4].map((v) => program[name]!(v))]));

it.each([
  ["wasmgc", SOURCE],
  ["linear", SOURCE],
  ["wasmgc", SHADOWED],
  ["linear", SHADOWED],
] as const)(
  "answers as node does on %s: %#",
  async (backend, source) => {
    const node = {} as Program;
    new Function("exports", stripTypes(source).replace(/export function (\w+)/g, "exports.$1 = function $1"))(node);
    const result = await compileAfterRpc(source, {
      ...preparedOptions(),
      ...laneOptions(backend),
      fileName: "test.ts",
    });
    expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    const names = Object.keys(node);
    expect(names.length).toBeGreaterThan(2);
    expect(answers(instantiatePreparedArtifact(result).instance.exports as Program, names)).toEqual(
      answers(node, names),
    );
  },
  240_000,
);

it("refuses a written text parameter by name, as a top-level function's", async () => {
  const written = `(x: string): string { x += "a"; return x; }`;
  for (const source of [
    `export function text(v: number): number { function g${written} return g("b").length; }`,
    `function g${written} export function text(v: number): number { return g("b").length; }`,
  ]) {
    const result = await compileAfterRpc(source, { ...preparedOptions(), fileName: "test.ts" });
    expect(requiredPreparedAbortBodies(result)?.map(({ detail }) => detail)).toEqual([
      expect.stringContaining('mutable parameter "x" has no slot representation'),
    ]);
  }
}, 240_000);
