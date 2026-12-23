// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8433) Top-level bindings that only store each other's numbers keep their f64 globals: a value may be the dynamic
// value only where one enters the cycle.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { leastFixpoint } from "../src/ir/analysis/least-fixpoint.js";
import { agreesWithNode, runPrepared, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

/** The top-level bindings of `source` whose global holds the dynamic value. */
async function dynamicGlobals(source: string, options: Test262CompileOptions): Promise<string[]> {
  await yieldToRpc();
  const result = await compile(source, { ...options, emitWat: true } as Test262CompileOptions);
  expect(result.errors.map((error) => error.message)).toEqual([]);
  const globals = [...(result.wat ?? "").matchAll(/\(global \$([A-Za-z]+) \(mut (\w+)\)/g)];
  return globals.filter(([, , type]) => type === "anyref").map(([, name]) => name!);
}

describe("numbers stored among top-level bindings stay typed", () => {
  it.each([
    ["a swap", "let min = 5, max = 2; if (min > max) { const t = min; min = max; max = t; }", "[max >> 1, min ** 2]"],
    [
      "Fibonacci",
      "let prev = 0, cur = 1; for (let i = 0; i < 10; i++) { const next = prev + cur; prev = cur; cur = next; }",
      "[cur ** 2, prev | 0, cur ^ 3]",
    ],
    [
      "a cycle over functions",
      "let a = 1, b = 2; function step() { const c = a + b; a = b; b = c; return c; } function twice() { step(); return step(); } a = twice();",
      "[a ** 2, b << 1, twice() & 7]",
    ],
    ["an update's old value", "let n = 2; const m = n++; const k = n--;", "[2 ** m, m | k, n ^ 1]"],
    [
      "a literal's length",
      'let n = "abcdef".length; const w = ("ab").length; function add(s) { var k = 0; k = "abc".length; return k + s; }',
      "[n ** 2, n >> 1, w | 4, add(1)]",
    ],
    ["a swap of `var`s", "var a = 1, b = 2; a = b; b = a;", "[a ** 2, a | b]"],
  ])(
    "%s",
    async (_shape, program, values) => {
      const source = `${program}\nvar out = ${values}.join();`;
      await agreesWithNode(source, true, runnerOptions());
      expect(await dynamicGlobals(source, runnerOptions())).toEqual(["out"]);
    },
    SLOW,
  );

  it(
    "in an ES module that exports them",
    async () => {
      const module = { ...runnerOptions(), scriptGoal: false, fileName: "test.mjs" };
      const source = (wrong: string) => `export let a = 1; let b = 2; a = b; b = a;
export const old = b++; export const width = "abc".length;
export function next() { const t = a + b; a = b; b = t; return a; }
if (next() ** 2 + old + (width | 4) !== ${wrong}) throw 1;`;
      expect(await runPrepared(source("18"), module)).toBe("returned");
      expect(await runPrepared(source("0"), module)).toBe("threw");
      expect(await dynamicGlobals(source("18"), module)).toEqual([]);
    },
    SLOW,
  );
});

it(
  "a dynamic value that enters a cycle anywhere widens all of it",
  async () => {
    const cycle = "let a = 1, b = 2, c = 3; function turn() { const t = a; a = b; b = c; c = t; } turn(); c = [7][0];";
    const source = `${cycle} turn(); turn(); var out = [a >> 1, b | 0, c ^ 1, a + "x", a ** 2].join();`;
    await agreesWithNode(source, true, runnerOptions());
    expect(await dynamicGlobals(source, runnerOptions())).toEqual(["a", "b", "c", "out"]);
  },
  SLOW,
);

it(
  "(#8508) a store of another type widens the ring it enters, and a ring beside it keeps its globals",
  async () => {
    const rings = `let a = 1, b = 2, c = 3; let x = 4, y = 5;
function turn() { const t = a; a = b; b = c; c = t; const u = x; x = y; y = u; } turn(); c = "s"; turn();`;
    const source = `${rings} var out = [a, b, c, typeof a, typeof b, b + 1, x ** 2, y | 0].join();`;
    await agreesWithNode(source, true, runnerOptions());
    expect(await dynamicGlobals(source, runnerOptions())).toEqual(["a", "b", "c", "out"]);
  },
  SLOW,
);

it(
  "(#8668) a member read inside a ring is planned from the ring's final answer",
  async () =>
    agreesWithNode(
      `function dynamic(v) { let a = 0; for (let i = 0; i < 2; i++) { const o = { x: a }; a = o.x; a = v; } return typeof a + a; }
function typed() { let a = 1, b = 2; for (let i = 0; i < 3; i++) { const o = { x: a }; a = b; b = o.x; } return a - b; }
function getters(k) { const a = { get x() { return b.x; } }; const b = { get x() { return k > 0 ? 1 : a.x; } }; let n = 0; n = a.x; return n + 1; }
var out = [dynamic("s"), typed(), getters(1)].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

// §7.1.6 ToInt32, step 3: "Let int32bit be int modulo 2^32".
it(
  "a bitwise operator reads what a function stored, and a let without an initializer: ToInt32 of any value",
  async () =>
    agreesWithNode(
      `let far = 0; let late; let mine = 6; let never;
function store(value) { far = 5e9; late = value; }
store("9");
function local(set) { let value; if (set) value = 9; return value >> 1; }
var out = [far | 0, late >> 1, late ^ 1, mine | 1, never >> 1, local(true), local(false)].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

// §13.15.3 ApplyStringOrNumericBinaryOperator: step 3 is ToNumeric(lval), step 4 ToNumeric(rval), after both are evaluated.
it(
  "a bitwise operator of an integer local and a dynamic operand",
  async () =>
    agreesWithNode(
      `let top = 6; let filled; filled = 3; top = (top ^ filled) | 0;
function f() {
  let s = 6; let log = "";
  const noisy = [{ valueOf() { log += "v"; return 3; } }][0];
  const right = () => { log += "r"; return 1; };
  s = (noisy ^ (s + right())) | 0;
  for (const value of [undefined, "7", null, 2 ** 33 + 5]) { s = (s ^ value) | 0; s |= value; s = (s >>> value) | 0; }
  return s + log;
}
var out = [top, f()].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

// The checker types the result of each `never`.
it.each([
  [
    "calls itself or throws",
    'function f(n) { if (n > 2) throw "n" + n; return f(n + 1); } var out; try { f(0); } catch (e) { out = e; }',
  ],
  [
    "calls another that calls it",
    'function f(n) { if (n === 0) throw "done"; return g(n - 1); } function g(n) { return f(n); } var out; try { f(3); } catch (e) { out = e; }',
  ],
  ["is never called", 'function f() { return f(); } var out = "a"; if (out > "b") f();'],
])(
  "a function without a result: it %s",
  async (_shape, program) => agreesWithNode(program, true, runnerOptions()),
  SLOW,
);

describe("leastFixpoint", () => {
  const graph: Record<string, readonly string[]> = {
    a: ["b"],
    b: ["c", "a"],
    c: ["a", "d"],
    d: [],
    e: ["f"],
    f: ["e", "x"],
  };
  const solve = (seed: string) => {
    const asked: string[] = [];
    const holds = leastFixpoint((key: string): boolean => {
      asked.push(key);
      if (key === "x") throw new Error("x");
      return key === seed || graph[key]!.some(holds);
    });
    return { holds, asked };
  };

  it("answers no for a cycle nothing enters, asking each key once", () => {
    const { holds, asked } = solve("none");
    expect(["a", "b", "c", "d"].map(holds)).toEqual([false, false, false, false]);
    expect(asked).toEqual(["a", "b", "c", "d"]);
  });

  it.each(["a", "b", "c", "d"])("answers yes for every key of a cycle %s enters, whichever is asked first", (seed) => {
    for (const first of ["a", "b", "c"]) {
      const { holds } = solve(seed);
      holds(first);
      expect(["a", "b", "c"].map(holds)).toEqual([true, true, true]);
      expect(holds("d")).toBe(seed === "d");
    }
  });

  it("needs no stack for a long chain", () => {
    const holds = leastFixpoint((key: number): boolean => key === 100_000 || holds(key + 1));
    expect(holds(0)).toBe(true);
    expect(holds(99_999)).toBe(true);
  });

  it("keeps nothing that rested on a question that threw", () => {
    const { holds } = solve("none");
    expect(() => holds("e")).toThrow("x");
    expect(() => holds("f")).toThrow("x");
  });
});
