// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8639: a declaration that hides an int32 counter or local takes the name away from every analysis of it. Each program
 * runs against the JS engine.
 */
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compile } from "../src/index.js";
import { detectI32LoopVar, isI32LoopVarRead } from "../src/ir/analysis/loop-counter.js";
import { computeI32PureNames } from "../src/ir/numeric/i32-pure-bitwise.js";
import { ts } from "../src/ts-api.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

const missing = "s += a[i] === undefined ? 1 : 0;";

const EVERYWHERE: Record<string, string> = {
  "a for-of variable over an int32 local":
    "let s = 0; let x = 1; for (const x of [0.5]) { let y = x; s += y * 4; y = x; s += y * 4; } x = (x + 1) | 0; return s + x;",
  "a for-of variable over a counter":
    "let s = 0; for (let i = 0; i < 3; i++) { for (const i of [0.5]) s += (i * 4 + 1) | 0; } return s;",
};

/** Prepared refuses to declare a name of an outer scope again. */
const REDECLARED: Record<string, string> = {
  "a pattern over an int32 local":
    "let s = 0; let x = 1; { const [x] = [0.5]; const y = x; s += y * 4; } x = (x + 1) | 0; return s + x;",
  "a for-of pattern over an int32 local":
    "let s = 0; let x = 1; for (const [x] of [[0.5]]) { const y = x; s += y * 4; } x = (x + 1) | 0; return s + x;",
  "a var next to an int32 local of a block":
    "let s = 0; { let x = 1; x = (x + 1) | 0; s += x; } var x = 0.5; s += x; return s;",
  "a const over the index of a loop": `const a = [1, 2, 3]; let s = 0; for (let i = 0; i < a.length; i++) { { const i = 7; ${missing} } } return s;`,
  "a pattern over the index of a loop": `const a = [1, 2, 3]; let s = 0; for (let i = 0; i < a.length; i++) { { const [i] = [7]; ${missing} } } return s;`,
  "a const of a switch over the index of a loop": `const a = [1, 2, 3]; let s = 0; for (let i = 0; i < a.length; i++) { switch (1) { case 1: const i = 7; ${missing} } } return s;`,
  "a shorter array over the one of a loop": `const a = [1, 2, 3]; let s = 0; for (let i = 0; i < a.length; i++) { { const a = [1]; ${missing} } } return s;`,
};

/** The legacy lowering reads the variable outside where a block declares a function or class of its name. */
const PREPARED: Record<string, string> = {
  ...EVERYWHERE,
  "a function in a block over a counter":
    "let s = 0; for (let i = 0; i < 3; i++) { { function i() {} s += (i * 1 + 1) | 0; } } return s;",
  "a function in the loop's body over its counter":
    "let s = 0; for (let i = 0; i < 3; i++) { function i() {} s += (i * 1 + 1) | 0; } return s;",
  "a counter over a function of a block":
    "let s = 0; { function i() {} s += typeof i === 'function' ? 100 : 0; } for (let i = 0; i < 3; i++) s += (i * 1 + 1) | 0; return s;",
};

const declared = (programs: Record<string, string>): string =>
  Object.values(programs)
    .map((body, index) => `export function run${index}() { ${body} }`)
    .join("\n");

const inJs = (programs: Record<string, string>): unknown[] =>
  Object.values(programs).map((body) => new Function(`"use strict"; ${body}`)());

function results(binary: Uint8Array, count: number): unknown[] {
  const exports = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {}).exports as Record<
    string,
    () => number
  >;
  exports.__module_init?.();
  return Array.from({ length: count }, (_, index) => exports[`run${index}`]!());
}

/** The first loop of `function f(p) { … }` in sloppy code, what `use(…)` reads there, and the function. */
function parsed(body: string) {
  const file = ts.createSourceFile("t.js", `function f(p) { ${body} }`, ts.ScriptTarget.ESNext, true);
  let loop: ts.ForStatement | undefined;
  let read: ts.Identifier | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isForStatement(node)) loop ??= node;
    if (ts.isCallExpression(node) && node.expression.getText() === "use") read = node.arguments[0] as ts.Identifier;
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { fn: file.statements[0] as ts.FunctionDeclaration, loop: loop!, read: read! };
}

