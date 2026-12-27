// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — a destructuring declaration whose source is a fresh array or object
// literal lowers in the IR without building the literal: the plan
// (`src/ir/bindings/literal-pattern-plan.ts`) binds each leaf to the expression at its
// position, to `undefined`, or to its default, and the selector checks the
// same plan the builder lowers. These run the test262 `for (;;)` head shapes
// behind the original harness on both lanes, and the shapes that stay legacy.

import { describe, expect, it } from "vitest";
import { planLiteralPattern } from "../src/ir/bindings/literal-pattern-plan.js";
import { ts } from "../src/ts-api.js";
import { itAnswersAsNode, itCompletesAsNode, TEST262_ASSERT } from "./helpers/answers-as-node.js";

describe("#7106 for-head destructuring over a fresh literal", () => {
  const parse = (source: string) => ts.createSourceFile("plan.js", source, ts.ScriptTarget.ES2022, true);
  const firstDeclaration = (source: string) =>
    (parse(source).statements[0] as ts.VariableStatement).declarationList.declarations[0]!;

  it("the plan evaluates every literal expression in source order before any default", () => {
    const declaration = firstDeclaration("const [a, , b = d(), c] = [x(), y()];");
    const plan = planLiteralPattern(declaration.name as ts.BindingPattern, declaration.initializer!)!;
    expect(plan.evaluations.map((expression) => expression.getText())).toEqual(["x()", "y()"]);
    expect(
      plan.steps.map((step) => (step.kind === "nested" ? "nested" : `${step.kind} ${step.leaf.name.text}`)),
    ).toEqual(["bind a", "default b", "bind c"]);
    expect(plan.steps[0]).toMatchObject({ value: { kind: "evaluated", index: 0 } });
    expect(plan.steps[2]).toMatchObject({ value: { kind: "undefined" } });
  });

  it("an `undefined` the program binds anywhere is not the global value (round 2)", () => {
    const plain = firstDeclaration("const [a = 1] = [undefined];");
    expect(planLiteralPattern(plain.name as ts.BindingPattern, plain.initializer!)).not.toBeNull();
    // A later block-scoped `let undefined` holds the name in TDZ, so the default cannot be proven to run.
    const tdz = firstDeclaration("const [a = 1] = [undefined]; let undefined = 5;");
    expect(planLiteralPattern(tdz.name as ts.BindingPattern, tdz.initializer!)).toBeNull();
  });
});

