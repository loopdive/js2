// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { prototypeMethodCandidate } from "../src/ir/analysis/prototype-method-targets.js";
import { scopeScanClosureHint } from "../src/ir/analysis/scope-scan-guards.js";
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

const GETTERS = `
p.inF.get = function () { return (this.cur().flags & 2) > 0 };
p.inG.get = function () { return (this.cur().flags & 4) > 0 };
`;

const closureHint = (node: ts.Node) => (ts.isFunctionExpression(node) ? scopeScanClosureHint(node) : undefined);

/** What `hintOf` says of the functions and calls in `text`, in source order. */
function hints(text: string, hintOf: (node: ts.Node) => string | undefined = prototypeMethodCandidate): string[] {
  const source = ts.createSourceFile("m.mjs", text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const hint = hintOf(node);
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

  it("stay the same for getters when another one is added above them", () => {
    const ids = ["m.mjs:scope-closure inF.get", "m.mjs:scope-closure inG.get"];
    expect(hints(GETTERS, closureHint)).toEqual(ids);
    expect(hints(`cache.get = function () { return 1 };\n${GETTERS}`, closureHint)).toEqual(ids);
  });

  it("tell two methods of one name apart", () => {
    const every = new Set(hints(PROGRAM).flatMap(methodCandidates));
    expect([...every].sort()).toEqual(["m.mjs:A.next", "m.mjs:A.next#1", "m.mjs:A.run", "m.mjs:B.next"]);
  });

  it("are found inside a function, where an alias holds for its own function", () => {
    expect(hints(`(() => {${PROGRAM}})();`)).toEqual(hints(PROGRAM));
    const two = `function one() {${PROGRAM}}\nfunction two() { function C() {} var pp = C.prototype; pp.run = function () { return this.run() } }`;
    expect(hints(two).flatMap(methodCandidates)).toContain("m.mjs:C.run");
  });

  it("tell functions of one name in two functions apart", () => {
    const one = "function t() {} t.prototype.go = function () { return this.go() };";
    expect(hints(`(() => {${one}})(); (() => {${one}})();`).flatMap(methodCandidates)).toEqual(
      expect.arrayContaining(["m.mjs:t.go", "m.mjs:t~1.go"]),
    );
  });
});
