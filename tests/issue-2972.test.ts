// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #2972: reading one character of a string by an index, in range (a character) and out of range (`undefined`).
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { stringIndexProvenBelow } from "../src/ir/capability.js";
import { allAnswersWith } from "./helpers/both-answers.js";

const SOURCE = `
  // The encoding helpers of test262/harness/decimalToHexString.js.
  function decimalToHexString(n) {
    var hex = "0123456789ABCDEF";
    n >>>= 0;
    var s = "";
    while (n) { s = hex[n & 0xf] + s; n >>>= 4; }
    while (s.length < 4) { s = "0" + s; }
    return s;
  }
  function decimalToPercentHexString(n: number): string {
    const hex = "0123456789ABCDEF";
    return "%" + hex[(n >> 4) & 0xf] + hex[n & 0xf];
  }
  function pick(i: number): string { const hex = "0123456789ABCDEF"; return "" + hex[i]; }
  function swap(n: number): string { let hex = "0123456789ABCDEF"; hex = "abcdef"; return "" + hex[n & 0x3]; }
  function sum(values: number[], i: number): number { return values[i] + values[i + 1]; }
  export function percent(): string { return [0, 5, 171, 200, 255].map(decimalToPercentHexString).join(); }
  export function fourDigits(): string { return decimalToHexString(65535) + decimalToHexString(43981) + decimalToHexString(7); }
  export function outOfRange(): string { return pick(3) + pick(99) + pick(-1); }
  export function reassigned(): string { return swap(1) + swap(7); }
  export function ofNumbers(): number { return sum([1, 2, 4], 1); }
`;

describe("#2972 a character of a string", () => {
  it("is what Node reads", async () => {
    const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, SOURCE);
    expect(js2).toEqual(node);
  }, 60_000);

  it("an index is proven by a literal or a mask", () => {
    const sf = ts.createSourceFile(
      "p.ts",
      "const a = s[5]; const b = s[(n >> 4) & 0xf]; const c = s[15 & n]; const d = s[n & 0x1f]; const e = s[n + 1]; const f = s[-1];",
      ts.ScriptTarget.Latest,
      true,
    );
    const idx: ts.Expression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isElementAccessExpression(node)) idx.push(node.argumentExpression);
      node.forEachChild(visit);
    };
    sf.forEachChild(visit);
    const [lit5, mask0xf, maskLeft15, mask0x1f, addExpr, negLit] = idx;
    expect(stringIndexProvenBelow(lit5!, 16)).toBe(true); // 5 < 16
    expect(stringIndexProvenBelow(lit5!, 5)).toBe(false); // 5 !< 5
    expect(stringIndexProvenBelow(mask0xf!, 16)).toBe(true); // [0,15] < 16
    expect(stringIndexProvenBelow(maskLeft15!, 16)).toBe(true); // K on the left
    expect(stringIndexProvenBelow(mask0x1f!, 16)).toBe(false); // [0,31] !< 16
    expect(stringIndexProvenBelow(addExpr!, 16)).toBe(false); // unbounded
    expect(stringIndexProvenBelow(negLit!, 16)).toBe(false); // not a non-neg literal
  });
});
