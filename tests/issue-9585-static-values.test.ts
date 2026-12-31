// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9585) What a program computes from constants alone is computed while compiling. Each program answers the same as in
 * Node on both backends; the final IR of a folded one only returns a constant.
 */
import { describe, expect, it } from "vitest";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { finalIr } from "../scripts/annotate-ir.mts";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { instantiate } from "./helpers/neutral-programs.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";

/** A program and the expression that `run` returns. */
type Program = readonly [declarations: string, answer: string, setup?: string];

const sourceOf = ([declarations, answer, setup = ""]: Program): string =>
  `${declarations}\nexport function run() { ${setup} return ${answer}; }`;

function answerInNode([declarations, answer, setup = ""]: Program): unknown {
  try {
    return new Function(`"use strict"; ${declarations}\n${setup} return ${answer};`)();
  } catch {
    return "throws";
  }
}

async function answerOf(program: Program, target: "standalone" | "linear"): Promise<unknown> {
  await yieldToRpc();
  const built = await compilePreparedBenchmark(typedEntryProgram(sourceOf(program), [{ name: "run", arity: 0 }]), {
    target,
  });
  if (!built.ok) throw new Error(built.error);
  try {
    const exports = instantiate(built.binary) as Record<string, () => unknown>;
    exports.__module_init?.();
    return exports.run!();
  } catch (error) {
    if (error instanceof WebAssembly.Exception) return "throws";
    throw error;
  }
}

/** What the body of `run` does beside its constants. */
function workLeftIn(program: Program): string[] {
  const run = finalIr("program.js", sourceOf(program)).ir.functions.find(({ name }) => name === "run")!;
  return run.blocks.flatMap(({ instrs }) => instrs.map(({ kind }) => kind)).filter((kind) => kind !== "const");
}

const FOLDED: Record<string, Program> = {
  "a loop": [
    "function factorial(n) { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; }",
    "factorial(10) + factorial(3)",
  ],
  "a recursion": ["function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }", "fib(15)"],
  "functions that call each other": [
    "function even(n) { return n === 0 ? 1 : odd(n - 1); } function odd(n) { return n === 0 ? 0 : even(n - 1); }",
    "even(20) * 10 + odd(7)",
  ],
  "break and continue out of nested loops": [
    `function count(n) {
      let c = 0;
      outer: for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) { if (j === 3) continue outer; if (i * j > 12) break outer; if (j === 1) continue; c += i * 10 + j; }
        c += 1000;
      }
      return c;
    }`,
    "count(2) * 1e6 + count(9)",
  ],
  "a test behind the body": [
    "function halvings(n) { let c = 0; do { n = Math.floor(n / 2); if (n === 5) continue; c += n; } while (n > 0); return c; }",
    "halvings(0) * 1000 + halvings(43)",
  ],
  "a switch that falls through": [
    "function f(n) { let r = 0; switch (n) { case 1: r += 1; case 2: r += 20; break; default: r = 7; case 3: r += 300; } return r; }",
    "f(1) + f(2) * 1e3 + f(3) * 1e6 + f(9) * 1e9",
  ],
  "integers that wrap": [
    "function hash(n) { let h = 2166136261; for (let i = 0; i < n; i++) h = Math.imul(h ^ i, 16777619) >>> 0; return h; }",
    "hash(50) + (hash(3) | 0) / 7",
  ],
  "an exception on another way": [
    "function root(n) { if (n < 0) throw new Error('negative'); return Math.sqrt(n); }",
    "root(16)",
  ],
  "a const made of constants": ["const DAY = 24 * 60 * 60; const WEEK = 7 * DAY;", "WEEK + DAY / 2"],
  "a const as the operand of a call": [
    "function triangle(n) { let s = 0; while (n > 0) s += n--; return s; } const N = 10 * 10;",
    "triangle(N)",
  ],
  "exact members of Math": [
    "",
    "Math.max(1, 5) + Math.min(-0, 0) + Math.floor(-3.5) * 10 + Math.round(2.5) * 100 + 2 ** 32 + 10 ** 6 + Math.clz32(9)",
  ],
  "the sign of zero": ["", "1 / (-4 % 2) + 1 / Math.max(-0, -0)"],
};

