// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8622 — on the Prepared standalone lane an array or object literal is the realm's object and holds carriers, so what
// may type a dynamic element or property is the place the literal flows into, never the type the checker infers for the
// element. A literal that flows into a TypeScript annotation still refuses.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, preparedOptions, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SOURCE = "var O = { n: null, m() { return 3; }, s: 'a' };\n";

describe("#8622 — a literal's elements and properties are carriers", () => {
  it.each([
    [
      "elements of an array a lib signature types",
      `var p = new Proxy([O.n, O.m(), [O.s]], {}); var out = p.length + "," + p[0] + "," + (p[1] + 1) + "," + p[2][0];`,
    ],
    [
      "properties of an object a lib signature types",
      `var p = new Proxy({ k: O.m(), o: [{ z: O.n }] }, {}); var out = p.k + 1 + "," + p.o[0].z;`,
    ],
    [
      "a literal stored in a binding of another shape",
      `var x = { a: 1 }; x = { a: O.n }; var y = [1]; y = [O.n, O.m()]; var out = x.a + "," + y[0] + y[1];`,
    ],
    [
      "shorthand properties and choices",
      `var n = O.m(); var p = new Proxy({ n }, {}); var q = new Proxy([O.n || O.s, (0, O.m())], {});
       var out = p.n + "," + q[0] + q[1];`,
    ],
    [
      "literals for a destructured parameter and a pattern",
      `function f({ a, b: [c] }) { return a + "," + c; } var { d, e: [g] } = { d: O.s, e: [O.m()] };
       var out = f({ a: O.n, b: [O.m()] }) + "," + d + g;`,
    ],
  ])("answers as node for %s", async (_name, body) => {
    await agreesWithNode(SOURCE + body, true, runnerOptions());
  });

  const typescript = {
    ...preparedOptions(),
    fileName: "test.ts",
    allowJs: false,
  };
  const PRELUDE = "function id(x: any): any { return x; }\n";

  it.each([
    ["an object local", "const p: { x: number } = { x: id('x') }; return p;", "{ x: number; }", "VariableDeclaration"],
    [
      "a shorthand",
      "const x = id('x'); const p: { x: number } = { x }; return p;",
      "{ x: number; }",
      "VariableDeclaration",
    ],
    [
      "a nested one",
      "const p: { x: number[] } = { x: [id('x')] }; return p;",
      "{ x: number[]; }",
      "VariableDeclaration",
    ],
    ["an array assertion", "return [id('x')] as number[];", "number[]", "AsExpression"],
    ["an object assertion", "return { x: id('x') } as { x: number };", "{ x: number; }", "AsExpression"],
    ["a satisfies", "return [id('x')] satisfies number[];", "number[]", "SatisfiesExpression"],
  ])("still refuses a literal that flows into the annotation of %s", async (_name, body, type, place) => {
    expect(await refusal(`${PRELUDE}function f(): any { ${body} }\nf();`, typescript)).toContain(
      `a dynamic value flows into ${type} without a conversion (${place})`,
    );
  });
});
