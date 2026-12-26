// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9569: a function gets a version for the kinds that its body seems to want for its parameters. Every function here is
 * called with every pair of values of all kinds, so nearly all of its calls prove the guess wrong.
 */
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compile } from "../src/index.js";
import { runAll, type VectorProgramTarget } from "./helpers/number-vector-programs.js";
import { expected, runProgram } from "./helpers/prepared-program-answers.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

/** What the functions get. `log` shows when and how often a value is converted. */
const VALUES = `
let log = "";
const valued = { valueOf() { log += "v"; return 3; }, toString() { log += "s"; return "4"; } };
const throwing = { valueOf() { throw new RangeError("no number"); } };
const values = [5, 0, -0, 2.5, -7, NaN, Infinity, 4294967301, "", "abc", "12", "a b  c", true, false, null, undefined,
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

/** Functions that seem to want numbers or texts, by what is special about them. */
const FUNCTIONS: Readonly<Record<string, string>> = {
  "a loop to a number": `function f(n, step) { let s = 0; for (let i = 0; i < n && i < 20; i++) s += i * step; return s; }`,
  "parameters that change": `function f(a, b) { let k = 0; while (b && k++ < 20) { const t = a % b; a = b; b = t; } return a; }`,
  "a call of itself": `function f(n) { return !(n < 10) ? 9 : n < 2 ? n : f(n - 1) + f(n - 2); }`,
  "a call of itself that is no number": `function f(n) { return !(n < 10) ? "x" : n < 2 ? n : f(n - 1) + f(n - 2); }`,
  "functions that call each other": `function f(n) { return !(n < 20) || n < 0 ? n : n < 1 ? 1 : g(n - 1); } function g(n) { return n < 1 ? 0 : f(n - 1) * 2; }`,
  "a text": `function f(text) { let n = 0; for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 32) n++; return n; }`,
  "a text and a number": `function f(text, h) { for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0; return h; }`,
  "words of both": `function f(a, b) { let h = a; for (let i = 0; i < 5; i++) h = Math.imul(h, 16777619) ^ b; return h + Math.imul(a, b) + Math.imul(b | 0, 2654435761); }`,
  "a result of several kinds": `function f(n, m) { for (let i = 0; i < 9; i++) if (i * n > m) return i % 2 ? "far" : i; return null; }`,
  "no result": `let seen = 0; function f(n) { for (let i = 0; i < 9; i++) seen = seen + n * i; }`,
  "all arguments": `function f(n) { let s = 0; for (let i = 0; i < arguments.length; i++) s += n * i; return s + arguments.length; }`,
  "a default": `function f(n, m = 3) { let s = 0; for (let i = 0; i < 9; i++) s += n * m; return s; }`,
  "what is captured and the receiver": `const f = (() => { let calls = 0; const by = values.length; function inner(n) { let s = 0; for (let i = 0; i < 9; i++) s += n * by; calls++; return s + calls + this.by; } const receiver = { by: 2 }; return (n, m) => inner.call(receiver, n, m); })();`,
  "an exception on the way": `function f(n, m) { let s = 0; for (let i = 0; i < 9; i++) { if (i * n === 10) throw new TypeError("ten"); s = s + n / m; } return s; }`,
  "a caller that only hands on": `function g(n, m) { let s = 0; for (let i = 0; i < 9; i++) s += n * i - m; return s; } function f(n, m) { return g(m, n); }`,
  "a kind that it asks for": `function f(n) { let s = 0; for (let i = 0; i < 9; i++) s += typeof n === "number" ? n * i : 1; return typeof n === "string" ? n + s : s; }`,
};

const apart = (functions: string): string => `(() => { ${functions}\nreturn f; })()`;
const source = `${VALUES}${DIGEST}${Object.values(FUNCTIONS)
  .map(
    (functions, at) =>
      `const f${at} = ${apart(functions)};\nexport function r${at}() { return digest(answers(f${at})); }\n`,
  )
  .join("")}`;
/** The same functions as declarations of the module. */
const declared = `${VALUES}${DIGEST}${Object.values(FUNCTIONS)
  .map(
    (functions, at) =>
      `${functions.replaceAll(/\b([fg]|seen)\b(?=[ (*;=])/g, `$1${at}`)}\nexport function r${at}() { return digest(answers(f${at})); }\n`,
  )
  .join("")}`;

describe.each<VectorProgramTarget>(["standalone", "linear"])("#9569 on %s", (target) => {
  it.each([
    ["in a function of their own", source],
    ["in the module", declared],
  ])(
    "answers as the engine does for every kind of value, %s",
    async (_, program) => {
      const titles = Object.keys(FUNCTIONS);
      const names = titles.map((_, at) => `r${at}`);
      const { values } = await runAll(program, names, target);
      const byTitle = (answers: readonly number[]) =>
        Object.fromEntries(titles.map((title, at) => [title, answers[at]]));
      expect(byTitle(values)).toEqual(byTitle(names.map((name) => expected(program, name))));
    },
    180_000,
  );
});

describe("#9569 in a build", () => {
  const LOOP = `export function f(n, step) { let s = 0; for (let i = 0; i < n; i++) s += i * step; return s; }
    const given = [10, {}, null, "z"];
    export function run() { return f(given[0], given[given.length - 4]); }`;

  it("adds a version, but not to a compact module", async () => {
    const build = async (prefer?: "compact") => {
      const program = typedEntryProgram(LOOP, [{ name: "run", arity: 0 }]);
      return (await runProgram(program, ["run"], { target: "standalone", prefer })).binary;
    };
    expect((await build()).includes("f$guessed")).toBe(true);
    expect((await build("compact")).includes("f$guessed")).toBe(false);
  }, 60_000);

  it("calls itself without a test, also with a sum and with the answer of another such call", async () => {
    const source = `export function f(m, n) { return m < 1 ? n + 1 : n < 1 ? f(m - 1, 1) : f(m - 1, f(m, n - 1)); }
      export function g(n) { return n > 20 ? 1 : g(n + 1) + g(n + 2); }`;
    const { wat = "" } = await compile(source, { fileName: "a.js", target: "standalone", emitWat: true, ir: true });
    for (const name of ["f", "g"]) {
      const targets = watCallTargets(wat, watFunction(wat, `${name}$guessed`));
      expect(new Set(targets.filter((target) => target.startsWith(name)))).toEqual(new Set([`${name}$guessed`]));
    }
  }, 60_000);

  it("takes a list for no text, and no kind that the calls inside never pass", async () => {
    const source = `export function inSet(code, set) {
        let at = 0;
        for (let i = 0; i < set.length; i += 2) { at += set[i]; if (at > code) return false; if ((at += set[i + 1]) >= code) return true; }
        return false;
      }
      export function sized(value) { let s = 0; for (let i = 0; i < 9; i++) s += value * i; return s; }
      export function inside(n) { return sized("2") + (inSet(n, [1, 2, 3]) ? 1 : 0); }`;
    const { wat = "" } = await compile(source, { fileName: "a.js", target: "standalone", emitWat: true, ir: true });
    expect(watFunction(wat, "inSet$guessed").split("\n")[0]).toContain("(param f64 eqref)");
    expect(wat).not.toContain("$sized$guessed");
  }, 60_000);
});
