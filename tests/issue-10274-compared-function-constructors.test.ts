// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10274 — A program that only compares values with a constructor of functions runs no text, so it gets no QuickJS.
import { describe, expect, it } from "vitest";
import { runTimeCode } from "../src/compiler/run-time-code-library.js";
import { compile } from "../src/index.js";
import { ownSources } from "../src/ir-option/javascript-program.js";
import { holdsTextRunner } from "../src/ir/eval/run-time-text.js";
import { parseModule } from "../src/resolve/module-specifiers.js";
import { LIBRARY_FILE } from "../src/shared/contracts/node-library-files.js";
import { compiledExports } from "./helpers/answers-as-node.js";

const ASYNC = "const A = Object.getPrototypeOf(async function () {}).constructor;";

const COMPARED = [
  `${ASYNC} export const is = (value) => value instanceof A;`,
  `${ASYNC} export const is = (value) => typeof A === value || (A) == value;`,
  "const F = Function; export const is = (value) => value.constructor === F;",
  // Another variable of the same name.
  `function make() { var A = (async () => {}).constructor; return (value) => value instanceof A; }
   { const A = 1; make(A); } export { make };`,
];

const HANDED_ON = [
  `${ASYNC} export const run = (text) => A(text);`,
  `${ASYNC} export const run = (text) => new A(text);`,
  `${ASYNC} export const made = () => class extends A {};`,
  `${ASYNC} export const held = { A };`,
  `${ASYNC} export const run = (text) => { let other; return (other = A)(text); };`,
  `${ASYNC} export const run = (text) => A.prototype.constructor(text);`,
  `${ASYNC} export const run = (text) => eval(text);`,
  `${ASYNC} export { A as B };`,
  `${ASYNC} export default A;`,
  `export ${ASYNC}`,
  // The other files of a program see the variables of a script.
  "var A = (async () => {}).constructor;",
];

/** The warnings that the program contains QuickJS. */
async function quickJsIn(program: string): Promise<string[]> {
  const { errors, success } = await compile(program, {
    fileName: "entry.js",
    prefer: "quick-build",
  });
  expect(success).toBe(true);
  return errors.map(({ message }) => message).filter((message) => message.includes("QuickJS"));
}

describe("#10274 constructors of functions that a program only compares", () => {
  it.each(COMPARED)("run no text: %s", (text) => {
    expect(holdsTextRunner(parseModule("/entry.js", text))).toBe(false);
  });

  it.each(HANDED_ON)("may run one: %s", (text) => {
    expect(holdsTextRunner(parseModule("/entry.js", text))).toBe(true);
  });

  it("answer without QuickJS", async () => {
    const program = `${ASYNC} export const answers = () => [async () => {}, () => {}, 1].map((value) => value instanceof A).join();`;
    const { answers } = await compiledExports(program, {
      fileName: "entry.js",
      prefer: "quick-build",
    });
    expect(answers!()).toBe("true,false,false");
    expect(await quickJsIn(program)).toEqual([]);
  }, 120_000);

  // Compiling a program with `util.inspect`, which needs that line, takes a minute.
  it("Node's library runs no text", async () => {
    const files = {
      "/entry.js": "export {};",
      [LIBRARY_FILE]: "primordials.Function = Function;",
    };
    const sourceFiles = Object.entries(files).map(([name, text]) => parseModule(name, text));
    expect(sourceFiles.map(holdsTextRunner)).toEqual([false, true]);
    expect(await runTimeCode(ownSources({ sourceFiles }), true)).toBeUndefined();
  });
});
