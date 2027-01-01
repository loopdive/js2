// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10720: an array whose numbers are mostly int32s has a vector of them, and answers as before for every other number. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { randomWordArrayProgram } from "./helpers/random-array-program.js";
import { answerAndTextOf, engineAnswerOf, hadArrays, POINT } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** How many places make an array that can change and has a vector of int32s. */
function wordArraysIn(source: string): number {
  const { ofWords, wrong } = checkArrays(source.replace("function test", "export function test"), "test();");
  expect(wrong).toEqual([]);
  return ofWords.length;
}

/** Arrays have a form of their own only in a program with constructors (#9115). */
const CONSTRUCTORS = `${POINT} var name = new P(1, 2).who();`;

/** Each of these but the half is no int32, or the one that stands for none in a vector, by operations that give no fraction. */
const VALUES = `
  var one = "x".length, zero = one - one, big = 65536 * one, infinite = big;
  for (var square = 0; square < 6; square++) infinite *= infinite;
  var values = {
    word: 7 * one, least: -32768 * big, most: big * 32768 - 1, above: big * 32768, below: -32768 * big - 1, huge: big * big * big * big,
    negativeZero: zero * -1, nan: zero % zero, half: one / 2, infinite
  };
  function show(a) {
    var out = [];
    for (var i = 0; i < a.length; i++) out.push(a[i] === undefined ? "u" : a[i] === 0 ? (1 / a[i] < 0 ? "-0" : "0") : String(a[i]));
    return out.join();
  }`;

const NAMES = ["word", "least", "most", "above", "below", "huge", "negativeZero", "nan", "infinite"];

async function answersAsEngine(body: string, isOfWords = true): Promise<void> {
  const source = `${CONSTRUCTORS} ${VALUES}\n function test() { ${body} }`;
  const { answer } = await answerAndTextOf(source, "test");
  expect(answer).toBe(engineAnswerOf(source));
  expect(hadArrays()).toBe(true);
  if (isOfWords) expect(wordArraysIn(source)).toBeGreaterThan(0);
}

/** `use` for an array \`a\` with each of the values as \`v\`. */
const withEach = (use: string): string => {
  const uses = NAMES.map((name) => `out.push((function (v) { ${use} })(values.${name}));`);
  return `var out = []; ${uses.join("\n")} return out.join(";");`;
};

