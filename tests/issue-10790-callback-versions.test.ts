// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10790: a function whose loop calls a parameter has a version for the function literal that a call passes for it. The
 * version gets what the literal captures, and calls its code directly.
 */
import { describe, expect, it } from "vitest";
import { compiled, engineAnswerOf, run } from "./helpers/sealed-programs.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

/** The functions are too big and too often called to be copied into their callers. */
const HELPERS = `
class Known {} new Known();
function show(v) { return v === 0 && 1 / v < 0 ? "-0" : typeof v + String(v); }
function each(list, f) { for (let k = 0; k < list.length; k++) f(list[k], k, list); }
function map(list, f) { const made = []; for (let k = 0; k < list.length; k++) made.push(f(list[k], k)); return made; }
function reduce(list, f, init) { let acc = init; for (let k = 0; k < list.length; k++) acc = f(acc, list[k]); return acc; }
function twice(list, f, g) { let s = 0; for (let k = 0; k < list.length; k++) s += f(list[k]) * g(list[k]); return s; }
function text(list) { let s = ""; for (let k = 0; k < list.length; k++) s += show(list[k]) + ","; return s; }
const N = [1, 2.5, -0, 7];`;

/** The bodies of functions. */
const PASSED: readonly (readonly [name: string, body: string])[] = [
  ["no captures", "return reduce(N, (a, b) => a + b, 0);"],
  ["elements that are undefined", "return reduce([1, undefined, 3], (a, b) => a + b, 0);"],
  ["elements of several kinds", "return reduce([1, '2', null, true, 4], (a, b) => a + b, 0);"],
  ["holes", "return text(map([1, , 3], (x) => x));"],
  ["a constant captured", "const by = N.length; return text(map(N, (x) => x * by));"],
  [
    "a variable that the literal writes",
    "let s = 0, n = 0; each(N, (x, k) => { s += x * k; n++; }); return s + ':' + n;",
  ],
  [
    "a variable that both write",
    "let s = 1; each(N, (x) => { s = s * 2 + x; }); s++; each(N, (x) => { s -= x; }); return s;",
  ],
  ["two functions with one variable", "let s = 0; const get = () => s; each(N, (x) => { s += x; }); return get() + s;"],
  [
    "fewer and more parameters",
    "let n = 0; each(N, () => { n++; }); each(N, (x, k, l, m) => { n += k + l.length + (m === undefined); }); return n;",
  ],
  [
    "a default and a rest",
    "let s = ''; each([undefined, 1], (x = 5) => { s += x; }); each(N, (...all) => { s += all.length; }); return s;",
  ],
  ["arguments and this", "let s = ''; each(N, function () { s += arguments.length + typeof this; }); return s;"],
  ["its own name", "let s = 0; each([3, 4], function down(x) { s += x; if (x > 0) down(x - 1); }); return s;"],
  [
    "an exception",
    "let s = 0; try { each(N, (x) => { s += x; if (x > 2) throw new Error('at ' + x); }); } catch (e) { return e.message + s; }",
  ],
  ["one inside of another", "let n = 0; each(N, (x) => { each(N, (y) => { n += x * y; }); }); return n;"],
  ["literals in a loop", "let s = ''; for (let i = 0; i < 3; i++) each(N, (x) => { s += x * i; }); return s;"],
  [
    "one of two literals",
    "let s = 0; const add = (x) => { s += x; }, sub = (x) => { s -= x; }; each(N, s === 0 ? add : sub); each(N, sub); return s;",
  ],
  [
    "one literal for two calls",
    "let s = 0; const add = (x) => { s += x; }; each(N, add); each([5, 6], add); return s;",
  ],
  [
    "a local function",
    "const local = (l, f) => { let s = 0; for (let k = 0; k < l.length; k++) s += f(l[k]); return s; }; return local(N, (x) => x * 2);",
  ],
  [
    "a local function with captures",
    "let n = 0; function local(l, f) { for (let k = 0; k < l.length; k++) { n++; f(l[k]); } } local(N, (x) => { n += x; }); return n;",
  ],
  [
    "a local function that calls itself",
    "function local(l, f, d) { let s = 0; for (let k = 0; k < l.length; k++) s += f(l[k]); return d ? s + local(l, (x) => x * d, d - 1) : s; } return local(N, (x) => x, 3);",
  ],
  [
    "two literals for one call",
    "const two = twice(N, function (x) { return x + arguments.length; }, (x) => x * 2); return two + twice(N, (x) => x, (x) => -x);",
  ],
  ["a list that grows", "const l = [1, 2]; each(l, (x) => { if (l.length < 6) l.push(x + 2); }); return text(l);"],
];