const LEFT: Record<string, Program> = {
  "a call that throws": [
    "function root(n) { if (n < 0) throw new Error('negative'); return Math.sqrt(n); }",
    "root(-1)",
  ],
  "a loop too long to wait for": [
    "function sum(n) { let s = 0; for (let i = 0; i < n; i++) s += i % 7; return s; }",
    "sum(300000)",
  ],
  "a recursion too deep": ["function depth(n) { return n === 0 ? 0 : 1 + depth(n - 1); }", "depth(1000)"],
  "a function that counts its calls": [
    "let calls = 0; function next(n) { calls += n; return calls; }",
    "next(1) * 10 + next(1)",
  ],
  "a let written again": ["let limit = 5; function raise() { limit = 6; } raise();", "limit"],
  "a let written again by a function in front of it": [
    "function raise() { limit = 6; } let limit = 5; raise();",
    "limit",
  ],
  "a let without a first value": ["let limit; function raise() { limit = 6; }", "limit === undefined ? 1 : limit"],
  "a var read in front of its first value": [
    "function early() { return size === undefined ? 1 : 0; } const was = early(); var size = 5;",
    "was * 10 + size",
  ],
  "a const read too early": [
    "function early() { return SIZE * 2; } let was = 0; try { was = early(); } catch { was = -1; } const SIZE = 5;",
    "was * 100 + SIZE",
  ],
  "a deep recursion with much nesting in it": [
    `function walk(n) {
      let r = 0;
      if (n <= 0) return 1;
      for (let i = 0; i < 1; i++) {
        const op = n + 1000;
        ${Array.from({ length: 30 }, (_, k) => `if (op === ${k}) r += ${k};`).join(" else ")} else r += walk(n - 1);
      }
      return r;
    }`,
    "walk(500)",
  ],
  "a power with a huge exponent": ["", "1 ** Number.MAX_VALUE + (-1) ** 1e10 + 0 ** 1e12"],
  "an approximation": ["", "Math.sin(1) * 0 + Math.pow(2, 0.5) * 0 + 1"],
};

describe("#9585 values known while compiling", () => {
  for (const [name, program] of Object.entries(FOLDED))
    it(`folds ${name}`, async () => {
      expect(workLeftIn(program)).toEqual([]);
      await checkAnswers(program);
    });

  for (const [name, program] of Object.entries(LEFT))
    it(`keeps the answer of ${name}`, async () => {
      await checkAnswers(program);
    });

  it("sees a variable that only an async function writes later", () => {
    const later = "let limit = 1; async function change() { await 0; limit = 2; } change();";
    expect(workLeftIn([later, "limit"])).toContain("global.get");
  });

  it("limits what all answers of a program take together", async () => {
    const chain = Array.from({ length: 20 }, (_, k) => `const c${k + 1} = id(c${k});`).join(" ");
    const sums = Array.from({ length: 30 }, (_, k) => `sum(${300000 + k})`).join(" + ");
    const program: Program = [
      `function sum(n) { let s = 0; for (let i = 0; i < n; i++) s += i % 7; return s; }
       function id(n) { if (n > 1e9) return sum(n); return n + 1; } const c0 = 1; ${chain}`,
      `c20 + ${sums}`,
    ];
    const start = performance.now();
    workLeftIn(program);
    expect(performance.now() - start).toBeLessThan(20_000);
    expect(await answerOf(program, "linear")).toBe(answerInNode(program));
  });

  it("agrees with Node on programs made at random", async () => {
    const random = generator(9585);
    const functions = Array.from({ length: 40 }, (_, index) => randomFunction(`f${index}`, random));
    const calls = functions.map((_, index) => `f${index}(${random(9)}, ${random(5) - 2})`);
    const program: Program = [functions.join("\n"), `[${calls}].map(String).join()`];
    // A sum of remainders shows each answer, also a NaN, without a text.
    const digest = (list: readonly string[]) =>
      list.map((call, index) => `(${call} !== ${call} ? ${index + 1} : ${call} % 1009 * ${index + 1})`).join(" + ");
    const numbers: Program = [functions.join("\n"), digest(calls)];
    expect(workLeftIn(numbers)).toEqual([]);
    expect(answerInNode(program)).toContain(",");
    await checkAnswers(numbers);
  });
});

const series = `function series(a, n, b) {
  let s = a;
  for (let j = 0; j < n; j++) s = (s * 3 + j) % 991;
  return s + b;
}`;

function repeated(argument: string, declarations = series, seed = "2"): Program {
  return [
    declarations,
    "sum",
    `let sum = 0;
    for (let i = 0; i < 12; i++) sum = sum * 3 + series(${seed}, ${argument}, 7);`,
  ];
}

