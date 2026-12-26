// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { prototypeMethodCandidate } from "../src/ir/analysis/prototype-method-targets.js";
import { methodCandidates } from "../src/shared/contracts/method-candidates.js";
import { ts } from "../src/ts-api.js";

const PROGRAM = `
function A() {}
function B() {}
var pp = A.prototype;
pp.next = function () { return 1 };
B.prototype.next = function () { return 2 };
pp.next = function () { return 3 };
pp.run = function () { return this.next() };
pp.use = function (x) { return x.next() + x.run() };
`;

/** The hint of every function and call in `text`, in source order. */
function hints(text: string): string[] {
  const source = ts.createSourceFile("m.mjs", text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const hint = prototypeMethodCandidate(node);
    if (hint !== undefined) found.push(hint);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("#9794 the ids of prototype methods", () => {
  it("stay the same when the text above them grows", () => {
    expect(hints(PROGRAM)).not.toEqual([]);
    expect(hints(`// a new first line\n${PROGRAM}`)).toEqual(hints(PROGRAM));
  });

  it("tell two methods of one name apart", () => {
    const every = new Set(hints(PROGRAM).flatMap(methodCandidates));
    expect([...every].sort()).toEqual(["m.mjs:A.next", "m.mjs:A.next#1", "m.mjs:A.run", "m.mjs:B.next"]);
  });
});
