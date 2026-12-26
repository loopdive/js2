// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9764) A variable of a JavaScript file that starts as a function or an object and later holds a value of another type.
import { describe, expect, it } from "vitest";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

const LATER = ["null", "1", '"s"', "true", "n + 1", "/a/", "undefined", "(x) => x"];

/** Two locals per later value: one that the function itself writes, and one that a function inside writes. */
const program = (first: string, later: readonly string[]): string =>
  numberProgramSource([
    later
      .map(
        (value, index) => `
        function own${index}(n) { let v = ${first}; if (n < 0) v = ${value}; return v; }
        function inner${index}(n) { let v = ${first}; const set = () => { v = ${value}; }; if (n < 0) set(); return v; }`,
      )
      .join(""),
    `const text = [${later.flatMap((_, index) => ["own", "inner"].map((name) => `${name}${index}`))}]
       .map((make) => typeof make(1) + typeof make(-1) + (make(1) === null) + (make(-1) === null)).join();
     let hash = text.length;
     for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
     return hash;`,
  ]);

describe.each(["wasmgc", "linear"] as const)("#9764 on %s", (backend) => {
  it.each([
    ["a function", "function () { this.n = 7; }", LATER],
    ["an arrow function", "() => 1", LATER],
    // An object and a regular expression have different forms, and one variable cannot hold both yet.
    ["an object", "{ a: 1 }", LATER.filter((value) => value !== "/a/")],
    ["a number", "1", LATER],
  ])("%s, then a value of another type", async (_name, first, later) => {
    const source = program(first, later);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });

  it("a constructor that may be null", async () => {
    const source = numberProgramSource([
      `function make(n) { var K = function () { this.n = 7; }; if (n < 0) K = null; return K; } var K = make(1);`,
      `return new K().n;`,
    ]);
    expect((await buildNumberProgram(source, backend)).value).toBe(7);
  });
});
