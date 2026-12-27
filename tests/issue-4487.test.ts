// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4487: which spreads in an array literal have an element count that is known while compiling.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";
import { staticSpreadSourceShape } from "../src/ir/arrays/array-spread-shape.js";

describe("#4487 — `staticSpreadSourceShape` unit boundaries", () => {
  /** Classify the first array-literal spread operand in `source`. */
  function shapeOf(source: string) {
    const sf = ts.createSourceFile("t.ts", source, ts.ScriptTarget.Latest, true);
    let operand: ts.Expression | undefined;
    const visit = (node: ts.Node): void => {
      if (!operand && ts.isSpreadElement(node) && node.parent && ts.isArrayLiteralExpression(node.parent)) {
        operand = node.expression;
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (!operand) throw new Error("no array-literal spread found in probe source");
    return staticSpreadSourceShape(operand);
  }

  const inFn = (body: string) => `function f(p: number[]): number { ${body} }`;

  it("dense const literal → fixed-const-vec with its length", () => {
    expect(shapeOf(inFn(`const a = [1, 2, 3]; const b = [...a]; return b.length;`))).toEqual({
      kind: "fixed-const-vec",
      length: 3,
      elements: expect.anything(),
    });
  });

  it("inline literal operand → inline-literal", () => {
    const shape = shapeOf(inFn(`const b = [...[1, 2], 3]; return b.length;`));
    expect(shape?.kind).toBe("inline-literal");
    expect(shape?.elements.length).toBe(2);
  });

  it.each([
    ["push resizes the source", `const a = [1, 2]; a.push(3); const b = [...a]; return b.length;`],
    ["an index WRITE can extend the source", `const a = [1, 2]; a[5] = 9; const b = [...a]; return b.length;`],
    ["`.length =` truncates the source", `const a = [1, 2]; a.length = 1; const b = [...a]; return b.length;`],
    ["the source escapes into a call", `const a = [1, 2]; g(a); const b = [...a]; return b.length;`],
    ["the source escapes as a return value", `const a = [1, 2]; const b = [...a]; h(b, a); return b.length;`],
    [
      "a closure captures and pushes",
      `const a = [1, 2]; const grow = () => { a.push(7); }; grow(); const b = [...a]; return b.length;`,
    ],
    [
      "a competing binding shadows the name",
      `const a = [1, 2]; { const a = [9]; g(a); } const b = [...a]; return b.length;`,
    ],
    ["the binding is `let`, not `const`", `let a = [1, 2]; const b = [...a]; return b.length;`],
    ["the source is a parameter", `const b = [...p]; return b.length;`],
    ["the source is a call result", `const b = [...g()]; return b.length;`],
    ["the source is a string", `const b = [..."ab"]; return b.length;`],
    ["the source literal is itself sparse", `const a = [1, , 3]; const b = [...a]; return b.length;`],
    ["the source literal itself spreads", `const a = [...p]; const b = [...a]; return b.length;`],
  ])("refuses: %s", (_label, body) => {
    expect(shapeOf(inFn(body))).toBeNull();
  });

  it("refuses a module-level const (mutable from any function)", () => {
    const src = `const a = [1, 2];\nfunction f(): number { const b = [...a]; return b.length; }`;
    expect(shapeOf(src)).toBeNull();
  });

  // The sharpest failure mode this analysis can have: binding the spread to a
  // declaration that is NOT the one in scope there. A function-wide search for
  // the name finds the block-local `a` (length 2), while the spread actually
  // refers to the module-level `a` (length 3) — adopting that would compile a
  // wrong length, i.e. a miscompile rather than a missed optimisation.
  it("refuses a declaration whose BLOCK SCOPE does not contain the spread", () => {
    const src =
      `const a = [1, 2, 3];\n` +
      `function f(): number { { const a = [1, 2]; g(a); } const b = [...a]; return b.length; }`;
    expect(shapeOf(src)).toBeNull();
  });

  it("accepts a declaration in an inner block when the spread is inside it too", () => {
    const src = `function f(): number { { const a = [1, 2]; const b = [...a]; return b.length; } }`;
    expect(shapeOf(src)).toEqual({ kind: "fixed-const-vec", length: 2, elements: expect.anything() });
  });

  it("refuses a use that precedes its declaration (temporal dead zone)", () => {
    const src = `function f(): number { const b = [...a]; const a = [1, 2]; return b.length; }`;
    expect(shapeOf(src)).toBeNull();
  });

  it("accepts read-only uses: index read, `.length`, for-of, and a second spread", () => {
    const body = `const a = [1, 2]; const n = a.length; const first = a[0]; for (const v of a) { g([v]); } const c = [...a]; const b = [...a, n, first]; return b.length + c.length;`;
    expect(shapeOf(inFn(body))?.kind).toBe("fixed-const-vec");
  });
});

describe("#4487 — neighbouring rejects keep their own, more specific arms", () => {
  it.each(['[...a, "r"]', "[...a]"])("strings spread as in Node: %s", async (spread) => {
    const { js2, node } = await allAnswers(
      `export function f(): string { const a = ["p", "q"]; const b = ${spread}; return b.join(); }`,
    );
    expect(js2).toEqual(node);
  });
});
