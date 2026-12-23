// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8416: the i32-pure names (`computeI32PureNames`) are asked by name, so a name counts only where it means variables
 * that always hold an int32. Each program runs on the ordinary and on the Prepared pipeline against the JS engine.
 */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compile } from "../src/index.js";
import { computeI32PureNames } from "../src/ir/numeric/i32-pure-bitwise.js";
import { ts } from "../src/ts-api.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";

const COUNT = "let s = 0; for (let i = 0; i < 4; i++) s += i;";

const PROGRAMS: Record<string, string> = {
  "another loop's counter that steps by a fraction": `${COUNT} for (let i = 4294967296; i < 4294967299; i += 1.5) s += (i + 1) | 0; return s;`,
  "a variable of a sibling block": `${COUNT} { let i = 4294967297; s += (i + 1) | 0; } return s;`,
  "a for-of variable": `${COUNT} for (const i of [4294967297]) s += (i + 1) | 0; return s;`,
  "a copy of a counter that steps by a fraction": `let s = 0; for (let i = 0; i < 4; i += 0.5) { const j = i; s += (j * 4) | 0; } return s;`,
  "a counter its body changes to a fraction": `let s = 0; for (let i = 0; i < 4; i++) { if (i === 1) i += 1.5; s += (i * 4) | 0; } return s;`,
  "a coerced local and a later counter of its name": `let s = 0; { let x = 1; s += (x + 1) | 0; } for (let x = 0.5; x < 3; x++) s += (x * 4) | 0; return s;`,
  "an element read by a fractional counter": `const a = [1, 2, 3, 4]; let s = 0; for (let i = 0; i < 4; i++) s += a[i]; for (let i = 0; i < 4; i += 0.5) { const y = a[i] * 2; if (y !== y) s++; } return s;`,
  "two counters of one var": `let s = 0; for (var i = 0; i < 4; i++) s += i; for (var i = 0; i < 3; i++) s += (i * 4) | 0; return s + ((i + 1) | 0);`,
};

const names = Object.keys(PROGRAMS);
const functions = names.map((name, index) => `export function run${index}() { ${PROGRAMS[name]} }`).join("\n");
const inJs = names.map((name) => new Function(PROGRAMS[name]!)());

function results(binary: Uint8Array): unknown[] {
  const exports = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {}).exports as Record<
    string,
    () => number
  >;
  exports.__module_init?.();
  return names.map((_, index) => exports[`run${index}`]!());
}

describe("#8416 i32-pure names per binding", () => {
  it("computes what JS computes on the ordinary pipeline", async () => {
    const result = await compile(functions, { fileName: "t.js", target: "standalone" });
    if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
    expect(results(result.binary)).toEqual(inJs);
  });

  it("computes what JS computes on the Prepared pipeline", async () => {
    await yieldToRpc();
    const entries = names.map((_, index) => ({ name: `run${index}`, arity: 0 }));
    const result = await compilePreparedBenchmark(typedEntryProgram(functions, entries), { target: "standalone" });
    if (!result.ok) throw new Error(result.error);
    expect(results(result.binary)).toEqual(inJs);
  });

  it.each([
    ["a counter", "for (let i = 0; i < 9; i++) use(i);", ["i"]],
    ["two counters of one name", "for (let i = 0; i < 9; i++) use(i); for (let i = 9; i > 0; i--) use(i);", ["i"]],
    ["a counter its body steps", "for (let i = 0; i < 9; i++) { i++; i += 2; i = 7; }", ["i"]],
    ["a var counter read after its loop", "for (var i = 0; i < 9; i++) {} use(i);", ["i"]],
    ["a coerced local", "let x = 1; x = (x + 1) | 0; use(x);", ["x"]],
    ["a copy of a counter", "for (let i = 0; i < 9; i++) { const j = i; use(j); }", ["i", "j"]],
    ["a parameter of the counter's name", "for (let p = 0; p < 9; p++) use(p);", []],
    ["an outer variable of the counter's name", "for (let i = 0; i < 9; i++) use(i); use(i);", []],
    ["a var stored into after its loop", "for (var i = 0; i < 9; i++) {} i = use(i);", []],
    ["a counter a closure stores into", "for (let i = 0; i < 9; i++) use(() => { i = 0.5; });", []],
    ["a copy of a name that does not count", "for (let i = 0; i < 9; i += 0.5) { const j = i; const k = j; }", []],
  ])("answers for %s", (_, body, expected) => {
    const file = ts.createSourceFile("t.js", `function f(p) { ${body} }`, ts.ScriptTarget.ESNext, true);
    expect([...computeI32PureNames(file.statements[0] as ts.FunctionDeclaration)].sort()).toEqual(expected);
  });
});
