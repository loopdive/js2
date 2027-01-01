// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10111, #10997) Code on two arrays of numbers, and the calls that show what it answers and leaves behind. */
import { expect } from "vitest";
import { annotateIr } from "../../scripts/annotate-ir.mts";
import { type SeededPick, seededPick } from "./seeded-pick.js";
import { engineAnswerOf, run } from "./sealed-programs.js";

/** The arrays are proven to hold numbers and holes only, so the loops read them as vectors. */
const SHOW = `
function show(v) { return v === 0 && 1 / v < 0 ? "-0" : String(v); }
function text(a) { if (!a) return "none"; var s = a.length + ":"; for (var i = 0; i < a.length && i < 20; i++) s += show(a[i]) + ","; return s; }
function Numbers(list) { this.array = new Array(); for (var i = 0; i < list.length; i++) this.array[i] = +list[i]; }
function numbers(list) { return new Numbers(list).array; }
function withHoles(list) { var a = numbers(list); a[a.length + 2] = 9; return a; }
`;

/** Runs `code` as `(a, b, n, i, j)` with arrays and starts. */
export interface ArrayCode {
  readonly code: string;
  readonly calls: readonly string[];
  /** Why there is no copy is up to the test. */
  readonly hasNoCopy?: true;
}

export const A = "numbers([-2, -0.5, 1, 2.5, 4, 5.5, 7, 8.5])";
export const B = "numbers([7, 6, 5, 4, 3, 2, 1, -0])";
export const USUAL = `${A}, ${B}, 6, 0, 0`;
const STARTS = [
  "0, 0",
  "-1, 2",
  "0.5, 0",
  "-0, 1",
  "1073741822, 0",
  "1073741824, 0",
  "-1073741825, 0",
  "NaN, 0",
  "5, 0",
];
export const EVERYWHERE = [
  ...STARTS.map((starts) => `${A}, ${B}, 6, ${starts}`),
  `null, ${B}, 0, 0, 0`,
  `null, ${B}, 3, 0, 0`,
  `${A}, undefined, 3, 0, 0`,
  `withHoles([1, 3, 4]), ${B}, 6, 0, 0`,
  `numbers([1, 2]), numbers([3]), 5, 0, 0`,
  `numbers([1, NaN, Infinity]), ${B}, 3, 0, 0`,
];

const callIn = (name: string, call: string): string =>
  call.startsWith("SAME, ")
    ? `(function (a) { return call_${name}(a, a, ${call.slice(6)}); })(${A})`
    : `call_${name}(${call})`;

const programOf = ({ code, calls }: ArrayCode, name: string): string => `
function ${name}(a, b, n, i, j) { ${code} return show(i) + "|" + show(j); }
function call_${name}(a, b, n, i, j) {
  var answer; try { answer = ${name}(a, b, n, i, j); } catch (e) { answer = e instanceof TypeError ? "TypeError" : "other"; }
  return answer + "|" + text(a) + "|" + text(b);
}
function p_${name}() { return [${calls.map((call) => callIn(name, call)).join(",\n")}].join("\\n"); }`;

const sourceOf = (
  cases: readonly ArrayCode[],
): string => `${SHOW}\n${cases.map((each, i) => programOf(each, `code${i}`)).join("\n")}
function test() { return [${cases.map((_, i) => `p_code${i}()`).join()}].join("\\n"); }`;

/** The pieces of code whose IR does not contain `copy`. */
export function withoutCopy(cases: readonly ArrayCode[], copy: string): readonly string[] {
  const ir = annotateIr("main.js", `${sourceOf(cases)}\nexport function start() { return test().length; }`);
  const functions = ir.split(/^function code\d+/m).slice(1);
  const hasCopy = functions.map((each) => each.slice(0, each.indexOf("\nfunction call_")).includes(copy));
  return cases.filter((_, i) => !hasCopy[i]).map(({ code }) => code);
}

/** Expects the answers of the JS engine. */
export async function agree(cases: readonly ArrayCode[]): Promise<void> {
  const source = sourceOf(cases);
  const [answers, expected] = [(await run(source)).answer.split("\n"), engineAnswerOf(source).split("\n")];
  const calls = cases.flatMap(({ code, calls: each }) => each.map((call) => `${code} (${call})`));
  expect(answers.length).toBe(expected.length);
  expect(calls.filter((_, i) => answers[i] !== expected[i])).toEqual([]);
}

/** Code of random reads and stores, which `around` puts together. The same seed gives the same. */
export function randomArrayCode(
  count: number,
  seed: number,
  around: (statements: string, pick: SeededPick) => string,
): ArrayCode[] {
  const pick = seededPick(seed);
  const key = () =>
    pick(["i", "j", "k", "i + 1", "j - 1", "i + j", "(x | 0)", "(x & 3)", "(a.length - 1 & k)", "++i", "j++", "i * 2"]);
  const term = () =>
    pick([
      () => `a[${key()}]`,
      () => `b[${key()}]`,
      () => "x",
      () => "k",
      () => "(b.length & 3)",
      () => pick(["0.5", "2", "-1"]),
    ])();
  const sum = () => `${term()} ${pick(["+", "-", "*"])} ${term()}`;
  const store = () => `${pick(["a", "b"])}[${key()}] ${pick(["=", "=", "+=", "-="])} ${sum()};`;
  const step = () => `x = ${sum()};`;
  const statement = () =>
    pick([
      store,
      store,
      step,
      () => `if (x ${pick(["<", ">"])} ${term()}) ${pick([store, step])()}`,
      () => pick(["i++;", "j--;", "j += 2;"]),
    ])();
  return Array.from({ length: count }, () => {
    const statements = Array.from({ length: pick([1, 2, 3, 4, 5]) }, statement).join(" ");
    return {
      code: `var x = ${pick(["0", "1.5", "a[0]"])}; ${around(statements, pick)} b[0] = x;`,
      calls: [
        USUAL,
        `${A}, ${B}, ${pick([0, 1, 2, 3, 4, 5, 6, 7, 8])}, ${pick([-1, 0, 1, 2])}, ${pick([-1, 0, 1, 2, 3, 4, 5, 6, 7])}`,
        "SAME, 5, 1, 2",
        "SAME, 7, 0, 7",
        `withHoles([1, 3e9, 4]), ${A}, 6, 0, 1`,
      ],
    };
  });
}
