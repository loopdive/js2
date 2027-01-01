// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9569: a function gets a version for the kinds that its body seems to want for its parameters. Every function here is
 * called with every pair of values of all kinds, so nearly all of its calls prove the guess wrong.
 */
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compile } from "../src/index.js";
import { describeEveryValue } from "./helpers/every-value-programs.js";
import { runProgram } from "./helpers/prepared-program-answers.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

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

describeEveryValue("#9569", FUNCTIONS);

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

  it("(#10811) takes what is asked for a class first for no number", async () => {
    const source = `function Pair(car, cdr) { this.car = car; this.cdr = cdr; }
      let depth;
      depth = function (x) {
        if (!(x instanceof Pair)) return typeof x === "number" ? 1 : 0;
        const a = depth(x.car), b = depth(x.cdr);
        return (a > b ? a : b) + 1;
      };
      export function run(n) { return depth(new Pair(n, new Pair("a", null))); }`;
    const { wat = "" } = await compile(source, { fileName: "a.js", target: "standalone", emitWat: true, ir: true });
    expect(wat).toContain("closure_1 ");
    expect(wat).not.toContain("closure_1$guessed");
  }, 60_000);
});