async function checkAnswers(program: Program) {
  const expected = answerInNode(program);
  for (const target of ["standalone", "linear"] as const) expect(await answerOf(program, target)).toBe(expected);
}

const pairs = [
  ["a shifted bit", "19 - (i & 4) * 2"],
  ["a conditional", "i < 5 ? 7 : 12"],
  ["a reversed mask", "(2 & i) + 6"],
] as const;

describe("calls with two possible sets of operands", () => {
  for (const [name, argument] of pairs)
    it(`precomputes both answers for ${name}`, async () => {
      const program = repeated(argument);
      const ir = finalIr("program.js", sourceOf(program)).ir;
      const body = functionContents(ir.functions.find(({ name }) => name === "run")!);
      expect(body.ofKind("call").some(({ target }) => target.name === "series")).toBe(false);
      expect(body.ofKind("select").length).toBeGreaterThan(0);
      await checkAnswers(program);
    });

  for (const [name, program] of Object.entries({
    "four values": repeated("3 + (i & 3)"),
    "an unknown value": repeated("i + 1"),
    "a write on the second path": repeated(
      "i & 1",
      `let calls = 0; ${series.replace("return s + b", "if (n) calls++; return calls")}`,
    ),
    "a throw on the second path": repeated(
      "i & 1",
      series.replace("return s + b", "if (n) throw new Error('one'); return a"),
    ),
    "the sign of zero": repeated("i < 6 ? -0 : 0", series.replace("return s + b", "return 1 / n < 0 ? s : s + b")),
    "a choice containing NaN": repeated("i < 6 ? NaN : 5"),
    "the sign bit": repeated("(i << 31) & 0x80000000", series.replace("return s + b", "return n < 0 ? s : s + b")),
    "an effectful operand": repeated("next() & 1", `let calls = 0; function next() { return ++calls; } ${series}`),
    "two varying arguments": repeated("i & 2", series, "i & 1"),
    "one path over budget": repeated(
      "i & 1",
      "function series(a,n,b) { let r = 0; for(let j = 0; j < n * 100000; j++) r += j % 3; return r; }",
    ),
  }))
    it(`preserves ${name}`, () => checkAnswers(program));
});

type Random = (below: number) => number;

function generator(seed: number): Random {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

/** A function of two numbers that ends: loops count up to at most 6, and nothing but their head writes the counter. */
function randomFunction(name: string, random: Random): string {
  let loops = 0;
  const pick = <T>(choices: readonly T[]): T => choices[random(choices.length)]!;
  const expression = (depth: number): string => {
    if (depth === 0) return pick(["a", "b", "r", String(random(7) - 3), "0.5"]);
    const [x, y] = [expression(depth - 1), expression(depth - 1)];
    return pick([
      `(${x} + ${y})`,
      `(${x} - ${y})`,
      `(${x} * ${y})`,
      `(${x} / ${y})`,
      `(${x} % ${y})`,
      `(${x} & ${y})`,
      `(${x} >>> (${y} & 3))`,
      `(${x} < ${y} ? ${y} : ${x})`,
      `Math.max(${x}, ${y})`,
      `Math.floor(${x})`,
      `Math.abs(${y})`,
      `-(${x})`,
    ]);
  };
  const statement = (depth: number, inLoop: boolean): string => {
    const kind = random(depth === 0 ? 2 : 6);
    if (kind === 2)
      return `if (${expression(1)} > ${expression(1)}) { ${body(depth - 1, inLoop)} } else { ${body(depth - 1, inLoop)} }`;
    if (kind === 3)
      return inLoop
        ? `if (${expression(1)} > 2) ${pick(["break", "continue"])};`
        : `if (r > 50) return ${expression(1)};`;
    if (kind >= 4) {
      const i = `i${loops++}`;
      return `for (let ${i} = 0; ${i} < ${random(6) + 1}; ${i}++) { r += ${i}; ${body(depth - 1, true)} }`;
    }
    return `${pick(["r", "a", "b"])} = ${expression(2)};`;
  };
  const body = (depth: number, inLoop: boolean): string =>
    Array.from({ length: 1 + random(3) }, () => statement(depth, inLoop)).join(" ");
  return `function ${name}(a, b) { let r = 1; ${body(2, false)} ${body(2, false)} return r; }`;
}
