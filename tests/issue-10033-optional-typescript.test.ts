// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10033) js2 where the package `typescript` is not installed, or is another version. */
import { describe, expect, it, vi } from "vitest";
import { sourceEarlyErrors } from "../src/compiler/prepared-pipeline-boundary.js";
import { parseEvalSource, sloppyScriptCertainlyParses } from "../src/frontend/eval/script.js";

const installed = vi.hoisted(() => ({ version: undefined as string | undefined }));
vi.mock("typescript", () => ({
  get default() {
    if (!installed.version) throw new Error("Cannot find package 'typescript'");
    return { versionMajorMinor: installed.version };
  },
}));

/** js2 beside the version `found` of the package, or beside none. */
async function compilerBeside(found: string | undefined): Promise<typeof import("../src/index.js")> {
  vi.resetModules();
  installed.version = found;
  return import("../src/index.js");
}

const SOURCE = "enum E { A = 2 }\nexport function f(n: number): number { return Math.max(n, E.A); }";

describe("#10033 without the package", () => {
  it("compiles TypeScript and JavaScript", async () => {
    const { compile } = await compilerBeside(undefined);
    for (const [fileName, source] of [
      ["a.ts", SOURCE],
      ["a.js", 'export function f(n) { return eval("n + 1") + new Map([[1, 2]]).size; }'],
    ] as const) {
      const { success, errors, binary } = await compile(source, { fileName });
      expect(errors, fileName).toEqual([]);
      expect(success && WebAssembly.validate(binary as BufferSource), fileName).toBe(true);
    }
  });

  // Its checker answered both: that a member is the library's own, and that a script may have a variable `arguments`.
  it.each([
    ["a String method on a value that is none", `if ("".normalize.call(42) !== "42") throw new Error("text");`],
    ["a method of a String's HTML", `if ("".anchor.call(4, 2) !== '<a name="2">4</a>') throw new Error("text");`],
    ["`arguments` outside of a function", `[arguments] = [2]; if (arguments !== 2) throw new Error(arguments);`],
  ])("runs %s", async (_name, source) => {
    const { compile } = await compilerBeside(undefined);
    const { errors, binary } = await compile(source, { fileName: "a.js", skipSemanticDiagnostics: true });
    expect(errors).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
    (exports._start as (() => void) | undefined)?.();
  });

  it.each([
    [undefined, /needs the package "typescript" in version 5\.9\. Install it: npm install --save-dev typescript@5\.9/],
    ["6.0", /in version 5\.9, but finds 6\.0/],
  ])("says what a check of types needs beside version %s", async (version, message) => {
    const { compile } = await compilerBeside(version);
    const { success, errors } = await compile(SOURCE, { fileName: "a.ts", checkTypes: true });
    expect(success).toBe(false);
    expect(errors.map((error) => error.message)).toEqual([expect.stringMatching(message)]);
  });
});

describe("#10033 the proof that a text is a Script, without TypeScript's checker", () => {
  const proves = (text: string): boolean => {
    const { sourceFile } = parseEvalSource(text, false, false);
    const errors = sourceEarlyErrors(sourceFile, { scriptGoal: true, inferModuleStrictArguments: false });
    return sloppyScriptCertainlyParses(sourceFile) && errors.every(({ severity }) => severity === "warning");
  };

  it.each([
    "function f(...a,) {}",
    "(function (...x = []) {});",
    "let x; let x;",
    "[...x, y] = [];",
    "class C { constructor() { this.#x; } }",
    "if (true) const x = 1;",
    "L: { (function () { break L; })(); }",
    "0 ?? 0 || true;",
    "({ a = 1 });",
    "try {} catch (x) { let x; }",
    "async function f() { var await; }",
    "class C { get constructor() {} }",
    "let [a, a] = [];",
    "const { a, b: a } = {};",
    "let { a } = {}; var a;",
    "let a; var { a } = {};",
    "let { a } = {}; { var [a] = []; }",
    "async function f() { class A { x = await 1; } }",
    "async function f() { class A { static x = [await 1]; } }",
  ])("refuses %s", (text) => expect(proves(text)).toBe(false));

  it.each([
    "function f(x, x) {}",
    "L: { break L; }",
    "class C { #x; m() { return this.#x; } }",
    "var let; [a] = [1];",
    "async function f() { return class { [await 1] = 1; y = async () => await 1; }; }",
    "var [a, a] = []; { let [a] = []; }",
  ])("accepts %s", (text) => expect(proves(text)).toBe(true));
});
