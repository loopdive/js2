// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10274 — A program that only compares values with a constructor of functions runs no text, so it gets no QuickJS.
import { describe, expect, it } from "vitest";
import { runTimeCode } from "../src/compiler/run-time-code-library.js";
import { compile } from "../src/index.js";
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
  // Names that an inner function has too, but not there.
  "const A = Function; export function run(text, made = A(text)) { var A; return made; }",
  "const A = Function; export function run(text) { { function A() {} } return A(text); }",
  "const A = Function; export function run(text, made = () => A(text)) { var A = 1; return made(); }",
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

  const files = (text: string) =>
    Object.entries({ "/entry.js": text, [LIBRARY_FILE]: "primordials.Function = Function; new Uint8Array(1);" }).map(
      ([name, source]) => parseModule(name, source),
    );

  // Compiling a program with `util.inspect`, whose library has that line, takes a minute.
  it("Node's library runs no text", async () => {
    expect(files("").map(holdsTextRunner)).toEqual([false, true]);
    expect(await runTimeCode(files("export {};"), true)).toBeUndefined();
  });

  it("a text gets the classes of Node's library", async () => {
    const { library } = (await runTimeCode(files("export const run = (text) => eval(text);"), true))!;
    expect(library.text).toContain("SHARED = [Uint8Array]");
  });
});