describe("#8639 declarations that hide an int32 name", () => {
  it.each([
    ["ordinary", {}],
    ["legacy", { experimentalIR: false }],
  ] as const)("computes what JS computes on the %s pipeline", async (_, options) => {
    const programs = { ...EVERYWHERE, ...REDECLARED };
    const result = await compile(declared(programs), { fileName: "t.ts", target: "standalone", ...options });
    if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
    expect(results(result.binary, Object.keys(programs).length)).toEqual(inJs(programs));
  });

  it("computes what JS computes on the Prepared pipeline", async () => {
    await yieldToRpc();
    const count = Object.keys(PREPARED).length;
    const entries = Array.from({ length: count }, (_, index) => ({ name: `run${index}`, arity: 0 }));
    const program = typedEntryProgram(declared(PREPARED), entries);
    const result = await compilePreparedBenchmark(program, { target: "standalone" });
    if (!result.ok) throw new Error(result.error);
    expect(results(result.binary, count)).toEqual(inJs(PREPARED));
  });

  it.each([
    [
      "at the top level of its scope",
      "function f() { var s = typeof i === 'function' ? 100 : 0; for (var i = 0; i < 3; i++) s += (i + 1) | 0; function i() {} return s; }",
    ],
    [
      "in a block of the loop",
      "function f() { var s = 0; for (var i = 0; i < 3; i++) { { function i() {} } s += (i * 1 + 1) | 0; } return s; }",
    ],
  ])("keeps a function that shares a var with a counter, %s", async (_, script) => {
    const value = runInNewContext(`${script} f()`);
    const verdict = (expected: number) =>
      runPreparedScript(`${script} if (f() !== ${expected}) throw 1;`, "test.js", TEST262_SCRIPT);
    expect(await verdict(value)).toBe("returned");
    expect(await verdict(value + 1)).toBe("threw");
  });

  it.each([
    ["a class in a block", "{ class i {} use(i); }", []],
    ["a function in a block", "{ function i() {} use(i); }", []],
    ["a class in the loop's body", "class i {} use(i);", []],
    ["a function in the loop's body", "function i() {} use(i);", []],
    ["a class of a switch", "switch (p) { case 1: use(i); break; case 2: class i {} }", []],
    ["a function of a switch", "switch (p) { case 1: use(i); break; case 2: function i() {} }", []],
    ["a catch parameter", "try { p(); } catch (i) { use(i); }", []],
    ["a catch pattern", "try { p(); } catch ({ i }) { use(i); }", []],
    ["a pattern in a block", "{ const { i } = p; use(i); }", []],
    ["a for-of variable", "for (const i of p) use(i);", []],
    ["a for-in variable", "for (let i in p) use(i);", []],
    ["a function expression's own name", "p(function i() { use(i); });", ["i"]],
    ["a class expression's own name", "p(class i { m() { use(i); } });", []],
    ["a parameter", "p((i) => use(i));", ["i"]],
  ])("does not read %s as the counter", (_, body, pureNames) => {
    const { fn, loop, read } = parsed(`for (let i = 0; i < 9; i++) { ${body} }`);
    expect(detectI32LoopVar(loop)).not.toBeNull();
    expect(isI32LoopVarRead(read)).toBe(false);
    expect([...computeI32PureNames(fn)]).toEqual(pureNames);
  });

  it.each([
    ["a function", "function i() {}", ["i"]],
    ["a function in a block", "{ function i() {} }", ["i"]],
    ["a class", "class i {}", []],
    ["a variable", "const i = 0.5;", []],
  ])("keeps the counter that hides %s", (_, outer, pureNames) => {
    const { fn, loop, read } = parsed(`${outer} for (let i = 0; i < 9; i++) use(i);`);
    expect(detectI32LoopVar(loop)).not.toBeNull();
    expect(isI32LoopVarRead(read)).toBe(true);
    expect([...computeI32PureNames(fn)]).toEqual(pureNames);
  });

  it.each([
    ["declares at its top level", "function i() {}"],
    ["declares in a block", "{ function i() {} }"],
    ["declares in a clause", "if (p) function i() {}"],
    ["declares in a switch", "switch (p) { case 1: function i() {} }"],
  ])("proves no var counter whose name a function %s", (_, declaration) => {
    const loop = "for (var i = 0; i < 9; i++) {}";
    expect(detectI32LoopVar(parsed(`${loop} ${declaration}`).loop)).toBeNull();
    expect(detectI32LoopVar(parsed(`${loop} p(() => { ${declaration} });`).loop)).not.toBeNull();
  });
});
