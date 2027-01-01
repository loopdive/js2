// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10846) `new Float64Array(n).fill(x)` is the array that it fills, so that it stays memory of numbers. Each program runs
 * compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  type NumberProgram,
  numberProgramSource,
} from "./helpers/number-programs.js";

const sum = (array: string): string =>
  `for (let i = 0; i < ${array}.length; i++) h = (h * 31 + ${array}[i] * 4) % 65521;`;
const hashed = (module: string, body: string): NumberProgram => [module, `let h = 7; ${body} return h;`];

/** No array of the program becomes one of the realm. */
const MEMORY: Readonly<Record<string, NumberProgram>> = {
  "a new array at the top level": hashed(
    "const X = new Float64Array(9).fill(1.5); function all() { let h = 7; " + sum("X") + " return h; }",
    "h = all(); X[2] = 4; h += all();",
  ),
  "a new array in a function": hashed("", `const x = new Int32Array(started + 4).fill(3); x[1] = 9; ${sum("x")}`),
  "an array that is a result": hashed(
    "function make(n) { return new Uint8Array(n).fill(n + 250); }",
    `for (let n = 1; n < 9; n++) { const x = make(n); ${sum("x")} }`,
  ),
  "one array with two names": hashed(
    "",
    `const x = new Int16Array(5); const y = x.fill(7, 1); y[2] = 8; x[3] = 9; ${sum("x")} ${sum("y")}`,
  ),
  "a fill of a fill": hashed("", `const x = new Float32Array(6).fill(1.5).fill(2.5, 1, 3).fill(NaN, 9); ${sum("x")}`),
  "a property of a class": hashed(
    "class Row { constructor(n) { this.cells = new Float64Array(n).fill(n / 2); } at(i) { return this.cells[i]; } }",
    `const rows = [new Row(3), new Row(5)]; for (const row of rows) { const x = row.cells; ${sum("x")} h += row.at(1); }`,
  ),
  "an argument": hashed(
    `function total(x) { let h = 0; ${sum("x")} return h; }`,
    "const a = new Int32Array(4); h = total(a.fill(3)) + total(a) * 2 + total(new Int32Array(2).fill(-1));",
  ),
  "a fill in a choice": hashed(
    "function pick(a, b) { return started > 0 ? a.fill(3) : b.fill(4); }",
    `const x = pick(new Int32Array(3), new Int32Array(5)); ${sum("x")}`,
  ),
  "the array and the value of its fill": hashed(
    "function same(x, y) { return x === y; }",
    "const x = new Int32Array(3), z = new Int32Array(3); h = same(x, x.fill(1)) ? 10 : 20; h += same(x, z.fill(1)) ? 1 : 2;",
  ),
  "a variable that an argument sets anew": hashed(
    "",
    `let x = new Int32Array(3); const old = x; const y = x.fill((x = new Int32Array(5)).length); ${sum("x")} ${sum("y")} ${sum("old")}`,
  ),
  "what runs in which order": hashed(
    "let log = 0; const note = (k, v) => { log = log * 10 + k; return v; };",
    `const x = new Int32Array(note(1, 5)).fill(note(2, 6), note(3, 1), note(4, 4)); ${sum("x")} h += log;`,
  ),
};

/** Whatever the arrays are. */
const EITHER: Readonly<Record<string, NumberProgram>> = {
  "a missing array": hashed(
    "function put(x) { return x.fill(3)[1]; }",
    "h = put(new Int32Array(2)); try { put(started > 0 ? undefined : new Int32Array(2)); } catch (e) { h += e instanceof TypeError ? 10 : 20; }",
  ),
  "an optional call": hashed("", `const x = new Int32Array(3)?.fill(4); ${sum("x")} h += x?.fill?.(2)[1];`),
  "a value that is no number": hashed(
    "let calls = 0; const two = { valueOf() { calls++; return 2; } };",
    `const x = new Int32Array(3).fill(two); ${sum("x")} const y = new Int32Array(2).fill("5"); ${sum("y")} h += calls;`,
  ),
  "no value": hashed("", `const x = new Float64Array(3).fill(); h = x[1] === x[1] ? 1 : 2;`),
  "an array that the program looks at": hashed(
    "",
    "const x = new Int32Array(3).fill(4); h = x.join().length * 10 + Object.keys(x).length + (x instanceof Int32Array ? 100 : 0);",
  ),
  "a filled view": hashed(
    "",
    `const x = new Int32Array(6); const y = x.subarray(1, 4).fill(5); ${sum("x")} ${sum("y")}`,
  ),
  "a fill of the program": hashed(
    "class Box { constructor() { this.n = 0; } fill(v) { this.n += v; return this; } }",
    "h = new Box().fill(3).fill(4).n;",
  ),
  "a method that the program replaced": hashed(
    "Float64Array.prototype.fill = function () { return [5, 6]; };",
    "h = new Float64Array(4).fill(1.5).length;",
  ),
  "a method of one array": hashed(
    "const X = new Int32Array(2); X.fill = function (v) { return { v }; };",
    "h = X.fill(3).v + new Int32Array(2).fill(4)[1];",
  ),
  "a fill behind a condition": hashed("", `const x = new Int32Array(3); const y = started && x.fill(6); ${sum("y")}`),
  "a missing array with an argument that runs code": hashed(
    "let calls = 0; function put(x) { return x.fill(calls++ + 3)[1]; }",
    "h = put(new Int32Array(2)); try { put(started > 0 ? null : new Int32Array(2)); } catch (e) { h += e instanceof TypeError ? 10 : 20; } h += calls * 100;",
  ),
};

describe.each(["wasmgc", "linear"] as const)("arrays that `fill` answers on %s", (backend) => {
  const compare = async (program: NumberProgram) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };
  it.each(Object.entries(MEMORY))("%s", async (_name, program) => {
    expect((await compare(program)).realm).toBe(false);
  });
  it.each(Object.entries(EITHER))("%s", async (_name, program) => void (await compare(program)));
});