describe("#7106 for-head destructuring over a fresh literal", () => {
  itAnswersAsNode([
    [
      "a .js function is claimed and runs: arrayLiteral",
      "export function f() { const [x, y, z] = [1, 2, 3]; return x + y * z; }",
      { f: [] },
    ],
    [
      "a .js function is claimed and runs: forHeadLeaves",
      "export function f() { let s = 0; for (const [i, j] = [0, 6]; s < 12; ) { s = s + j - i; } return s; }",
      { f: [] },
    ],
    [
      "a .js function is claimed and runs: mixedPlus",
      "export function f() { const [a, b] = [1, 'x']; return (a + b).length; }",
      { f: [] },
    ],
    [
      "a .js function is claimed and runs: mixedPlusForHead",
      "export function f() { let n = 0; let s = ''; for (const [a, b] = [1, 'x']; n < 1; n++) { s = a + b; } return s.length; }",
      { f: [] },
    ],
    [
      "a .js function is refused and runs: constWrite",
      "export function f() { try { const [a] = [1]; a = 2; return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; } }",
      { f: [] },
    ],
    [
      "a .js function is refused and runs: constWriteInForUpdate",
      "export function f() { try { for (const [a] = [1]; a < 3; a++) {} return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; } }",
      { f: [] },
    ],
    [
      "a .js function is refused and runs: constCompoundWrite",
      "export function f() { try { const { a } = { a: 1 }; a += 1; return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; } }",
      { f: [] },
    ],
    [
      "a .js function is refused and runs: constWriteInLaterCase",
      "export function f() { try { switch (0) { case 0: const [a] = [1]; case 1: a = 2; } return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; } }",
      { f: [] },
    ],
    [
      "a .js function is refused and runs: letRetypedObject",
      "export function f() { let [a] = [{ x: 1 }]; a = { x: 2 }; return a.x; }",
      { f: [] },
    ],
    [
      "a .js function is refused and runs: letRetypedString",
      "export function f() { var s = ''; for (let [a, b] = ['x', 0]; b < 3; b++) { s += a; a = a + 'y'; } return s.length; }",
      { f: [] },
    ],
    [
      "a .js function is refused and runs: indexPastTheEnd",
      "export function f() { const { 3: a } = [1]; return a === undefined ? 7 : 0; }",
      { f: [] },
    ],
  ]);
});

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "claims and runs: inRange": `var n = 0;
for (const [x, y, z] = [1, 2, 3]; n < 1; ) {
assert.sameValue(x, 1); assert.sameValue(y, 2); assert.sameValue(z, 3);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: objectKeys": `var n = 0;
for (let { x, y: w, } = { x: 23, y: 7 }; n < 1; ) {
assert.sameValue(x, 23); assert.sameValue(w, 7);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: mixedPlus": `var n = 0;
for (const [a, b] = [1, 'x']; n < 1; ) {
assert.sameValue(a + b, '1x');
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: pastTheEnd": `var n = 0;
for (const [_, x] = []; n < 1; ) {
assert.sameValue(_, undefined); assert.sameValue(x, undefined);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: exhaustedDefault": `var n = 0;
for (const [x = 23] = []; n < 1; ) {
assert.sameValue(x, 23);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: holeDefault": `var n = 0;
for (let [x = 23] = [,]; n < 1; ) {
assert.sameValue(x, 23);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: undefinedDefault": `var n = 0;
for (const [x = 23, y = 4] = [undefined, 0]; n < 1; ) {
assert.sameValue(x, 23); assert.sameValue(y, 0);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: missingKeyDefault": `var n = 0;
for (const { x: y = 33 } = { }; n < 1; ) {
assert.sameValue(y, 33);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: nestedDefault": `var n = 0;
for (const [[x, y, z] = [4, 5, 6]] = []; n < 1; ) {
assert.sameValue(x, 4); assert.sameValue(y, 5); assert.sameValue(z, 6);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: nestedSource": `var n = 0;
for (let [{ x, y, z } = { x: 44, y: 55, z: 66 }] = [{ x: 11, y: 22, z: 33 }]; n < 1; ) {
assert.sameValue(x, 11); assert.sameValue(y, 22); assert.sameValue(z, 33);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: nestedArrayInObject": `var n = 0;
for (const { x: [y], } = { x: [45] }; n < 1; ) {
assert.sameValue(y, 45);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: restIntoPattern": `var n = 0;
for (const [...[x, y, z]] = [3, 4, 5]; n < 1; ) {
assert.sameValue(x, 3); assert.sameValue(z, 5);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: restLength": `var n = 0;
for (let [, ...{ 0: v, 1: w, length: z }] = [7, 8, 9]; n < 1; ) {
assert.sameValue(v, 8); assert.sameValue(w, 9); assert.sameValue(z, 2);
  n += 1;
}
assert.sameValue(n, 1);`,
  "claims and runs: typeErrorNull": `assert.throws(TypeError, function () {
  for (const {} = null; ; ) { return; }
});`,
  "claims and runs: typeErrorNestedUndefined": `assert.throws(TypeError, function () {
  for (let [[x]] = [undefined]; ; ) { return; }
});`,
  "claims and runs: typeErrorNestedNull": `assert.throws(TypeError, function () {
  for (const { w: [x, y] = [4, 5] } = { w: null }; ; ) { return; }
});`,
  "claims and runs: typeErrorDefaultUndefined": `assert.throws(TypeError, function () {
  for (const { w: { x } = undefined } = {}; ; ) { return; }
});`,
  "claims and runs: functionLocal": `function f() { const [a, b = 2] = [1]; return a + b; }
assert.sameValue(f(), 3);`,
  "stays legacy: generatorSource": `function* g() { yield 1; }
var n = 0;
for (const [x] = g(); n < 1; ) {
assert.sameValue(x, 1);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: iterableVariable": `var src = [1, 2];
var n = 0;
for (const [a, b] = src; n < 1; ) {
assert.sameValue(b, 2);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: untypedDefault": `var u;
var n = 0;
for (const [x = 5] = [u]; n < 1; ) {
assert.sameValue(x, 5);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: functionName": `var n = 0;
for (const [fn = function () {}] = []; n < 1; ) {
assert.sameValue(fn.name, 'fn');
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: arrowName": `var n = 0;
for (const { arrow = () => {} } = {}; n < 1; ) {
assert.sameValue(arrow.name, 'arrow');
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: objectPrototypeKey": `var n = 0;
for (const { toString: t } = {}; n < 1; ) {
assert.sameValue(t, Object.prototype.toString);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: arrayPrototypeKey": `var n = 0;
for (const [...{ join }] = [1]; n < 1; ) {
assert.sameValue(typeof join, 'function');
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: restIdentifier": `var n = 0;
for (const [, ...rest] = [1, 2, 3]; n < 1; ) {
assert.sameValue(rest.length, 2);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: spreadSource": `var more = [2];
var n = 0;
for (const [a, b] = [1, ...more]; n < 1; ) {
assert.sameValue(b, 2);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: leafInDefault": `var n = 0;
for (const [a = 1, b = a] = []; n < 1; ) {
assert.sameValue(b, 1);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: nullLeaf": `var n = 0;
for (const [x = 1] = [null]; n < 1; ) {
assert.sameValue(x, null);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: scriptLevel": `const [a, b = 2] = [1];
assert.sameValue(a + b, 3);`,
  "stays legacy: unusedDefaultCall": `var n = 0;
for (const [[] = function () { throw 1; }()] = [[23]]; n < 1; ) {
assert.sameValue(n, 0);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: indexPastTheEnd": `var n = 0;
for (const { 3: a } = [1]; n < 1; ) {
assert.sameValue(a, undefined);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy: objectPrototypePatched": `Object.prototype.zz = 7;
var n = 0;
for (const { zz } = {}; n < 1; ) {
assert.sameValue(zz, 7);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy and runs: constWriteInUpdate": `assert.throws(TypeError, function () {
  for (const [a] = [1]; a < 3; a++) {}
});`,
  "stays legacy and runs: constWriteInBody": `assert.throws(TypeError, function () {
  for (const { a } = { a: 1 }; ; ) { a = 2; }
});`,
  "stays legacy and runs: reassignedLet": `var count = 0;
for (let [i, j] = [0, 6]; i < j; i++, j--) { count += 1; }
assert.sameValue(count, 3);`,
  "stays legacy and runs: wholeArray": `var n = 0;
for (const [a] = [[1, 2]]; n < 1; ) {
assert.sameValue(a.length, 2); assert.sameValue(a[1], 2);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy and runs: wholeObjectWithNull": `var n = 0;
for (const { a } = { a: { b: null } }; n < 1; ) {
assert.sameValue(a.b, null);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy and runs: arrayIteratorPatched": `Array.prototype[Symbol.iterator] = function* () { yield 42; };
var n = 0;
for (const [a] = [1]; n < 1; ) {
assert.sameValue(a, 42);
  n += 1;
}
assert.sameValue(n, 1);`,
  "stays legacy and runs: arrayIteratorDeleted": `delete Array.prototype[Symbol.iterator];
function g() { const [a] = [1]; return a; }
assert.throws(TypeError, g);`,
};

describe("#7106 for-head destructuring over a fresh literal (scripts)", () => {
  itCompletesAsNode(SCRIPTS, TEST262_ASSERT);
});
