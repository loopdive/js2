// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10748: a function whose loop has less to do for the constant numbers of a call has a version for them, and an index
 * that is a multiple of a number from in front of the loop is computed in integers.
 */
import { describe, expect, it } from "vitest";
import { compiled, engineAnswerOf, run } from "./helpers/sealed-programs.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

/** The solver of Octane's NavierStokes, on a grid whose rows are as long as `Grid` is told. */
const GRID = `
function Grid(width, height, rowSize) {
  this.width = width; this.height = height; this.rowSize = rowSize;
  this.x = new Array(80); this.x0 = new Array(80);
  for (var i = 0; i < 80; i++) { this.x[i] = i / 7; this.x0[i] = 3 - i; }
}
Grid.prototype.solve = function (x, x0, a, c) {
  var width = this.width, height = this.height, rowSize = this.rowSize;
  for (var k = 0; k < 3; k++)
    for (var j = 1; j <= height; j++) {
      var lastRow = (j - 1) * rowSize, currentRow = j * rowSize, nextRow = (j + 1) * rowSize;
      var lastX = x[currentRow]; ++lastRow;
      for (var i = 1; i <= width; i++)
        lastX = x[currentRow] = (x0[++currentRow] + a * (lastX + x[currentRow] + x[++lastRow] + x[++nextRow])) / c;
    }
};
function show(v) { return v === 0 && 1 / v < 0 ? "-0" : String(v); }
Grid.prototype.text = function () {
  var s = ""; for (var i = 0; i < this.x.length; i++) s += show(this.x[i]) + ","; return s;
};
`;

const solved = (constants: string, before = "", size = "6, 6, 8"): string =>
  `(function () { var g = new Grid(${size}); ${before} g.solve(g.x, g.x0, ${constants}); return g.text(); })()`;

/** Answers of `solve` that a version must not change. */
const SOLVED: Readonly<Record<string, string>> = {
  "constants that fold": solved("1, 4"),
  "constants of a second call": solved("0.5, 3"),
  "a divisor of 1": solved("1, 1"),
  "a factor of 0": solved("0, 1"),
  "a factor of -0": solved("-0, 1"),
  "a factor of -1": solved("-1, 1"),
  "a divisor of 0": solved("1, 0"),
  NaN: solved("NaN, 1"),
  "elements that are NaN and -0": solved("1, 4", "g.x[9] = NaN; g.x0[20] = -0; g.x[20] = -0;"),
  "an element that is undefined": solved("1, 4", "g.x[9] = undefined;"),
  "an element that is a text": solved("1, 4", "g.x[9] = '5'; g.x0[12] = '1';"),
  "rows of a fraction": solved("1, 4", "", "6, 6, 2.5"),
  "rows of NaN": solved("1, 4", "", "6, 6, NaN"),
  "rows of -0": solved("1, 4", "", "6, 2, -0"),
  "rows past int32": solved("1, 4", "", "3, 3, 4294967296"),
  "rows of the least int32": solved("1, 4", "", "3, 3, -2147483648"),
  "rows of a negative length": solved("1, 4", "", "3, 3, -8"),
  "rows that are undefined": solved("1, 4", "", "3, 3, undefined"),
  "rows that leave the array": solved("1, 4", "", "6, 12, 8"),
};

/** `x * 1` and `x / 1` are x, whatever x is. */
const FOLDED = `
function scaled(list, by, over) {
  var s = "", n = 0;
  for (var i = 0; i < list.length; i++) { n = (list[i] + n) * by / over; s += show(n) + show(by * list[i]) + show(list[i] / over) + ","; }
  return s;
}
function lists() { return [[1, 2.5, -0], [-0, -0], [NaN, 1], [Infinity, -Infinity], [undefined, 3], [5e-324, 1e308, 1e308]]; }
`;

const inTurn = (list: string, call: string): string => `${list}.map(function (l) { return ${call}; }).join("|")`;
const FOLDS: Readonly<Record<string, string>> = {
  "x * 1 / 1": inTurn("lists()", "scaled(l, 1, 1)"),
  "x * 1 / 2": inTurn("lists()", "scaled(l, 1, 2)"),
  "x * -1 / 1": inTurn("lists()", "scaled(l, -1, 1)"),
  "x * -0 / 1": inTurn("lists()", "scaled(l, -0, 1)"),
};

