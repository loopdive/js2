/** #906: a top-level `let` or `const` is read as in Node: its value after its declaration ran, a ReferenceError before. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.ts";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#906: reads of top-level let and const", () => {
  itAnswersAsNode([
    [
      "assigned in a loop",
      `function squared(n) { return n * n; }
       let result = 0;
       for (let i = 0; i < 10000; i++) result += squared(10);
       export function test() { return result; }`,
      { test: [] },
    ],
    [
      "one made from others",
      "let a = 1; let b = 2; const c = a + b; const f = () => c; export function test() { return f() + b; }",
      { test: [] },
    ],
    [
      "read by a function that stands before it",
      "export function test() { return result; } let result = 42;",
      { test: [] },
    ],
  ]);

  itCompletesAsNode({
    "throws where a function runs before the declaration": `
      function early() { return result; }
      let name = "";
      try { early(); } catch (error) { name = error.name; }
      let result = 42;
      if (name !== "ReferenceError" || early() !== 42) throw name;`,
    "throws where an arrow function runs before the declaration": `
      let read = () => x, name = "";
      try { read(); } catch (error) { name = error.name; }
      let x = 5;
      if (name !== "ReferenceError" || read() !== 5) throw name;`,
  });

  it("needs no error where every read stands behind the declaration", async () => {
    const { wat } = await compile(
      "let total = 0; for (let i = 0; i < 5; i++) total += i; if (total !== 10) while (1);",
      {
        fileName: "script.js",
        emitWat: true,
      },
    );
    expect(wat).not.toContain("ReferenceError");
  });
});
