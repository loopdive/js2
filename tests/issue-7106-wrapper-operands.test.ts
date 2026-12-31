// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — operators on `new Boolean/Number/String(x)`, `null` and `undefined`: ToPrimitive with the hint `number`, or
// `default` for `+` and `==`. Every answer is Node's.

import { describe, expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";
import { runModuleInit } from "./helpers/ambient-intrinsic-probe.js";

const WRAPPERS = ["new Number(2)", 'new String("12")', "new Boolean(true)"];
const OTHERS = ["1.5", "undefined", "null", "new Number(3)", 'new String("2")'];
const RELATIONAL = ["<", "<=", ">", ">="];
const NUMERIC = ["-", "*", "/", "%", "&", "|", "^", "<<", ">>", ">>>"];
const OPERATORS = [...RELATIONAL, ...NUMERIC, "+", "==", "!="];

const CASES = WRAPPERS.flatMap((wrapper) =>
  OTHERS.flatMap((other) =>
    OPERATORS.flatMap((operator) => [`${wrapper} ${operator} ${other}`, `${other} ${operator} ${wrapper}`]),
  ),
);

/** `if (<expression> is not what node answers) throw`, with node's answer as a literal (NaN by self-inequality). */
function check(expression: string): string {
  const expected = new Function(`return ${expression};`)() as unknown;
  const label = JSON.stringify(expression);
  if (typeof expected === "number" && Number.isNaN(expected)) {
    return `if ((${expression}) === (${expression})) { throw ${label}; }`;
  }
  const literal = typeof expected === "number" ? String(expected) : JSON.stringify(expected);
  return `if ((${expression}) !== ${literal}) { throw ${label}; }`;
}

describe("#7106 fresh-wrapper operator operands", () => {
  it("each operator with each pair of operands", async () => {
    expect(await runModuleInit(CASES.map(check).join("\n"), { fileName: "operands.js" })).toEqual({
      threw: false,
    });
  });

  it("inside functions", async () => {
    const { js2, node } = await allAnswers(
      `export function lt() { return new Number(5) < 1.5; }
      export function mixed() { return 1 - new String("4") * new Boolean(true); }
      export function plus() { return (new String("1") + 2) === "12"; }
      export function nullRead() { return (null - 1) + (2 >>> null) + (null < 1 ? 10 : 0); }`,
    );
    expect(js2).toEqual(node);
  });

  const OTHER_PAIRS: Record<string, string> = {
    stringNumber: `"1" < 1`,
    booleanDivide: "true / 1",
    nullPlus: "null + 1",
    stringNull: `"a" < null`,
    stringBitwise: `"1" & 1`,
    wrapperStrict: "new Number(1) === 1",
    wrapperIdentity: "new Number(1) == new Number(1)",
    wrapperString: 'new Boolean(true) == "1"',
    wrapperArgument: "new Number(true) < 1",
    voidPlus: "void 0 + 2",
    compareAnd: "(0.5 < 1) & 1",
    objectMinus: "({ a: 1 }) - 1",
    arrayTimes: "[1] * 2",
  };
  it("other pairs of operands", async () => {
    const { js2, node } = await allAnswers(
      Object.entries({ ...OTHER_PAIRS, mixedConcat: '"x" + 1' })
        .map(([name, expression]) => `export function ${name}() { return ${expression}; }`)
        .join("\n"),
    );
    expect(js2).toEqual(node);
  });

  const SUMS_IN_USE: Record<string, string> = {
    local: 'var r = new String("ab") + new Number(1); return typeof r === "string" ? r.length : -1;',
    write: 'var r = ""; r = new String("a") + "b"; return r.length;',
    compound: "var t = 1; t += new Number(1) + 1; return t;",
    stringRelational: 'return (new String("1") + 1) < "2" ? 1 : 0;',
    method: 'return (new String("ab") + 1).charCodeAt(0);',
    typeofRead: 'return typeof (new String("ab") + new Number(1)) === "string" ? 1 : -1;',
    notRead: 'return !(new String("") + "") ? 1 : 0;',
    numericRead: "return (new Number(1) + 1) - 2;",
    equalityRead: 'return (new String("1") + 1) === "11" ? 1 : 0;',
  };
  it("a sum of a wrapper in each use", async () => {
    const { js2, node } = await allAnswers(
      Object.entries(SUMS_IN_USE)
        .map(([name, body]) => `export function ${name}() { ${body} }`)
        .join("\n"),
    );
    expect(js2).toEqual(node);
  });

  it("a comparison under a bitwise operator", async () => {
    const { js2, node } = await allAnswers(
      ["(k < 1) | 0", "(k < 1) ^ 0", "((k < 1) + (k < 2)) | 0"]
        .map((expression, index) => `export function f${index}() { var k = 0.5; return ${expression}; }`)
        .join("\n"),
    );
    expect(js2).toEqual(node);
  });

  // The hint follows the operator, and a user method is observed.
  const PROBES: Record<string, string> = {
    toNumericOrder: `var n = 0;
      Number.prototype.valueOf = function () { n++; return Symbol(); };
      function sub() { return new Number(1) - new Number(2); }
      try { sub(); } catch (e) {}
      if (n !== 1) { throw "#toNumericOrder"; }`,
    provenNumberEquality: `function eq() { return new Number(4) == 2 * 2; }
      if (eq() !== true) { throw "#provenNumberEquality"; }`,
    // A wrapper `+` adds dynamically, so an enclosing `+` takes the carrier too.
    nestedAdd: `function nested() { return ("x" + (new String("1") + "1") + ("1" + new String("2"))) === "x1112"; }
      if (nested() !== true) { throw "#nestedAdd"; }`,
    toPrimitiveHint: `Number.prototype[Symbol.toPrimitive] = function (hint) { return hint === "number" ? 1 : 2; };
      function check() {
        if ((new Number(5) < 1.5) !== true) { throw "#lt"; }
        if ((new Number(5) * 3) !== 3) { throw "#mul"; }
        if ((new Number(5) + 0) !== 2) { throw "#plus"; }
        if ((new Number(5) == 2) !== true) { throw "#eq"; }
        return 1;
      }
      check();`,
    valueOf: `function sub() { return new Number(1) - 1; }
      function rel() { return new Number(1) < 3; }
      function band() { return new Number(6) & 3; }
      function relStr() { return new String("5") > 3; }
      Number.prototype.valueOf = function () { return 10; };
      String.prototype.valueOf = function () { return "1"; };
      if (sub() !== 9 || rel() !== false || band() !== 2 || relStr() !== false) { throw "#valueOf"; }`,
  };
  it.each(Object.entries(PROBES))("%s", async (_, source) => {
    expect(await runModuleInit(source, { fileName: "issue-7106-wrapper-operands.js" })).toEqual({
      threw: false,
    });
  });
});