/** Local functions with a loop that call each other with constants, and share what they capture. */
const LOOP = "for (var i = 0; i < l.length; i++) s = (s + l[i]) * k;";
const RECURSIVE: Readonly<Record<string, string>> = {
  "a local function that calls itself": `(function () {
    function sum(l, k, n) { var s = 0; ${LOOP} return n === 0 ? s : s + sum(l, 1, n - 1); }
    return sum([1, 2], 2, 3); })()`,
  "one that captures a list and a counter": `(function () {
    var l = [1, 2, 3], calls = 0;
    function sum(k, n) { var s = 0; calls++; ${LOOP} return n === 0 ? s : s + sum(1, n - 1); }
    return sum(2, 3) + "," + calls; })()`,
  "two that call each other": `(function () {
    function even(l, k, n) { var s = 0; ${LOOP} return n === 0 ? s : s + odd(l, 1, n - 1); }
    function odd(l, k, n) { var s = 1; ${LOOP} return n === 0 ? s : s + even(l, 1, n - 1); }
    return even([1, 2], 2, 5) + "," + odd([3], 3, 4); })()`,
  "one that calls another": `(function () {
    function twice(x) { calls++; for (var i = 0; i < 1; i++) x += x; return x; }
    function sum(l, k) { var s = 0; ${LOOP} return twice(s) + (s > 1e9 ? twice(k) : 0); }
    var calls = 0;
    return sum([1, 2], 2) + sum([3, 4], 1) + "," + calls; })()`,
};

/** The factor `b[1]` is read again in each turn, as the loop writes to `b`. */
const WRITTEN_FACTOR = `function P(w) { this.w = w; } var GP;
function l(a, b, o, n) { var s = 0; for (var i = 0; i < n; i++) { s = s + a[i * b[1]]; b[0] = i; } return s + "|" + a.join() + o.w + b[0]; }
function early() { try { return l([1], [1], GP, 1); } catch (e) { return "early"; } }
var EA = early();
function test() { return EA + l([1.5, 2, 3, 4], [1, 2], new P(1), 2); }`;

const programOf = (answers: Readonly<Record<string, string>>): string => `${GRID}${FOLDED}
function test() { return [${Object.values(answers).join(",\n")}].join("\\n"); }`;

describe("#10748 constant arguments", { timeout: 240_000 }, () => {
  it.each([
    ["the solver", SOLVED],
    ["products and quotients", FOLDS],
    ["local functions", RECURSIVE],
  ])("%s answers what the JS engine does", async (_, answers) => {
    const source = programOf(answers);
    const [given, expected] = [(await run(source)).answer.split("\n"), engineAnswerOf(source).split("\n")];
    expect(Object.keys(answers).filter((_name, i) => given[i] !== expected[i])).toEqual([]);
  });

  it("a factor that the loop writes is read in each turn", async () => {
    expect((await run(WRITTEN_FACTOR)).answer).toBe(engineAnswerOf(WRITTEN_FACTOR));
  });

  /** How many products the solver has and each of its versions, for these calls of it. */
  const productsFor = async (...constants: string[]): Promise<number[]> => {
    const calls = constants.map((each) => `g.solve(g.x, g.x0, ${each});`).join(" ");
    const source = `${GRID}\nfunction test() { var g = new Grid(2, 2, 2), n = g.x0[1]; ${calls} return g.text(); }`;
    const { wat } = await compiled(source, "real", { emitWat: true });
    const versions = watFunctionNames(wat).filter((name) => name.endsWith("$constant"));
    return [versions[0]?.replace("$constant", "") ?? "", ...versions]
      .filter((name) => name !== "")
      .map((name) => watFunction(wat, name).split("f64.mul").length - 1);
  };

  it("a version for the call whose constant saves a product", async () => {
    const [all, ofVersion] = await productsFor("1, 4", "n, n");
    expect(ofVersion).toBeLessThan(all!);
  });

  it("one version, for the first constants that save something", async () => {
    expect(await productsFor("0.5, 4", "1, 3", "1, 1", "n, n")).toHaveLength(2);
  });

  it.each([
    ["for constants that save nothing", "0.5, 4"],
    ["without constants", "n, 2 * n"],
  ])("no version %s", async (_, constants) => {
    expect(await productsFor(constants, "n, n")).toEqual([]);
  });
});