/** Functions that do more with their parameter than to call it, or are called in other ways too. */
const OTHERS = `
class Known {} new Known();
let kept;
function keeps(list, f) { kept = f; for (let k = 0; k < list.length; k++) f(list[k]); }
function names(list, f) { let s = f.name + f.length; for (let k = 0; k < list.length; k++) s += f(list[k]); return s; }
function changes(list, f) { let s = 0; for (let k = 0; k < list.length; k++) { s += f(list[k]); if (k === 0) f = (x) => x * 100; } return s; }
function hands(list, f) { let s = 0; for (let k = 0; k < list.length; k++) s += f(list[k], f); return s; }
function repeats(list, f, n) { let s = 0; for (let k = 0; k < list.length; k++) s += f(list[k]); return n > 0 ? s + repeats(list, f, n - 1) : s; }
function reads(list, f) { let s = 0; for (let k = 0; k < arguments[0].length; k++) s += arguments[1](list[k]) + f(1); return s; }
function* yields(list, f) { for (let k = 0; k < list.length; k++) yield f(list[k]); }
async function awaits(list, f) { let s = 0; for (let k = 0; k < list.length; k++) s += f(list[k]); return s; }
function each(list, f) { for (let k = 0; k < list.length; k++) f(list[k], k, list); }
function whole(list, f) { let s = 0; for (let k = 0; k < list.length; k++) s += f(list[k]); return s; }
const N = [1, 2.5, 7];
function test() {
  const by = N.length, out = [];
  keeps(N, (x) => { out.push(x * by); }); kept(9);
  out.push(names(N, (x) => x + by), changes(N, (x) => x + by), hands(N, (x, f) => x + typeof f), repeats(N, (x) => x + by, 2));
  out.push(reads(N, (x) => x + by), [...yields(N, (x) => x + by)].join());
  awaits(N, (x) => { out.push(x); return x; });
  for (const f of [whole, repeats]) out.push(f(N, (x) => x + by, 1));
  out.push(whole.call(null, N, (x) => x - by), whole(N, String), whole(N, by > 1 ? (x) => -x : Math.abs));
  try { whole(N, class { constructor(x) { out.push(x); } }); } catch (e) { out.push(e instanceof TypeError); }
  try { each(N, class { constructor(x) { out.push(x); } }); } catch (e) { out.push(e instanceof TypeError); }
  each(N, function (x) { "use strict"; out.push(this === undefined, new.target === undefined, x); });
  each(N, function (x) { out.push(typeof this, x); });
  each(N, ({ y } = {}) => { out.push(y); });
  try { whole(N, by); } catch (e) { out.push(e instanceof TypeError); }
  try { whole(N); } catch (e) { out.push(e instanceof TypeError); }
  return out.join("|");
}`;

const PROGRAM = `${HELPERS}
${PASSED.map(([, body], i) => `function case${i}() { ${body} }`).join("\n")}
function test() { return [${PASSED.map((_, i) => `case${i}()`).join(", ")}].join("\\n"); }`;

describe("#10790 versions for callbacks", { timeout: 240_000 }, () => {
  it.each(["standalone", "linear"])("answers what the JS engine does (%s)", async (target) => {
    const given = (await run(PROGRAM, "real", { target })).answer.split("\n");
    const expected = engineAnswerOf(PROGRAM).split("\n");
    expect(PASSED.flatMap(([name], i) => (given[i] === expected[i] ? [] : [[name, given[i], expected[i]]]))).toEqual(
      [],
    );
  });

  it.each(["standalone", "linear"])("answers for functions that do more with it (%s)", async (target) => {
    expect((await run(OTHERS, "real", { target })).answer).toBe(engineAnswerOf(OTHERS));
  });

  /** The versions of functions that a program has whose `test` is `body`. */
  const versionsIn = async (body: string, helper = ""): Promise<string[]> => {
    const source = `${HELPERS}\n${helper}\nfunction test() { ${body} }`;
    const { wat } = await compiled(source, "real", { emitWat: true });
    return watFunctionNames(wat).filter((name) => name.endsWith("$caller"));
  };

  // (#10847) A function that gets one literal only calls its code directly in any case.
  it("each of several literals has a version of its own", async () => {
    const body =
      "let s = 0; each(N, (x) => { s += x; }); each(N, (x) => { s -= x * 2; }); return reduce(N, (a, b) => a + b, s) - reduce(N, (a, b) => a * b, 1);";
    const versions = await versionsIn(body);
    expect(versions.map((name) => name.replace(/__.*/, "")).sort()).toEqual(["each", "each", "reduce", "reduce"]);
  });

  it.each(["big", "wrap"])("few versions of a big function (%s)", async (called) => {
    const steps = Array.from({ length: 24 }, (_, i) => `t += show(list[k] + ${i});`).join(" ");
    const big = `function big(list, f) { let t = ""; for (let k = 0; k < list.length; k++) { f(list[k]); ${steps} } return t; }`;
    const calls = Array.from({ length: 40 }, (_, i) => `s += ${called}(N, (x) => { s += x * ${i}; });`).join(" ");
    const helpers = `${big} function wrap(list, f) { return big(list, f); }`;
    const versions = (await versionsIn(`let s = ""; ${calls} return s;`, helpers)).filter((name) =>
      name.startsWith("big"),
    );
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.length).toBeLessThan(40);
  });

  it("a literal that is used elsewhere too has none", async () => {
    expect(
      await versionsIn("let s = 0; const add = (x) => { s += x; }; const l = [add]; each(N, l[0]); return s;"),
    ).toEqual([]);
  });
});
