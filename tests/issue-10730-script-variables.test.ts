// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10730) The top-level variables of a program's only script are constants, and its typed arrays are memory, as those of
 * a module are, unless code reaches them through the global object. Each script is asked which variables every read finds
 * with their initializer, then it runs compiled for both backends and in Node.
 */
import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { initializedVariables } from "../src/ir/modules/module-binding-script-var.js";
import { ts } from "../src/ts-api.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

/** The variables in question among those of the top level. */
function initialized(script: string, ...others: string[]): string[] {
  const { sourceFile, checker } = analyzeSource(script, "script.js", { allowJs: true });
  const sources = [sourceFile, ...others.map((text) => analyzeSource(text, "other.js", { allowJs: true }).sourceFile)];
  return sourceFile.statements
    .filter(ts.isVariableStatement)
    .flatMap(({ declarationList }) => [...declarationList.declarations])
    .filter(initializedVariables(checker, sources))
    .map(({ name }) => name.getText());
}

const DECLARED = `var N = 6; var X = new Float64Array(N);`;
const SUM = `for (var i = 0; i < N; i++) X[i] = i * 3; function sum() { var s = 0; for (var i = 0; i < N; i++) s += X[i]; return s; } print(sum()); print(X.length);`;

const PRIVATE: Readonly<Record<string, readonly [script: string, names: readonly string[]]>> = {
  "a length and an array": [`${DECLARED} ${SUM}`, ["N", "X"]],
  "a `let` and a `const`": [`let N = 6; const X = new Int32Array(N + 1); ${SUM}`, ["N", "X"]],
  "a script that asks the global object for other names": [
    `${DECLARED} this.other = 5; ${SUM} print(globalThis.other);`,
    ["N", "X"],
  ],
  "a script with a class": [
    `${DECLARED} ${SUM} class Box { constructor(v) { this.v = v; } } print(new Box(N).v);`,
    ["N", "X"],
  ],
  "a method of a typed array beside functions that nothing calls": [
    `var X = new Uint8Array(9); var Y = new Int32Array(9);
     function sum() { X.fill(2); var s = 0; for (var i = 0; i < 9; i++) s += X[i]; return s; }
     function idle(n) { for (var k = 0; k < n; k++) for (var i = 0; i < 9; i++) { X[i] = Y[i]; Y[n] = i; } }
     print(sum()); print(X.length);`,
    ["X", "Y"],
  ],
};

const REACHED: Readonly<Record<string, readonly [script: string, names: readonly string[]]>> = {
  "a store through `this`": [`${DECLARED} this.N = 4; ${SUM}`, ["X"]],
  "a store through the `this` of a function": [`${DECLARED} function set() { this.N = 3; } set(); ${SUM}`, ["X"]],
  "a store under a text": [`${DECLARED} globalThis["N"] = 2; ${SUM}`, ["X"]],
  "a store under a computed name": [`${DECLARED} var k = "N"; globalThis[k] = 5; ${SUM}`, []],
  "a definition": [`${DECLARED} Object.defineProperty(this, "N", { value: 3 }); ${SUM}`, []],
  "an element stored through the global object": [`${DECLARED} ${SUM} globalThis.X[2] = 100; print(sum());`, ["N"]],
  "an array replaced through the global object": [
    `${DECLARED} ${SUM} this.X = [1, 2, 3, 4, 5, 6]; print(sum());`,
    ["N"],
  ],
  "the global object handed on": [`${DECLARED} function put(o, k, v) { o[k] = v; } put(this, "N", 4); ${SUM}`, []],
  "a store through the value of the global object": [
    `${DECLARED} this.valueOf()[String.fromCharCode(78)] = 3; ${SUM}`,
    [],
  ],
  "an array replaced through that value in a function": [
    `${DECLARED} ${SUM} function put(o) { o[String.fromCharCode(88)] = [1, 2, 3, 4, 5, 6]; } put(globalThis.valueOf()); print(sum());`,
    [],
  ],
  "computed code": [`${DECLARED} (0, eval)("N = 4"); ${SUM}`, []],
  "a name that the realm has": [`var Infinity = 3; var NaN = 4; print(Infinity); print(NaN);`, []],
  "a read before the declaration": [
    `print(typeof N); function early() { return N; } print(early()); ${DECLARED} ${SUM}`,
    ["X"],
  ],
  "a second declaration": [`${DECLARED} var N = 4; ${SUM}`, ["X"]],
};

/** Stores that spell the name are no matter of the global object: whoever asks for a constant looks for them, too. */
const REWRITTEN: Readonly<Record<string, string>> = {
  "an assignment": `var N = 6; N = 4; var X = new Float64Array(N); ${SUM}`,
  "a function in a block": `var N = 6; { function N() {} } var X = new Float64Array(N); print(typeof N); print(X.length);`,
  "a function": `print(typeof N); var N = 6; function N() {} var X = new Float64Array(N); ${SUM}`,
  "a function with the name of an array": `var X = new Float64Array(4); function X() {} X[1] = 2; print(X.length); print(X[1]);`,
  "a loop over names": `var N = 6; for (N in { 3: 1 }); var X = new Float64Array(N); print(typeof N); print(X.length);`,
};

describe("#10730 variables of a script", () => {
  it.each(Object.entries(PRIVATE))("are its own: %s", async (_, [script, names]) => {
    expect(initialized(script)).toEqual(names);
    await printsAsNode(script, ["wasmgc", "linear"]);
  });
  it.each(Object.entries(REACHED))("are reached by %s", async (_, [script, names]) => {
    expect(initialized(script)).toEqual(names);
    await printsAsNode(script, ["wasmgc", "linear"]);
  });
  it.each(Object.entries(REWRITTEN))("are no constants after %s", async (_, script) => {
    await printsAsNode(script, ["wasmgc", "linear"]);
  });
  it("are those of all scripts where there are more", () => {
    expect(initialized(DECLARED, "print(1);")).toEqual([]);
  });
});
