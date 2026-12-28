// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { defineScopeScanGuardWitness } from "./helpers/prepared-scope-scan-guard-witness.js";
import { planScopeScanGuards } from "../src/ir/analysis/scope-scan-guards.js";
import { ts } from "../src/ts-api.js";

const source = `
var FINDS = 8;
var FIRST = 1;
var SECOND = 2;
var Parser = function() { this.stack = [{bits: 8}, {bits: 3}, {bits: 11}]; this.log = 0; };
var proto = Parser.prototype;
var descriptors = { first: {configurable: true}, second: {configurable: true} };
descriptors.first.get = function() { return (this.scan().bits & FIRST) > 0; };
descriptors.second.get = function() { return (this.scan().bits & SECOND) > 0; };
Object.defineProperty(proto, "first", descriptors.first);
Object.defineProperty(proto, "second", descriptors.second);
proto.scan = function() {
  for (var i = this.stack.length - 1; i >= 0; i--) {
    var entry = this.stack[i];
    if (entry.bits & FINDS) return entry;
  }
};
proto.check = function(ref) {
  var name = ref.name;
  if (this.first && name === "one") this.report(1);
  if (this.second && name === "two") this.report(2);
  return this.log;
};
proto.report = function(code) { this.log = this.log * 10 + code; };
`;

it("selects only consecutive literal guards on the same scan with effect-free inputs", () => {
  function count(code: string) {
    const file = ts.createSourceFile("fixture.mjs", code, ts.ScriptTarget.Latest, true);
    let count = 0;
    function inspect(n: ts.Node) {
      if (ts.isBlock(n))
        n.statements.forEach((stmt, i) => {
          if (ts.isIfStatement(stmt) && planScopeScanGuards(n.statements, i)) count++;
        });
      ts.forEachChild(n, inspect);
    }
    inspect(file);
    return count;
  }
  expect(count(source)).toBe(1);
  expect(
    count(
      source.replace(
        "function() { return (this.scan().bits & FIRST)",
        "function FIRST() { return (this.scan().bits & FIRST)",
      ),
    ),
  ).toBe(0);
  expect(count(source.replace("& FIRST", "& arguments"))).toBe(0);
  expect(count(source.replace("this.report(1)", "this.report(name = 'two')"))).toBe(0);
  expect(count(source.replace("this.first &&", "this?.first &&"))).toBe(0);
  expect(count(source.replace("var name = ref.name", "var name = another()"))).toBe(0);
});

it("checks all four guards only when both scans share the selected element", () => {
  const quartet =
    source.replace(
      "return this.log;",
      `if (!(this.secondScan().bits & FINDS) && name === "three") this.report(3);
  if (this.third && (name === "two" || name === "three")) this.report("three: " + name);
  return this.log;`,
    ) +
    `descriptors.third.get = function() { return (this.scan().bits & SECOND) > 0; };
  proto.secondScan = function() {
    for (var i = this.stack.length - 1; i >= 0; i--) {
      var element = this.stack[i];
      if (element.bits & FINDS && !(element.bits & FIRST)) return element;
    }
  };`;
  const planSize = (input: string) => {
    const file = ts.createSourceFile("fixture.mjs", input, ts.ScriptTarget.Latest, true);
    let count = 0;
    function inspect(n: ts.Node) {
      if (ts.isBlock(n))
        n.statements.forEach((stmt, i) => {
          if (ts.isIfStatement(stmt))
            count = Math.max(count, planScopeScanGuards(n.statements, i)?.targets.length ?? 0);
        });
      ts.forEachChild(n, inspect);
    }
    inspect(file);
    return count;
  };
  expect(planSize(quartet)).toBe(5);
  expect(planSize(quartet.replace("element.bits & FINDS &&", "element.bits & SECOND &&"))).toBe(3);
  expect(planSize(quartet.replace("this.third &&", "this?.third &&"))).toBe(3);

  const run = defineScopeScanGuardWitness();
  expect(Array.from({ length: 12 }, (_, mode) => run(mode))).toEqual([
    1, // The live first match passes both scan masks.
    0, // A literal name still needs the original guard sequence.
    0, // Retired layout descriptor.
    0, // Replacement closure.
    0, // Getter replaced by a data property.
    0, // A getter mask may coerce an object.
    0, // An excluded-mask operand may coerce an object.
    0, // The primary scan selects an element the alternate would skip.
    0, // No pure match.
    0, // Exotic receiver.
    0, // Missing descriptor.
    0, // Missing layout vector.
  ]);
});

it.each([false, true])("shares the flat UTF-16 check on slices with nullable backing %s", (nullableBacking) => {
  const run = defineScopeScanGuardWitness(true, nullableBacking);
  // ad, ab, ac, 😀, 😁, a, empty, abc, non-string
  expect(Array.from({ length: 9 }, (_, i) => run(i + 12))).toEqual([1, 0, 0, 0, 1, 1, 1, 1, 0]);
  if (nullableBacking) expect(run(21)).toBe(0); // Missing backing on an equal-length input.
});
