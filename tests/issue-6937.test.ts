// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6937 — a file without `import` or `export` is a script: its top-level `this`
// is the global object, its `var`s are properties of it, and its functions are
// sloppy. A file with an `export` is a module.
import { describe, expect, it } from "vitest";
import { bothAnswers, printedLines } from "./helpers/both-answers.js";

const R1_IMPLICIT_GLOBAL = `
setupEngine = function (x) { return x + 1; };
function f() { return setupEngine(41); }
function main() { return f(); }
`;

const R2_SLOPPY_THIS = `
function checkResult(d) { this.result = 0; this.result += d; return this.result; }
function main() { return checkResult(77); }
`;

const R3_TOP_LEVEL_THIS = `
var top = this;
var g = 7;
function main() { return top === undefined ? -1 : (top.g === 7 ? 1 : 0); }
`;

const R3B_TOP_LEVEL_THIS_IS_GLOBAL = `
var top = this;
function main() { return top === globalThis ? 1 : 0; }
`;

const R4_VAR_GLOBAL_PROPERTY = `
var g = 7;
function main() { return globalThis.g; }
`;

const inScript = (program: string) => printedLines(`${program}console.log(main());`);
const inModule = (program: string) =>
  bothAnswers(program.replace("function main", "export function main"), "main", [], { skipSemanticDiagnostics: true });

describe("#6937 the goal of a file", () => {
  it.each([
    ["an assignment to an undeclared name creates a global", R1_IMPLICIT_GLOBAL, "42"],
    ["`this` in a plain call is the global object", R2_SLOPPY_THIS, "77"],
    ["top-level `this` is the global object", R3B_TOP_LEVEL_THIS_IS_GLOBAL, "1"],
    ["a top-level `var` is a property of top-level `this`", R3_TOP_LEVEL_THIS, "1"],
    ["a top-level `var` is a property of globalThis", R4_VAR_GLOBAL_PROPERTY, "7"],
  ])("script: %s", async (_, program, line) => {
    expect(await inScript(program)).toEqual([line]);
  });

  it("script: a 'use strict' prologue makes it strict", async () => {
    const program = `"use strict";${R2_SLOPPY_THIS}try { main(); } catch (e) { console.log(e instanceof TypeError); }`;
    expect(await printedLines(program)).toEqual(["true"]);
  });

  it("module: top-level `this` is undefined, as in Node", async () => {
    // The CommonJS text that Node runs has `exports` as its top-level `this`.
    const top = R3_TOP_LEVEL_THIS.replace("var top = this", "var top = (() => this)()");
    expect((await inModule(top)).js2).toBe(-1);
    expect((await inModule(R3B_TOP_LEVEL_THIS_IS_GLOBAL)).js2).toBe(0);
  });

  it("module: functions are strict, as in Node", async () => {
    const inMain = "function main() { setupEngine = 1; }";
    await expect(inModule(inMain)).rejects.toThrow("setupEngine is not defined");
    await expect(inModule(R2_SLOPPY_THIS)).rejects.toThrow(TypeError);
  });
});