describe("#10720 arrays of mostly int32s", TIMEOUT, () => {
  it.each([
    ["a store in the vector", "var a = [1, 2, 3]; a[1] = v; return show(a);"],
    ["a store at the end", "var a = []; a[0] = 1; a[1] = v; a[2] = 3; return show(a);"],
    ["a store behind a gap", "var a = [1]; a[4] = v; a[6] = 2; return show(a) + a[3] + a[5];"],
    ["an int32 in its place again", "var a = [1, 2]; a[1] = v; a[1] = 5; return show(a);"],
    ["undefined in its place", "var a = [1, 2]; a[1] = v; a[1] = undefined; return show(a);"],
    ["a shorter array that grows again", "var a = [1, 2, 3]; a[2] = v; a.length = 1; a[3] = 4; return show(a);"],
    [
      "an element that is taken away",
      "var a = [1, 2]; a.push(v); var p = a.pop(); a.length = 3; return p + ':' + 1 / p + show(a);",
    ],
    ["a longer array", "var a = new Array(3); a[1] = v; a.length = 5; return show(a);"],
    ["elements of a literal", "var a = [v, 1, , v]; a.push(2); return show(a);"],
    ["arguments of Array", "var a = new Array(v, 1); a.push(2); return show(a);"],
    ["compound stores", "var a = [1, 2]; a[0] = v; a[0] += 1; a[1] *= v; a[1]--; return show(a);"],
    [
      "a slice",
      "var a = [1, 2, 3]; var b = a.slice(1); a[2] = v; var c = a.slice(1); c.push(1); b.push(2); return show(b) + show(c);",
    ],
    [
      "concat and spread",
      "var a = [1]; a.push(v); var b = a.concat([2], a), c = [0, ...a, ...a]; b.push(1); c.push(2); return show(b) + show(c);",
    ],
    [
      "searches",
      "var a = [1, 2]; a.push(v); return [a.includes(v), a.indexOf(v), a.includes(undefined), a.indexOf(undefined), a.includes(2), a.indexOf(0), a.includes(0)].join();",
    ],
    ["join", "var a = [1]; a[2] = v; return a.join('/');"],
    [
      "callbacks",
      "var a = [1, 2], out = []; a.push(v); a.forEach(function (e, i) { out.push(i + ':' + e); }); return out.join();",
    ],
    ["for-of", "var a = [1], out = []; a[2] = v; for (var e of a) out.push(e); return out.join();"],
    [
      "a key that is no index",
      "var a = [1]; a[-1] = v; a[0.5] = v; a[NaN] = 3; return show([a[-1], a[0.5]]) + a[NaN] + a.length;",
    ],
    ["a swap", "var a = [1, 2, 3]; a[0] = v; var t = a[0]; a[0] = a[2]; a[2] = t; return show(a);"],
  ])("answers as the engine for %s", async (_, use) => {
    await answersAsEngine(withEach(use));
  });

  it("computes in a loop that only sees int32s, and in the same one with others", async () => {
    await answersAsEngine(`
      function add(a, b, n) { var c = 0; for (var i = 0; i < n; i++) { c += a[i] * 3 + b[i]; b[i] = c & 0xfffffff; c >>= 5; } return c; }
      function fill(n, v) { var a = []; for (var i = 0; i < n; i++) a[i] = (i * 40503) % 65536; if (n > 3) a[3] = v; return a; }
      ${withEach("var a = fill(40, v), b = fill(40, 1); return add(a, b, 40) + ':' + add(b, a, 40) + ':' + add(a, b, 45) + ':' + show(a) + show(b);")}`);
  });

  it("keeps sums above every int32", async () => {
    await answersAsEngine(`
      var f = [1, 1]; for (var i = 2; i < 90; i++) f[i] = f[i - 1] + f[i - 2];
      var s = []; for (var i = 0; i < 90; i++) s.push(f[89 - i] % 1000);
      return show(f) + show(s);`);
  });

  it("gives one array the form of another that it meets", async () => {
    await answersAsEngine(
      `function pick(c) { var a = [1, 2, 3], b = [0.5]; b.push(1.5); a.push(4 * one); return c ? a : b; }
       var x = pick(true), y = pick(false); x[0] = 0.25; y[1] = 3; return show(x) + show(y);`,
      false,
    );
  });

  it.each([3, 14, 34])("answers random program %i as the engine", async (seed) => {
    const source = randomWordArrayProgram(seed, 8);
    const { answer } = await answerAndTextOf(source, "test");
    expect(answer.split("\n")).toEqual(engineAnswerOf(source).split("\n"));
    expect(wordArraysIn(source)).toBeGreaterThan(0);
  });

  it.each([
    ["none for a product that is an int32", "(x & 1023) * (i & 1023) + 1", false],
    ["one for a product that can be -0", "x * (i & 1023)", true],
    ["one for a product that can be too large", "(x | 0) * (i & 1023) + 1", true],
  ])("tests a stored number: %s", async (_, value, isTested) => {
    const source = `${CONSTRUCTORS}
      function fill(x, n) { var a = [1, 2]; for (var i = 0; i < n; i++) a[i] = ${value}; return a; }
      function test() { var i = "x".length; return fill(5 * i, 6).join() + fill(-i, 5).join() + fill(-i, 1 / fill(-i, 5)[0] < 0 ? 3 : 4).length; }`;
    const { answer, text } = await answerAndTextOf(source, "fill");
    expect(answer).toBe(engineAnswerOf(source));
    expect(wordArraysIn(source)).toBeGreaterThan(0);
    expect(hadArrays()).toBe(true);
    // V8 leaves out a comparison of a value with itself, and one with the mark of a hole is about undefined.
    const others = text.replace(/local\.(?:get|tee) (\S+)\s+local\.get \1\s+i64\.eq|i64\.const \d+\s+i64\.eq/g, "");
    expect(/i64\.eq/.test(others)).toBe(isTested);
  });

  it("prints it", async () => {
    await answersAsEngine(
      `var a = [1, 2]; a[2] = values.half; a.push(values.above); return JSON.stringify([a.length, a[2], a[3]]);`,
      false,
    );
  });
});

describe("#10720 which arrays are of int32s", TIMEOUT, () => {
  it.each([
    ["indexes of callbacks", "var a = []; [5, 6].forEach(function (e, i) { a.push(i * 2); }); return a.join();"],
    ["lengths", "var a = [], b = [0.5]; a.push(b.push(1.5)); a.push(b.length, +a[0]); return a.join();"],
  ])("knows %s", async (_, body) => {
    const source = `${CONSTRUCTORS} function test() { ${body} }`;
    expect((await answerAndTextOf(source, "test")).answer).toBe(engineAnswerOf(source));
    expect(wordArraysIn(source)).toBeGreaterThan(0);
  });

  it.each([
    ["fractions", "var a = []; for (var i = 0; i < 9; i++) a[i] = i / 4; return a.join();"],
    ["results of >>>", "var a = []; for (var i = 0; i < 9; i++) a[i] = (i * 0x9e3779b1) >>> 0; return a.join();"],
    ["roots", "var a = []; for (var i = 0; i < 9; i++) a.push(Math.sqrt(i)); return a.join();"],
  ])("keeps doubles for %s", async (_, body) => {
    const source = `${CONSTRUCTORS} function test() { ${body} }`;
    expect((await answerAndTextOf(source, "test")).answer).toBe(engineAnswerOf(source));
    expect(wordArraysIn(source)).toBe(0);
  });
});

describe("#10720 a number that is mostly an int32", TIMEOUT, () => {
  it.each([
    ["methods", "Number.prototype.twice = function () { return 't' + this * 2; };", "n.twice() + (n * 3).twice()"],
    ["values", "Number.prototype.kind = new P(7, 8);", "n.kind.who()"],
  ])("has the %s that the program gives all numbers", async (_, change, read) => {
    const source = `${CONSTRUCTORS} ${change} function test() { var a = [1, 2, 3], n = a.length + 1; return ${read}; }`;
    expect((await answerAndTextOf(source, "test")).answer).toBe(engineAnswerOf(source));
  });
});
