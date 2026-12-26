// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9569, #9639) Calls functions with every pair of values of all kinds, next to the JS engine: a version of a function
// for some values has to be left alone by all others.
import { describe, expect, it } from "vitest";
import { runAll, type VectorProgramTarget } from "./number-vector-programs.js";
import { expected } from "./prepared-program-answers.js";

/** What the functions get. `log` shows when and how often a value is converted. */
const values = (more: string) => `
let log = "";
const valued = { valueOf() { log += "v"; return 3; }, toString() { log += "s"; return "4"; } };
const throwing = { valueOf() { throw new RangeError("no number"); } };
const values = [5, 0, -0, 2.5, -7, NaN, Infinity, 4294967301, ${more} "", "abc", "12", "a b  c", true, false, null, undefined,
  valued, throwing, [3], ["x", "y", "z"], { length: 2 }, function named(a, b) {}];
`;

/** The answer of \`f\` for every pair of values, as a number. */
const DIGEST = `
function shown(value) {
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : "n" + value;
  if (typeof value === "string") return "s" + value;
  return typeof value + (typeof value === "object" && value !== null ? values.indexOf(value) : "");
}
function answers(f) {
  let text = "";
  for (let i = 0; i < values.length; i++)
    for (let j = 0; j < values.length; j++) {
      log = "";
      let answer;
      try { answer = shown(f(values[i], values[j])); } catch (error) { answer = "threw " + error.name; }
      text += answer + log + ";";
    }
  return text;
}
function digest(text) {
  let sum = 7;
  for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) % 1000000007;
  return sum;
}
`;

type Functions = Readonly<Record<string, string>>;

/** Each `f` in a function of its own. */
const inFunctions = (functions: Functions): string =>
  Object.values(functions)
    .map((code, at) => `const f${at} = (() => { ${code}\nreturn f; })();\n${entry(at)}`)
    .join("");

/** The same functions as declarations of the module. */
const inModule = (functions: Functions): string =>
  Object.values(functions)
    .map((code, at) => `${code.replaceAll(/\b([fg]|seen)\b(?=[ (*;=])/g, `$1${at}`)}\n${entry(at)}`)
    .join("");

const entry = (at: number): string => `export function r${at}() { return digest(answers(f${at})); }\n`;

/**
 * The functions `f(a, b)` of `functions`, by what is special about them, have to answer what the JS engine does. `more`
 * are numbers that they get beside the values that all functions get.
 */
export function describeEveryValue(title: string, functions: Functions, more: readonly string[] = []): void {
  const start = values(more.map((number) => `${number}, `).join("")) + DIGEST;
  describe.each<VectorProgramTarget>(["standalone", "linear"])(`${title} on %s`, (target) => {
    it.each([
      ["in a function of their own", inFunctions],
      ["in the module", inModule],
    ])(
      "answers as the engine does for every kind of value, %s",
      async (_, place) => {
        const program = start + place(functions);
        const titles = Object.keys(functions);
        const names = titles.map((_, at) => `r${at}`);
        const { values: answers } = await runAll(program, names, target);
        const byTitle = (all: readonly unknown[]) => Object.fromEntries(titles.map((each, at) => [each, all[at]]));
        expect(byTitle(answers)).toEqual(byTitle(names.map((name) => expected(program, name))));
      },
      180_000,
    );
  });
}
